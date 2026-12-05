import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import Database from "../sqlite.ts"
import { createInteractionStore, type InteractionStore } from "../interaction-store.ts"
import { buildAcpPermissionInteraction, createAcpBridge, type AcpBridge } from "./acp-bridge.ts"
import { daemonAcpHost, directAcpHost, liveAcpDaemonRecord, liveAcpDaemonSessionIds, stopAcpDaemon, type AcpHost } from "./acp-host.ts"
import { spawnAcpChild } from "./acp-rpc.ts"
import { processStartTime } from "../process-generation.ts"
import { AcpTranscriptWriter, acpTranscriptPath, hasOpenAcpTurn, parseAcpRecord, projectAcpTranscript, type AcpRecord } from "./acp-transcript.ts"
import { newTailState } from "../tailer.ts"
import { createAcpBackend } from "./acp-transcript.ts"
import type { NtwineCli } from "./types.ts"

// The bridge against the REAL fake agent over REAL stdio and a REAL InteractionStore: what the tailer
// will fold and the drawer will project is read back from the transcript file the bridge wrote.

const FAKE = fileURLToPath(new URL("./acp.fixtures/fake-acp-agent.mjs", import.meta.url))

interface Rig { bridge: AcpBridge; stateDir: string; store: InteractionStore; status: number; diagnostics: string[] }

function rig(mode = "", opts: { agentId?: string; customCommand?: string; bypassArgs?: readonly string[]; stateDir?: string; direct?: boolean; host?: AcpHost; agentLog?: string; agyHome?: string; ntwineCli?: NtwineCli; mountsMcp?: (slug: string) => boolean; unsolicitedIdleMs?: number; backgroundIdleMs?: number; loadReplayQuietMs?: number } = {}): Rig {
  const stateDir = opts.stateDir ?? mkdtempSync(join(tmpdir(), "acp-bridge-"))
  const store = createInteractionStore(new Database(":memory:"))
  const r: Rig = { stateDir, store, status: 0, diagnostics: [], bridge: undefined as unknown as AcpBridge }
  r.bridge = createAcpBridge({
    projectId: "proj-1",
    stateDir,
    interactions: store,
    env: { ...process.env, FAKE_ACP_MODE: mode, ...(opts.agentLog ? { FAKE_ACP_LOG: opts.agentLog } : {}), ...(opts.agyHome ? { FAKE_AGY_HOME: opts.agyHome } : {}) },
    // The fake is "installed" as an operator-configured agent whose command is node itself.
    customAgents: () => [{ id: opts.agentId ?? "fake", label: "Fake agent", command: opts.customCommand ?? process.execPath, args: opts.customCommand ? [] : [FAKE], ...(opts.bypassArgs ? { bypassArgs: opts.bypassArgs } : {}) }],
    ntwineMcp: { scriptPath: "/opt/ntwine/ntwine-mcp.mjs", stateDir: "/opt/state", projectId: "proj-1" },
    ...(opts.ntwineCli ? { ntwineCli: opts.ntwineCli } : {}),
    ...(opts.mountsMcp ? { mountsMcp: opts.mountsMcp } : {}),
    onStatusChange: () => { r.status++ },
    onDiagnostic: (d) => { if (d.kind !== "stderr") r.diagnostics.push(`${d.kind}: ${d.message}`) },
    flushMs: 20,
    ...(opts.unsolicitedIdleMs !== undefined ? { unsolicitedIdleMs: opts.unsolicitedIdleMs } : {}),
    ...(opts.backgroundIdleMs !== undefined ? { backgroundIdleMs: opts.backgroundIdleMs } : {}),
    ...(opts.agyHome !== undefined ? { agyHome: opts.agyHome } : {}),
    ...(opts.loadReplayQuietMs !== undefined ? { loadReplayQuietMs: opts.loadReplayQuietMs } : {}),
    initializeTimeoutMs: 5_000,
    // The default host forks a REAL detached daemon per session — the production transport — so every
    // test below exercises the daemon too; `direct` is the pre-daemon plain child, for the control.
    ...(opts.direct ? { spawn: spawnAcpChild } : {}),
    ...(opts.host ? { host: opts.host } : {}),
  })
  return r
}

/** `shutdown()` DETACHES from the daemons (that is its whole point), so a test must end them itself. */
async function teardown(r: Rig): Promise<void> {
  await r.bridge.shutdown()
  for (const sessionId of liveAcpDaemonSessionIds(r.stateDir)) await stopAcpDaemon(r.stateDir, sessionId)
}

const records = (r: Rig, sessionId: string): AcpRecord[] =>
  readFileSync(acpTranscriptPath(r.stateDir, sessionId), "utf8").split("\n").map(parseAcpRecord).filter((x): x is AcpRecord => x !== undefined)

async function untilIdle(r: Rig, sessionId: string, slug = "t1", timeoutMs = 5_000): Promise<void> {
  const t0 = Date.now()
  for (;;) {
    const live = r.bridge.turnLiveness(slug, sessionId)
    if (!live || (!live.turnActive && live.queued === 0)) return
    if (Date.now() - t0 > timeoutMs) throw new Error("turn did not end")
    await new Promise((res) => setTimeout(res, 20))
  }
}

test("acp-bridge: a dispatch opens a session with the ntwine MCP server, runs the first turn, and writes a foldable transcript", async () => {
  const r = rig()
  try {
    const info = await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "CONTRACT…\n\nMake hello.txt", userText: "Make hello.txt" })
    assert.match(info.acpSessionId, /^fake_/)
    assert.equal(info.agent.name, "FakeAgent")
    assert.equal(info.model, "fake/small")
    await untilIdle(r, "s1")
    const recs = records(r, "s1")
    assert.deepEqual(recs.map((x) => x.kind), [
      "acp-session", "user-message", "turn-start", "reasoning", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end",
    ])
    assert.equal((recs[1] as { text?: string }).text, "Make hello.txt", "the transcript records what the human wrote, not the contract")
    assert.equal((recs[3] as { text: string }).text, "thinking about it")
    assert.equal((recs[6] as { text: string }).text, "PONG")
    assert.equal((recs[8] as { finalText?: string }).finalText, "PONG")
    // The fold the tailer runs: idle, preview from the final text.
    const s = newTailState("t1", "s1", "/x")
    const backend = createAcpBackend({ stateDir: r.stateDir })
    for (const line of readFileSync(acpTranscriptPath(r.stateDir, "s1"), "utf8").split("\n")) backend.foldLine(s, line)
    assert.equal(s.turn, "idle")
    assert.equal(s.lastAssistant, "PONG")
    assert.equal(s.model, "fake/small")
    // The drawer.
    const msgs = projectAcpTranscript(readFileSync(acpTranscriptPath(r.stateDir, "s1"), "utf8"))
    assert.deepEqual(msgs.map((m) => m.role), ["user", "assistant", "assistant"])
    assert.equal(msgs[2]!.tools[0]!.name, "write")
    assert.equal(msgs[2]!.tools[0]!.status, "completed")
    assert.ok(r.status >= 2, "status changed at turn start and end")
  } finally { await teardown(r) }
})

// An ACP agent is one daemon per thread, so the environment it is forked with can say who is calling.
// That, and the command's directory on PATH, is everything `ntwinectl` needs from the agent's own shell.
test("acp-bridge: the agent is forked with the worker command on its PATH and this thread's identity", async () => {
  const cli = { binDir: "/plugin/bin", stateDir: "/data/projects/proj-1", serverLock: "/data/server.lock", projectId: "proj-1" }
  const forked: Array<Record<string, string | undefined>> = []
  const r = rig("", { ntwineCli: cli, host: async (o) => { forked.push({ ...o.env }); return daemonAcpHost(o) } })
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "CONTRACT…\n\nhi", userText: "hi" })
    await untilIdle(r, "s1")
    assert.equal(forked.length, 1)
    const env = forked[0]!
    assert.equal(env.NTWINE_THREAD_SLUG, "t1")
    assert.equal(env.NTWINE_THREAD, undefined, "NTWINE_THREAD is the orphan reaper's tag, and an ACP agent has no session root to keep it live")
    assert.equal(env.NTWINE_STATE_DIR, "/data/projects/proj-1")
    assert.equal(env.NTWINE_PROJECT_ID, "proj-1")
    assert.equal(env.NTWINE_SERVER_LOCK, "/data/server.lock")
    assert.equal(env.NTWINE_NODE, process.execPath)
    assert.equal((env.PATH ?? env.Path)!.split(process.platform === "win32" ? ";" : ":")[0], "/plugin/bin")
  } finally { await teardown(r) }
})

// The whole path a real ACP worker's command takes, with only the agent's brain and ntwine's router stood
// in for: the bridge forks the REAL detached daemon, the daemon forks the agent, the agent's shell runs
// `ntwinectl` by BARE NAME, and the plugin's real launcher reaches a real http server. The test above
// reads the environment at the fork; this one proves that environment is enough, where it is used.
test("acp-bridge: a command the agent's own shell runs reaches ntwine as that agent's thread", { skip: process.platform === "win32" }, async () => {
  const seen: Array<{ url: string; body: unknown }> = []
  const ntwine = createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      const body = JSON.parse(raw) as { title: string }
      seen.push({ url: req.url ?? "", body })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ result: { accepted: true, title: body.title } }))
    })
  })
  await new Promise<void>((resolve) => ntwine.listen(0, "127.0.0.1", resolve))
  const projectState = join(mkdtempSync(join(tmpdir(), "acp-ntwine-")), "projects", "proj-1")
  mkdirSync(projectState, { recursive: true })
  writeFileSync(join(projectState, "server.lock"), JSON.stringify({ port: (ntwine.address() as { port: number }).port }))
  const cli: NtwineCli = { binDir: fileURLToPath(new URL("../../../../cc-worker/bin", import.meta.url)), stateDir: projectState, projectId: "proj-1" }

  const stateDir = mkdtempSync(join(tmpdir(), "acp-bridge-"))
  const agentLog = join(stateDir, "agent-frames.jsonl")
  const r = rig("shell", { stateDir, agentLog, ntwineCli: cli, mountsMcp: () => false })
  try {
    const prompt = 'CONTRACT…\n\nRUN: ntwinectl title "From an ACP agent"; echo "exit=$?"; command -v ntwinectl'
    await r.bridge.spawnDispatch({ threadSlug: "acp-thread", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt, userText: "hi" })
    await untilIdle(r, "s1", "acp-thread")
    const ran = readFileSync(agentLog, "utf8").split("\n").filter(Boolean)
      .map((l) => JSON.parse(l) as { shell?: { code: number; stdout: string; stderr: string } })
      .find((f) => f.shell)?.shell
    assert.ok(ran, "the agent ran the command")
    assert.equal(ran.stderr, "")
    assert.deepEqual(ran.stdout.trim().split("\n"), ['This thread is now named "From an ACP agent" on the board.', "exit=0", join(cli.binDir, "ntwinectl")])
    assert.deepEqual(seen, [{ url: "/_ntwine/proj-1/rpc/setOwnThreadTitle", body: { slug: "acp-thread", title: "From an ACP agent" } }])
  } finally {
    await teardown(r)
    ntwine.close()
  }
})

// An ACP thread's contract is its first prompt, so it has the contract it was started with for good.
test("acp-bridge: only a thread whose contract taught the MCP tools is opened with the ntwine MCP server", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-bridge-"))
  const agentLog = join(stateDir, "agent-frames.jsonl")
  const r = rig("", { stateDir, agentLog, mountsMcp: (slug) => slug === "taught-mcp" })
  try {
    for (const [threadSlug, sessionId] of [["taught-cli", "s-cli"], ["taught-mcp", "s-mcp"]] as const) {
      await r.bridge.spawnDispatch({ threadSlug, sessionId, cwd: r.stateDir, agentId: "fake", prompt: "CONTRACT…\n\nhi", userText: "hi" })
      await untilIdle(r, sessionId, threadSlug)
    }
    const opened = readFileSync(agentLog, "utf8").split("\n").filter(Boolean)
      .map((l) => JSON.parse(l) as { method?: string; params?: { mcpServers?: Array<{ name: string; env: Array<{ name: string; value: string }> }> } })
      .filter((f) => f.method === "session/new")
    assert.deepEqual(opened.map((f) => f.params?.mcpServers?.map((m) => m.name)), [[], ["ntwine"]])
    assert.equal(opened[1]!.params!.mcpServers![0]!.env.find((e) => e.name === "NTWINE_THREAD_SLUG")?.value, "taught-mcp")
  } finally { await teardown(r) }
})

test("acp-bridge: a follow-up during a turn queues and runs after it; one after rest runs at once", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "count SLOW", userText: "count SLOW" })
    await new Promise((res) => setTimeout(res, 60))
    const queued = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "second", deliveryId: "d2" })
    assert.equal(queued.state, "queued")
    assert.equal(queued.resumed, "live")
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.queued, 1)
    const stop = await r.bridge.interruptTurn("t1", "s1")
    assert.equal(stop.interrupted, true)
    await untilIdle(r, "s1")
    const kinds = records(r, "s1").map((x) => x.kind)
    const userIdx = kinds.map((k, i) => (k === "user-message" ? i : -1)).filter((i) => i >= 0)
    assert.equal(userIdx.length, 2, "the queued follow-up ran as its own turn after the cancel")
    assert.equal(kinds.filter((k) => k === "turn-end").length, 2)
    assert.ok(kinds.includes("acp-note"), "the cancelled turn left its note")
    const ends = records(r, "s1").filter((x) => x.kind === "turn-end") as Array<{ successful?: boolean }>
    assert.equal(ends[0]!.successful, false, "an operator's stop is not a successful turn")
    assert.equal(ends[1]!.successful, true, "the queued follow-up's own turn ran to completion")
    const delivered = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "third" })
    assert.equal(delivered.state, "delivered")
    await untilIdle(r, "s1")
    assert.equal(records(r, "s1").filter((x) => x.kind === "turn-end").length, 3)
  } finally { await teardown(r) }
})

test("acp-bridge: interruptTurn honors onlyIfQueued, coalesces multiple queued follow-ups, and cancelFollowUp drops one before it runs", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "count SLOW", userText: "count SLOW" })
    await new Promise((res) => setTimeout(res, 60))
    const noop = await r.bridge.interruptTurn("t1", "s1", { onlyIfQueued: true })
    assert.equal(noop.interrupted, false, "onlyIfQueued refuses to cancel a turn with nothing queued")
    await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "first queued", deliveryId: "q1" })
    await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "dropped", deliveryId: "q-drop" })
    await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "second queued", deliveryId: "q2" })
    assert.equal(r.bridge.cancelFollowUp("t1", "s1", "q-drop"), true)
    assert.equal(r.bridge.cancelFollowUp("t1", "s1", "q-drop"), false, "already dropped")
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.queued, 2)
    const stop = await r.bridge.interruptTurn("t1", "s1", { onlyIfQueued: true })
    assert.equal(stop.interrupted, true)
    await untilIdle(r, "s1")
    const userTexts = records(r, "s1").filter((x) => x.kind === "user-message").map((x) => (x as { text?: string }).text)
    assert.deepEqual(userTexts, ["count SLOW", "first queued", "second queued"], "dropped item never ran; remaining two recorded separately and drained in one turn")
    assert.equal(records(r, "s1").filter((x) => x.kind === "turn-end").length, 2, "both remaining queued messages ran in one coalesced turn")
  } finally { await teardown(r) }
})

test("acp-bridge: a permission request becomes a card with canonical decision ids; resolving it answers the agent with its own optionId", async () => {
  const r = rig("ask-permission")
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    const scope = { projectId: "proj-1", threadSlug: "t1", sessionId: "s1" }
    let pending = r.store.listPending(scope)
    for (let i = 0; i < 100 && pending.length === 0; i++) { await new Promise((res) => setTimeout(res, 20)); pending = r.store.listPending(scope) }
    assert.equal(pending.length, 1)
    const card = pending[0]!
    assert.equal(card.provider.kind, "acp")
    assert.equal(card.payload.kind, "command-approval")
    assert.equal((card.payload as { command: { preview: string } }).command.preview, "rm -rf build")
    assert.deepEqual(card.allowedDecisions.map((d) => [d.id, d.semantic]), [["accept", "approve"], ["acceptForSession", "approve"], ["decline", "deny"]])
    assert.equal(r.bridge.ownsInteraction(scope, card.id), true)
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: card.id, sessionEpoch: card.owner.sessionEpoch, capabilityRevision: card.owner.capabilityRevision, expectedRecordRevision: card.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await untilIdle(r, "s1")
    const result = records(r, "s1").find((x) => x.kind === "tool-result") as { text: string } | undefined
    assert.equal(result?.text, "removed", "the agent got the allow_once optionId back and completed the tool")
    assert.equal(r.bridge.ownsInteraction(scope, card.id), false)
  } finally { await teardown(r) }
})

test("acp-bridge: an open card is cancelled — and the agent answered cancelled — when the session is released", async () => {
  const r = rig("ask-permission")
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    const scope = { projectId: "proj-1", threadSlug: "t1", sessionId: "s1" }
    let pending = r.store.listPending(scope)
    for (let i = 0; i < 100 && pending.length === 0; i++) { await new Promise((res) => setTimeout(res, 20)); pending = r.store.listPending(scope) }
    assert.equal(pending.length, 1)
    r.bridge.releaseSession("t1", "s1", "session-deleted")
    assert.equal(r.store.listPending(scope).length, 0)
    assert.equal(r.bridge.turnLiveness("t1", "s1"), undefined)
  } finally { await teardown(r) }
})

test("acp-bridge: after the session is gone, a follow-up re-opens it with session/load when the agent can", async () => {
  const r = rig()
  try {
    const info = await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    await untilIdle(r, "s1")
    r.bridge.releaseSession("t1", "s1", "session-deleted")
    const before = records(r, "s1").length
    const again = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", acpSessionId: info.acpSessionId, text: "more" })
    assert.equal(again.resumed, "loaded")
    assert.equal(again.acpSessionId, info.acpSessionId)
    await untilIdle(r, "s1")
    const after = records(r, "s1")
    // The load's replayed history was NOT written again: the new records are exactly the follow-up turn.
    assert.deepEqual(after.slice(before).map((x) => x.kind), ["user-message", "turn-start", "reasoning", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end"])
  } finally { await teardown(r) }
})

test("acp-bridge: session/load drains trailing history replay before starting the follow-up turn (agy acp shape)", async () => {
  // Negative control: with drain disabled, trailing updates leak into the follow-up turn right after user-message.
  const control = rig("late-load-replay", { loadReplayQuietMs: 0 })
  try {
    const info = await control.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: control.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    await untilIdle(control, "s1")
    await control.bridge.releaseSession("t1", "s1", "session-deleted")
    const before = records(control, "s1").length
    await control.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: control.stateDir, agentId: "fake", acpSessionId: info.acpSessionId, text: "WAIT:120 follow up" })
    await untilIdle(control, "s1")
    const leaked = records(control, "s1").slice(before)
    assert.ok(leaked.some((x) => x.kind === "reasoning" && (x as { text?: string }).text?.includes("stale historical thought")), "control reproduces trailing replay leaking after user-message")
  } finally { await teardown(control) }

  // Fix: default quiet drain drops every trailing replay frame (including across a model switch) before user-message.
  const r = rig("late-load-replay")
  try {
    const info = await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    await untilIdle(r, "s1")
    await r.bridge.releaseSession("t1", "s1", "session-deleted")
    const before = records(r, "s1").length
    const again = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", modelId: "fake/large", acpSessionId: info.acpSessionId, text: "WAIT:120 follow up" })
    assert.equal(again.resumed, "loaded")
    assert.equal(again.state, "delivered", "trailing replay did not open a phantom unsolicited turn that queued the follow-up")
    await untilIdle(r, "s1")
    const added = records(r, "s1").slice(before)
    assert.deepEqual(added.map((x) => x.kind), ["user-message", "turn-start", "reasoning", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end"])
    assert.ok(!added.some((x) => JSON.stringify(x).includes("stale historical")), "zero replayed history leaked into the follow-up turn")
    assert.equal((added.at(-1) as { finalText?: string }).finalText, "PONG")
  } finally { await teardown(r) }
})

test("acp-bridge: an agent without loadSession gets a fresh session and the transcript says so", async () => {
  const r = rig("no-load")
  try {
    const info = await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    await untilIdle(r, "s1")
    r.bridge.releaseSession("t1", "s1", "session-deleted")
    const again = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", acpSessionId: info.acpSessionId, text: "more" })
    assert.equal(again.resumed, "fresh")
    assert.notEqual(again.acpSessionId, info.acpSessionId)
    const note = records(r, "s1").find((x) => x.kind === "acp-note") as { text: string } | undefined
    assert.match(note?.text ?? "", /fresh Fake agent session/)
  } finally { await teardown(r) }
})

test("acp-bridge: a missing executable and an unknown agent fail the dispatch with actionable errors and leave no session", async () => {
  const r = rig("", { customCommand: "definitely-not-installed-acp-agent" })
  try {
    await assert.rejects(r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" }), /is not installed/)
    await assert.rejects(r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s2", cwd: r.stateDir, agentId: "nope", prompt: "go", userText: "go" }), /Unknown ACP agent "nope"/)
    assert.equal(r.bridge.turnLiveness("t1", "s1"), undefined)
  } finally { await teardown(r) }
})

test("acp-bridge: an agent that never completes the handshake fails the dispatch, naming the agent", async () => {
  const r = rig("slow-init")
  try {
    await assert.rejects(r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "go", userText: "go" }), /Fake agent did not complete the ACP handshake/)
  } finally { await teardown(r) }
})

test("acp-bridge: a dispatch naming a model asks the agent for it, and an unknown one leaves a note", async () => {
  const r = rig()
  try {
    const info = await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", modelId: "fake/large", prompt: "hi", userText: "hi" })
    assert.equal(info.model, "fake/large", "the session opened on the requested model")
    await untilIdle(r, "s1")
    const header = records(r, "s1").find((x) => x.kind === "acp-session") as { model?: string }
    assert.equal(header.model, "fake/large", "the header records the model in effect, not the agent's default")
    assert.ok(!records(r, "s1").some((x) => x.kind === "acp-note"), "a model the agent accepts leaves no note")

    const other = await r.bridge.spawnDispatch({ threadSlug: "t2", sessionId: "s2", cwd: r.stateDir, agentId: "fake", modelId: "fake/nonexistent", prompt: "hi", userText: "hi" })
    assert.equal(other.model, "fake/small", "a refused model leaves the session on the agent's own")
    await untilIdle(r, "s2", "t2")
    const note = records(r, "s2").find((x) => x.kind === "acp-note") as { text: string } | undefined
    assert.match(note?.text ?? "", /could not switch to fake\/nonexistent/)
  } finally { await teardown(r) }
})

test("acp-bridge: setModel switches a LIVE session's model in place, notes a refusal, and reports a closed session as not applied", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "hi", userText: "hi" })
    await untilIdle(r, "s1")
    assert.deepEqual(await r.bridge.setModel("t1", "s1", "fake/large"), { applied: true, model: "fake/large" })
    assert.equal(r.bridge.session("t1", "s1")?.model, "fake/large", "the live session now runs on the chosen model")
    assert.deepEqual(await r.bridge.setModel("t1", "s1", "fake/nonexistent"), { applied: true, model: "fake/large" })
    assert.match((records(r, "s1").find((x) => x.kind === "acp-note") as { text: string } | undefined)?.text ?? "", /could not switch to fake\/nonexistent/)
    assert.deepEqual(await r.bridge.setModel("t1", "nope", "fake/large"), { applied: false }, "no live session: the slug reaches the agent on the next open")
    assert.deepEqual(await r.bridge.setModel("other", "s1", "fake/large"), { applied: false }, "another thread's session is not this thread's to steer")
  } finally { await teardown(r) }
})

test("acp-bridge: a thread's effort is set through the model's effort option, and one it cannot take leaves a note", async () => {
  const agentLog = join(mkdtempSync(join(tmpdir(), "acp-effort-")), "agent.jsonl")
  const r = rig("", { agentLog })
  const sent = () => readFileSync(agentLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method?: string; params?: { configId?: string; value?: string } })
    .filter((frame) => frame.method === "session/set_config_option").map((frame) => `${frame.params?.configId}=${frame.params?.value}`)
  const notes = (sessionId: string) => records(r, sessionId).filter((x) => x.kind === "acp-note").map((x) => (x as { text: string }).text)
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", modelId: "fake/large", effort: "high", prompt: "hi", userText: "hi" })
    await untilIdle(r, "s1")
    assert.deepEqual(sent(), ["model=fake/large", "effort=high"], "the effort goes out after the model whose option carries it")
    assert.deepEqual(notes("s1"), [])

    await r.bridge.spawnDispatch({ threadSlug: "t2", sessionId: "s2", cwd: r.stateDir, agentId: "fake", modelId: "fake/large", effort: "max", prompt: "hi", userText: "hi" })
    await untilIdle(r, "s2", "t2")
    assert.match(notes("s2")[0] ?? "", /has no max effort for fake\/large \(it offers low, medium, high\); it runs at low/)

    await r.bridge.spawnDispatch({ threadSlug: "t3", sessionId: "s3", cwd: r.stateDir, agentId: "fake", modelId: "fake/small", effort: "high", prompt: "hi", userText: "hi" })
    await untilIdle(r, "s3", "t3")
    assert.match(notes("s3")[0] ?? "", /offers no reasoning effort for fake\/small/)

    // A live session takes a new effort in place; the same level twice sends nothing.
    await r.bridge.setModel("t1", "s1", "fake/large", "medium")
    await r.bridge.setModel("t1", "s1", "fake/large", "medium")
    assert.deepEqual(sent().slice(-1), ["effort=medium"])
    assert.equal(sent().filter((x) => x === "effort=medium").length, 1)
  } finally { await teardown(r) }
})

test("acp-bridge: a session opens in the agent's auto mode, through whichever shape the agent advertises it in", async () => {
  const modeFrames = async (fakeMode: string) => {
    const agentLog = join(mkdtempSync(join(tmpdir(), "acp-mode-")), "agent.jsonl")
    const r = rig(fakeMode, { agentLog })
    try {
      await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "hi", userText: "hi" })
      await untilIdle(r, "s1")
    } finally { await teardown(r) }
    return readFileSync(agentLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .filter((frame) => frame.method === "session/set_mode" || frame.method === "session/set_config_option" || frame.method === "session/prompt")
      .map((frame) => frame.method === "session/prompt" ? "prompt" : frame.method === "session/set_mode" ? `set_mode ${frame.params?.modeId}` : `${frame.params?.configId}=${frame.params?.value}`)
  }
  assert.deepEqual(await modeFrames("modes-config"), ["mode=auto", "prompt"], "agy's shape: a mode-category config option, set before the first prompt")
  assert.deepEqual(await modeFrames("modes-legacy"), ["set_mode auto", "prompt"], "the older `modes` field goes through session/set_mode")
  assert.deepEqual(await modeFrames(""), ["prompt"], "an agent with no auto mode is sent nothing")
})

test("acp-bridge: bypassPermissions appends bypassArgs and skips mode=auto; auto omits bypassArgs and switches to auto", async () => {
  const runCase = async (permissionMode: "bypassPermissions" | "auto", bypassArgs?: readonly string[]) => {
    const agentLog = join(mkdtempSync(join(tmpdir(), "acp-bypass-")), "agent.jsonl")
    let spawnedArgs: string[] = []
    const recordingHost: AcpHost = (opts) => {
      spawnedArgs = [...opts.args]
      // Strip the synthetic flag before running node on FAKE so node doesn't reject it as a node flag.
      const nodeArgs = opts.args.filter((a) => a !== "--dangerously-skip-permissions")
      return directAcpHost(spawnAcpChild)({ ...opts, args: nodeArgs })
    }
    const r = rig("modes-config", { agentLog, bypassArgs, host: recordingHost })
    try {
      await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", permissionMode, prompt: "hi", userText: "hi" })
      await untilIdle(r, "s1")
    } finally { await teardown(r) }
    const frames = readFileSync(agentLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .filter((frame) => frame.method === "session/set_mode" || frame.method === "session/set_config_option" || frame.method === "session/prompt")
      .map((frame) => frame.method === "session/prompt" ? "prompt" : frame.method === "session/set_mode" ? `set_mode ${frame.params?.modeId}` : `${frame.params?.configId}=${frame.params?.value}`)
    return { spawnedArgs, frames }
  }
  const bypassed = await runCase("bypassPermissions", ["--dangerously-skip-permissions"])
  assert.ok(bypassed.spawnedArgs.includes("--dangerously-skip-permissions"), "bypassPermissions appends bypassArgs to the agent argv")
  assert.deepEqual(bypassed.frames, ["prompt"], "bypassed daemon is not downgraded to mode=auto")

  const auto = await runCase("auto", ["--dangerously-skip-permissions"])
  assert.ok(!auto.spawnedArgs.includes("--dangerously-skip-permissions"), "auto mode omits bypassArgs")
  assert.deepEqual(auto.frames, ["mode=auto", "prompt"], "auto mode switches the session to mode=auto")

  const fallback = await runCase("bypassPermissions", undefined)
  assert.deepEqual(fallback.frames, ["mode=auto", "prompt"], "an agent without bypassArgs still falls back to mode=auto")
})

test("acp-bridge: buildAcpPermissionInteraction recognizes agy's CommandLine rawInput as a command-approval", () => {
  const built = buildAcpPermissionInteraction(
    {
      sessionId: "acp_1",
      toolCall: { toolCallId: "tc_1", kind: "execute", title: "pnpm run vscode:install", rawInput: { CommandLine: "pnpm run vscode:install", BypassSandbox: true } },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
    { projectId: "proj-1", threadSlug: "t1", sessionId: "s1", cwd: "/repo" },
    { id: "antigravity", label: "Antigravity CLI" },
  )
  assert.ok(built)
  assert.equal(built.request.payload.kind, "command-approval")
  assert.equal(built.request.payload.command.summary, "pnpm run vscode:install")
  assert.ok(!built.request.payload.command.preview.includes("CommandLine:"), "CommandLine is not duplicated in preview")
})

test("acp-bridge: agentModels reads the advertised list through a throwaway session and caches it", async () => {
  const r = rig()
  try {
    const first = await r.bridge.agentModels("fake", r.stateDir)
    assert.deepEqual(first.models, [{ id: "fake/small", name: "Fake Small" }, { id: "fake/large", name: "Fake Large" }])
    assert.equal(first.current, "fake/small")
    assert.equal(first.error, undefined)
    const again = await r.bridge.agentModels("fake", r.stateDir)
    assert.equal(again, first, "the second read is the cached object, no second child")
    const missing = await r.bridge.agentModels("nope", r.stateDir)
    assert.deepEqual(missing.models, [])
    assert.match(missing.error ?? "", /nope/)
  } finally { await teardown(r) }
})

// ---- THE DETACHED DAEMON: an agent and its turn outlive the bridge ----------------------------------
// The whole reason acp-daemon.ts exists (maintainer 2026-09-24: an ACP restart ended the agent, its
// turn and every sub-agent inside it). Bridge A is shut down MID-TURN — exactly what an ntwine restart
// does — and bridge B, a fresh instance over the same state dir, warms up and carries the turn to its
// real ending. The plain-child control shows the turn dying instead.

const pending = (r: Rig, slug = "t1", sessionId = "s1") => r.store.listPending({ projectId: "proj-1", threadSlug: slug, sessionId })

async function untilTurnActive(r: Rig, sessionId: string, slug = "t1"): Promise<void> {
  for (let i = 0; i < 250; i++) {
    if (r.bridge.turnLiveness(slug, sessionId)?.turnActive) return
    await new Promise((res) => setTimeout(res, 20))
  }
  throw new Error("turn never started")
}

test("acp-bridge: a turn survives the bridge shutting down mid-turn; a fresh bridge reattaches and records its real ending", async () => {
  const a = rig()
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "SLOW count", userText: "SLOW count" })
    await untilTurnActive(a, "s1")
    await new Promise((res) => setTimeout(res, 300)) // let a few chunks stream first
    await a.bridge.shutdown() // the restart: the socket drops, the agent does not
    const record = liveAcpDaemonRecord(a.stateDir, "s1")
    assert.ok(record, "the daemon is still running after the bridge went away")
    // Its birth, so a stranger on a reused pid after a reboot is not taken for it (daemon-identity.ts).
    if (process.platform === "linux") assert.equal(record.processStart, processStartTime(record.daemonPid))
    const beforeReattach = records(a, "s1")
    assert.equal(beforeReattach.filter((x) => x.kind === "turn-end").length, 0, "shutting down did NOT write a turn-end: the turn is still running")
    assert.equal(beforeReattach.filter((x) => x.kind === "provider-error").length, 0)

    b = rig("", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, true, "the reattached bridge sees the turn as live")
    await untilIdle(b, "s1", "t1", 15_000)
    const after = records(b, "s1")
    assert.ok(after.some((x) => x.kind === "acp-note" && /Reattached to the running Fake agent/.test((x as { text: string }).text)))
    assert.equal(after.filter((x) => x.kind === "turn-start").length, 1, "one turn, not two")
    const end = after.filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.equal(end.length, 1)
    assert.equal(end[0]!.successful, true)
    assert.match(end[0]!.finalText ?? "", /PONG$/, "the turn's real ending, streamed after the reattach")
    const streamed = after.filter((x) => x.kind === "assistant-text").map((x) => (x as { text: string }).text).join("")
    for (let i = 1; i <= 200; i++) assert.ok(streamed.includes(`${i}\n`), `chunk ${i} — streamed while nobody was attached — was replayed into the transcript`)
    assert.equal(after.filter((x) => x.kind === "provider-error").length, 0)
    // The same session takes an ordinary follow-up afterwards, still on the same daemon.
    const follow = await b.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", text: "again", acpSessionId: record.sessionId })
    assert.equal(follow.state, "delivered")
    assert.equal(liveAcpDaemonRecord(a.stateDir, "s1")?.generation, record.generation, "no new agent process was started")
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: a permission card open at shutdown is raised afresh by the reattached bridge, and its answer reaches the agent", async () => {
  const a = rig("ask-permission")
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "go", userText: "go" })
    for (let i = 0; i < 100 && pending(a).length === 0; i++) await new Promise((res) => setTimeout(res, 20))
    assert.equal(pending(a).length, 1, "the card is up")
    await a.bridge.shutdown()
    assert.equal(pending(a).length, 0, "the dead runtime's card is cancelled on its side")

    b = rig("ask-permission", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    for (let i = 0; i < 100 && pending(b).length === 0; i++) await new Promise((res) => setTimeout(res, 20))
    const card = pending(b)[0]
    assert.ok(card, "the daemon re-sent the unanswered request and the new bridge raised the card")
    const scope = { projectId: "proj-1", threadSlug: "t1", sessionId: "s1" }
    b.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: card.id, sessionEpoch: card.owner.sessionEpoch, capabilityRevision: card.owner.capabilityRevision, expectedRecordRevision: card.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await untilIdle(b, "s1", "t1", 15_000)
    const result = records(b, "s1").find((x) => x.kind === "tool-result") as { text: string } | undefined
    assert.equal(result?.text, "removed", "the allow reached the agent through the daemon")
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: CONTROL — with a plain child instead of the daemon, shutting down mid-turn ends the turn", async () => {
  const r = rig("", { direct: true })
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "SLOW count", userText: "SLOW count" })
    await untilTurnActive(r, "s1")
    await r.bridge.shutdown()
    assert.equal(liveAcpDaemonRecord(r.stateDir, "s1"), null, "no daemon was ever forked")
    // The child exited with its stdin; nothing is left to reattach to, and a fresh bridge finds no turn.
    const b = rig("", { stateDir: r.stateDir, direct: true })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake" }])
    assert.equal(b.bridge.turnLiveness("t1", "s1"), undefined, "the turn died with the runtime")
    await teardown(b)
  } finally { await teardown(r) }
})

test("acp-bridge: releasing a session ends its daemon, and a new open starts a new agent process", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "hi", userText: "hi" })
    await untilIdle(r, "s1")
    const first = liveAcpDaemonRecord(r.stateDir, "s1")
    assert.ok(first)
    r.bridge.releaseSession("t1", "s1", "session-deleted")
    for (let i = 0; i < 200 && liveAcpDaemonRecord(r.stateDir, "s1"); i++) await new Promise((res) => setTimeout(res, 25))
    assert.equal(liveAcpDaemonRecord(r.stateDir, "s1"), null, "the daemon and its agent are gone")
    await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text: "again", acpSessionId: first.sessionId })
    await untilIdle(r, "s1")
    const second = liveAcpDaemonRecord(r.stateDir, "s1")
    assert.ok(second && second.generation !== first.generation, "a fresh daemon for the re-opened session")
  } finally { await teardown(r) }
})

// The 2026-09-30 race, ACP edition: the waker delivering answers and the operator's own send reach a
// session with no live agent in the same instant. Each open found no daemon and forked one; both
// attaches reached the same daemon, which serves one client at a time, so the later hung up the earlier
// (whose next write then failed EPIPE) and BOTH follow-ups failed. Now concurrent opens of one session
// share one. Negative control: against the pre-fix bridge the host is asked twice and both reject.
test("acp-bridge: two concurrent follow-ups to a session with no live agent share ONE open, and both reach it", async () => {
  let hostCalls = 0
  const stateDir = mkdtempSync(join(tmpdir(), "acp-bridge-"))
  const agentLog = join(stateDir, "agent-frames.jsonl")
  const r = rig("", { stateDir, agentLog, host: async (o) => { hostCalls++; return daemonAcpHost(o) } })
  try {
    const input = (text: string) => ({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", text, deliveryId: text })
    const [a, b] = await Promise.all([r.bridge.followUp(input("the waker's answers")), r.bridge.followUp(input("the operator's send"))])
    assert.equal(hostCalls, 1, "one open, shared")
    assert.deepEqual([a.state, b.state], ["delivered", "queued"], "the first runs, the second queues behind it")
    await untilIdle(r, "s1")
    const frames = readFileSync(agentLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { method?: string; params?: { prompt?: Array<{ text?: string }> } })
    assert.equal(frames.filter((f) => f.method === "initialize").length, 1, "one agent process")
    assert.deepEqual(frames.filter((f) => f.method === "session/prompt").map((f) => f.params?.prompt?.[0]?.text), ["the waker's answers", "the operator's send"])
  } finally { await teardown(r) }
})

test("buildAcpPermissionInteraction: multi-line agy CommandLine/title and hostile chars still produce a valid card", () => {
  const multilineCmd = "ntwinectl ask --input - <<'JSON'\n{\"questions\": [{\"question\": \"Ship it?\"}]}\nJSON"
  const owner = { projectId: "proj-1", threadSlug: "command-approvals", sessionId: "s1", cwd: "/Users/ssalb/ntwine" }
  const agent = { id: "antigravity", label: "Antigravity CLI" }
  const options = [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
    { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
  ]

  const built = buildAcpPermissionInteraction({
    sessionId: "acp-1",
    toolCall: { toolCallId: "call_123", kind: "execute", title: multilineCmd, rawInput: { CommandLine: multilineCmd, BypassSandbox: true } },
    options,
  }, owner, agent)
  assert.ok(built, "multi-line title/CommandLine must not fail InteractionRequest validation and silently deny")
  assert.equal(built.request.payload.kind, "command-approval")
  assert.ok(!built.request.payload.title.includes("\n"), "title is collapsed to a single line")
  assert.ok(!built.request.source.label?.includes("\n"), "source.label is collapsed to a single line")
  assert.ok(built.request.payload.command.preview.includes("\n"), "command.preview preserves newlines")
  const store = createInteractionStore(new Database(":memory:"))
  assert.ok(store.create(built.request).interaction.id, "InteractionStore accepts the built card")

  // Hostile/edge inputs: >256-char toolCallId, control/bidi chars, >256-line preview, >512-byte multi-byte title.
  const hugeLines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n")
  const hostile = buildAcpPermissionInteraction({
    sessionId: "acp-1",
    toolCall: {
      toolCallId: `call_${"x".repeat(400)}\n`,
      kind: "execute",
      title: `\u001b[31m\u202e${"🚀".repeat(160)}\nsecond line`,
      rawInput: { CommandLine: `echo "\u0000hi"\n${hugeLines}` },
    },
    options: [
      { optionId: "allow_once", name: `Allow\n${"🎉".repeat(160)}`, kind: "allow_once" },
      { optionId: "reject_once", name: "Reject\u202e", kind: "reject_once" },
    ],
  }, owner, agent)
  assert.ok(hostile, "control/bidi chars, overlong toolCallId, >256 lines and >512-byte emoji labels are sanitized")
  assert.equal(hostile.request.payload.kind, "command-approval")
  assert.ok(hostile.request.providerRequestId.length <= 256)
  assert.ok(hostile.request.payload.command.preview.split("\n").length <= 256)
  assert.ok(store.create(hostile.request).interaction.id)
})

// Window A (live on @overnight-hardening, 2026-11-20): the turn finished WHILE ntwine was restarting
// (nobody attached to the daemon). Pre-fix, the daemon deleted `session/prompt` from pending and queued
// its response under the dead client's id; on reattach `hello.outstanding` was empty, `live.turn` stayed
// undefined, all queued `agent_message_chunk`s were dropped, and `turn-end` was never written.
test("acp-bridge: a turn that finishes while detached is replayed and closed on reattach", async () => {
  const a = rig()
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "WAIT:250", userText: "WAIT:250" })
    await untilTurnActive(a, "s1")
    await a.bridge.shutdown() // detach while the agent is still inside WAIT:250
    const record = liveAcpDaemonRecord(a.stateDir, "s1")
    assert.ok(record, "the daemon survived shutdown")
    // Wait long enough for the fake agent to finish WAIT:250, emit PONG + usage_update, and reply
    // to `session/prompt` while NO client is attached.
    await new Promise((res) => setTimeout(res, 500))

    b = rig("", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    await untilIdle(b, "s1", "t1", 5_000)

    const after = records(b, "s1")
    assert.equal(after.filter((x) => x.kind === "turn-start").length, 1, "one turn, not two")
    const ends = after.filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.equal(ends.length, 1, "turn-end was written after adopting the completed prompt")
    assert.equal(ends[0]!.successful, true)
    assert.equal(ends[0]!.finalText, "PONG", "the assistant text streamed while detached was replayed")
    assert.equal(after.filter((x) => x.kind === "assistant-text").map((x) => (x as { text: string }).text).join(""), "PONG")
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, false, "thread is idle after adopting the finished turn")
    // Follow-up still works on the same daemon.
    const follow = await b.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", text: "next", acpSessionId: record.sessionId })
    assert.equal(follow.state, "delivered")
    await untilIdle(b, "s1", "t1", 5_000)
    assert.equal(liveAcpDaemonRecord(a.stateDir, "s1")?.generation, record.generation)
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: reattaching to an idle daemon closes an orphaned open turn in the transcript", async () => {
  const a = rig()
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "hi", userText: "hi" })
    await untilIdle(a, "s1", "t1", 5_000)
    await a.bridge.shutdown()
    // Simulate a transcript left with an unclosed turn-start (e.g. from a pre-fix daemon).
    const writer = new AcpTranscriptWriter(acpTranscriptPath(a.stateDir, "s1"))
    writer.append({ kind: "turn-start", at: new Date().toISOString() })

    b = rig("", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    const after = records(b, "s1")
    const lastTurn = [...after].reverse().find((x) => x.kind === "turn-start" || x.kind === "turn-end") as { kind: string; successful?: boolean } | undefined
    assert.equal(lastTurn?.kind, "turn-end", "orphaned turn-start was closed on reattach")
    assert.equal(lastTurn?.successful, false)
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, false)
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: unsolicited updates after session/prompt open a turn, hold it while a tool is open, and record final text on idle close", async () => {
  // unsolicitedIdleMs (60ms) is SHORTER than the fake agent's 140ms tool call, proving an open tool holds the turn.
  const r = rig("unsolicited-wake", { direct: true, unsolicitedIdleMs: 60 })
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "fake", prompt: "SPAWN", userText: "SPAWN" })
    await untilIdle(r, "s1")
    // Wait for the autonomous wake to start and finish (40ms delay + 140ms tool + 60ms idle close).
    const t0 = Date.now()
    while (records(r, "s1").filter((x) => x.kind === "turn-end").length < 2) {
      if (Date.now() - t0 > 3_000) throw new Error("unsolicited turn did not complete")
      await new Promise((res) => setTimeout(res, 20))
    }
    const recs = records(r, "s1")
    assert.equal(recs.filter((x) => x.kind === "turn-start").length, 2, "unsolicited wake opened a second turn")
    const ends = recs.filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.equal(ends.length, 2, "open tool held the turn until it finished, producing one clean turn-end")
    assert.equal(ends[1]!.successful, true)
    assert.equal(ends[1]!.finalText, "Subagent finished: result is 42")
    assert.ok(recs.some((x) => x.kind === "reasoning" && (x as { text?: string }).text === "subagent returned"))
    assert.ok(recs.some((x) => x.kind === "tool-call" && (x as { id?: string }).id === "wake_call_1"))
    assert.ok(recs.some((x) => x.kind === "tool-result" && (x as { id?: string }).id === "wake_call_1"))
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.turnActive, false)
  } finally { await teardown(r) }
})

// Live bug on @release-announcement (2026-12-03): when `agy acp` backgrounds a `run_command` or
// `schedule`, it holds `session/prompt` open after the model replies (`agyTurnEnded === true`), so
// every Enter follow-up queued forever until Ctrl+Enter sent `session/cancel`. Sending a fresh
// `session/prompt` resolves the prior RPC cleanly with `end_turn` without killing background tasks.
test("acp-bridge: Antigravity turn held open by a background task settles when idle and delivers follow-ups without cancel", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-bridge-"))
  const agyHome = mkdtempSync(join(tmpdir(), "acp-agy-home-"))
  const agentLog = join(stateDir, "agent-frames.jsonl")
  const r = rig("background-hold", { agentId: "antigravity", stateDir, agyHome, agentLog, backgroundIdleMs: 60 })
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "antigravity", prompt: "BG_HOLD", userText: "BG_HOLD" })
    await untilIdle(r, "s1", "t1", 3_000)

    const afterFirst = records(r, "s1")
    const firstEnds = afterFirst.filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.equal(firstEnds.length, 1, "turn-end written once agy went idle even though session/prompt stayed open")
    assert.equal(firstEnds[0]!.successful, true)
    assert.equal(firstEnds[0]!.finalText, "READY")

    const follow = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "antigravity", text: "second" })
    assert.equal(follow.state, "delivered", "Enter follow-up delivers immediately instead of hanging in the queue")
    await untilIdle(r, "s1", "t1", 3_000)

    const all = records(r, "s1")
    assert.equal(all.filter((x) => x.kind === "turn-start").length, 2)
    const ends = all.filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.equal(ends.length, 2, "late response to the parked prompt must not write a duplicate turn-end")
    assert.equal(ends[1]!.finalText, "REPLY:second")
    const frames = readFileSync(agentLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { method?: string })
    assert.equal(frames.filter((f) => f.method === "session/cancel").length, 0, "no session/cancel was needed")
  } finally { await teardown(r) }
})

test("acp-bridge: followUp settles an idle background-parked Antigravity turn before backgroundIdleMs, but queues while a new turn has not yet grown the transcript", async () => {
  const agyHome = mkdtempSync(join(tmpdir(), "acp-agy-home-"))
  // Huge backgroundIdleMs so only followUp's synchronous check can settle Turn 1.
  const r = rig("background-hold", { agentId: "antigravity", direct: true, agyHome, backgroundIdleMs: 60_000 })
  try {
    await r.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "antigravity", prompt: "BG_HOLD", userText: "BG_HOLD" })
    // Wait until READY has been written (meaning transcript.jsonl now has Turn 1's PLANNER_RESPONSE).
    const t0 = Date.now()
    while (!records(r, "s1").some((x) => x.kind === "context-usage")) {
      if (Date.now() - t0 > 3_000) throw new Error("turn 1 did not emit usage_update")
      await new Promise((res) => setTimeout(res, 20))
    }
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.turnActive, true, "still held before backgroundIdleMs")

    // Turn 2 sleeps 250ms BEFORE writing to transcript.jsonl, so Turn 1's PLANNER_RESPONSE stays at EOF.
    const second = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "antigravity", text: "STALE_WAIT:250" })
    assert.equal(second.state, "delivered", "followUp settled the idle background-parked turn immediately")

    // Immediately send a 3rd message while Turn 2 is genuinely in flight and transcript.jsonl still ends with Turn 1's reply.
    const third = await r.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: r.stateDir, agentId: "antigravity", text: "third" })
    assert.equal(third.state, "queued", "must not mistake Turn 1's stale PLANNER_RESPONSE for Turn 2 having ended")

    await untilIdle(r, "s1", "t1", 5_000)
    const ends = records(r, "s1").filter((x) => x.kind === "turn-end") as Array<{ finalText?: string }>
    assert.deepEqual(ends.map((e) => e.finalText), ["READY", "REPLY:STALE_WAIT:250", "REPLY:third"])
  } finally { await teardown(r) }
})

test("acp-bridge: silent background tool completion after settlement records tool-result without a phantom turn; wake completion closes cleanly on late prompt return", async () => {
  const agyHome1 = mkdtempSync(join(tmpdir(), "acp-agy-home-"))
  const silent = rig("background-hold", { agentId: "antigravity", direct: true, agyHome: agyHome1, backgroundIdleMs: 50, unsolicitedIdleMs: 500 })
  try {
    await silent.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: silent.stateDir, agentId: "antigravity", prompt: "BG_FINISH_SILENT:150", userText: "BG_FINISH_SILENT:150" })
    await untilIdle(silent, "s1", "t1", 3_000)
    await new Promise((res) => setTimeout(res, 250))
    const recs = records(silent, "s1")
    assert.equal(recs.filter((x) => x.kind === "turn-start").length, 1, "silent completion opened no phantom turn")
    assert.equal(recs.filter((x) => x.kind === "turn-end").length, 1)
    assert.ok(recs.some((x) => x.kind === "tool-result" && (x as { id?: string }).id === "bg_call_1"), "background tool result was still recorded")
  } finally { await teardown(silent) }

  const agyHome2 = mkdtempSync(join(tmpdir(), "acp-agy-home-"))
  const wake = rig("background-hold", { agentId: "antigravity", direct: true, agyHome: agyHome2, backgroundIdleMs: 50, unsolicitedIdleMs: 5_000 })
  try {
    await wake.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: wake.stateDir, agentId: "antigravity", prompt: "BG_FINISH_WAKE:150", userText: "BG_FINISH_WAKE:150" })
    await untilIdle(wake, "s1", "t1", 3_000)
    // Even with unsolicitedIdleMs=5000, the parked prompt's late `end_turn` closes the wake turn immediately.
    const t0 = Date.now()
    while (records(wake, "s1").filter((x) => x.kind === "turn-end").length < 2) {
      if (Date.now() - t0 > 1_500) throw new Error("wake turn did not close on parked prompt return")
      await new Promise((res) => setTimeout(res, 20))
    }
    const ends = records(wake, "s1").filter((x) => x.kind === "turn-end") as Array<{ successful: boolean; finalText?: string }>
    assert.deepEqual(ends.map((e) => [e.successful, e.finalText]), [[true, "READY"], [true, "FINISHED"]])
  } finally { await teardown(wake) }
})

test("acp-bridge: reattaching to a daemon whose background-parked Antigravity turn already settled does not reopen it", async () => {
  const agyHome = mkdtempSync(join(tmpdir(), "acp-agy-home-"))
  const a = rig("background-hold", { agentId: "antigravity", agyHome, backgroundIdleMs: 50 })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "antigravity", prompt: "BG_HOLD", userText: "BG_HOLD" })
    await untilIdle(a, "s1", "t1", 3_000)
    await a.bridge.shutdown()

    b = rig("background-hold", { agentId: "antigravity", stateDir: a.stateDir, agyHome, backgroundIdleMs: 50 })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "antigravity" }])
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, false, "already-settled parked prompt stays idle after reattach")
    assert.equal(records(b, "s1").filter((x) => x.kind === "turn-end").length, 1)

    const follow = await b.bridge.followUp({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "antigravity", text: "after-restart" })
    assert.equal(follow.state, "delivered")
    await untilIdle(b, "s1", "t1", 3_000)
    const ends = records(b, "s1").filter((x) => x.kind === "turn-end") as Array<{ finalText?: string }>
    assert.deepEqual(ends.map((e) => e.finalText), ["READY", "REPLY:after-restart"])
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: hot-restart superseding a live daemon client mid-turn writes no provider-error or premature turn-end", async () => {
  const a = rig()
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "SLOW count", userText: "SLOW count" })
    await untilTurnActive(a, "s1")
    await new Promise((res) => setTimeout(res, 200))

    // New server generation connects to the live daemon BEFORE the old server calls shutdown().
    b = rig("", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    await new Promise((res) => setTimeout(res, 150))

    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, true)
    assert.equal(hasOpenAcpTurn(acpTranscriptPath(a.stateDir, "s1")), true, "transcript stays open while superseded turn runs")
    assert.equal(records(b, "s1").filter((x) => x.kind === "provider-error").length, 0, "superseded socket must not write provider-error")
    assert.equal(records(b, "s1").filter((x) => x.kind === "turn-end").length, 0, "superseded socket must not close the turn")

    await untilIdle(b, "s1", "t1", 15_000)
    const after = records(b, "s1")
    assert.equal(after.filter((x) => x.kind === "provider-error").length, 0)
    assert.deepEqual(after.filter((x) => x.kind === "turn-end").map((x) => (x as { successful?: boolean }).successful), [true])
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})

test("acp-bridge: reattaching to a live turn whose transcript was closed by a stale turn-end re-opens the turn bracket", async () => {
  const a = rig()
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake", prompt: "SLOW count", userText: "SLOW count" })
    await untilTurnActive(a, "s1")
    await a.bridge.shutdown()

    // Simulate a pre-fix restart that appended a bogus provider-error + turn-end before detaching.
    const writer = new AcpTranscriptWriter(acpTranscriptPath(a.stateDir, "s1"))
    writer.append({ kind: "provider-error", at: new Date().toISOString(), error: { message: "session/prompt: agent connection closed (exit ?)" } })
    writer.append({ kind: "turn-end", at: new Date().toISOString(), successful: false })
    assert.equal(hasOpenAcpTurn(writer.path), false)

    b = rig("", { stateDir: a.stateDir })
    await b.bridge.warmUp([{ threadSlug: "t1", sessionId: "s1", cwd: a.stateDir, agentId: "fake" }])
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, true)
    assert.equal(hasOpenAcpTurn(writer.path), true, "reattach re-opened the turn with turn-start so tailer reports running")

    await untilIdle(b, "s1", "t1", 15_000)
    const ends = records(b, "s1").filter((x) => x.kind === "turn-end") as Array<{ successful?: boolean }>
    assert.equal(ends.length, 2)
    assert.equal(ends[1]!.successful, true)
  } finally {
    await teardown(a)
    if (b) await teardown(b)
  }
})
