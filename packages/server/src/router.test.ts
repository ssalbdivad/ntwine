import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { mountRouter } from "@ntwine/rpc/server"
import { stripFollowUpRiders, verbosityNote, type BoardSnapshot, type Settings, type ThreadView, type TranscriptMessage } from "@ntwine/shared"
import type { BoardManager } from "./board.ts"
import { appendDelivery, parseDeliveryLedger, projectDeliveryLedger } from "./delivery-ledger.ts"
import { createWakeDeliveryStore } from "./wake-store.ts"
import { Bus, Emitter } from "./bus.ts"
import { createClaudeBackend } from "./backend/claude.ts"
import {
  addProjectAtPath,
  createRouter,
  completeRegisteredThread,
  completionConfirmationHold,
  completionNeedsConfirmation,
  hasPendingPermissionChange,
  hasUnresolvedBackgroundOps,
  isAppServerCodexRow,
  stopAndForgetRegisteredRuntime,
  stopRuntimeBySlug,
  stopThreadRuntime,
} from "./router.ts"
import { projectTranscriptPageAgentLifecycles } from "./transcript.ts"
import { readProjectIdFile, writeProjectIdFile } from "./project-root.ts"
import { findByPath, listProjects, registerProject } from "./project-registry.ts"
import { createThreadNamer } from "./thread-names.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { PeerRunningError, type ClaimForRunOptions, type PeerService } from "./peer-service.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import type { Tailer } from "./tailer.ts"
const noopTailer: Tailer = {
  get: () => undefined,
  foreignIds: () => [],
  subAgent: () => undefined,
  forget: () => {},
  start: () => {},
  stop: () => {},
  tick: () => {},
}

test("agent lifecycle overlay replaces spawn latency with the retained child runtime", () => {
  const dispatch = {
    name: "Spawn agent",
    detail: "review-runtime",
    agentId: "call_child",
    status: "completed" as const,
    durationMs: 533,
  }
  const page = {
    messages: [{ role: "assistant" as const, text: "", tools: [dispatch], parts: [{ kind: "tools" as const, tools: [dispatch] }] }],
    beforeCursor: null,
    hasEarlier: false,
    reachedTurnBoundary: true,
    transcriptKey: "test-key",
  }
  const projected = projectTranscriptPageAgentLifecycles(page, (id) => id === "call_child" ? {
    startedAt: "2026-07-31T14:50:00.000Z",
    finishedAt: "2026-07-31T15:03:00.000Z",
    outcome: "completed",
  } : undefined)
  const expected = { ...dispatch, agentStatus: "completed" as const, agentElapsedMs: 13 * 60_000 }
  assert.deepEqual(projected.messages[0].tools[0], expected)
  assert.deepEqual(projected.messages[0].parts[0], { kind: "tools", tools: [expected] }, "ordered parts receive the same overlay")
  assert.equal("agentStatus" in page.messages[0].tools[0], false, "the transcript cache projection is not mutated")
})

function row(slug: string): SessionRow {
  return {
    slug,
    session_id: `sid-${slug}`,
    thread_name: `ntwine-${slug}`,
    spawned_at: "2026-07-12T00:00:00.000Z",
    last_read_at: null,
    unread: 0,
    exited: 1,
    archived: 0,
    rested_at: null,
    title_auto: 0,
    title: slug,
    state: "open",
    meta: null,
    seen_at: null,
    transcript_id: null,
    permission_mode: null,
  }
}

function harness(tailer: Tailer = noopTailer) {
  const dir = mkdtempSync(join(tmpdir(), "ntwine-router-permission-"))
  const project: Project = { dir, id: "router-permission", name: "test", label: "test", stateDir: dir, cwdSlug: "test" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  const snapshot: BoardSnapshot = {
    projectDir: dir,
    projectName: "test",
    projectLabel: "test",
    threads: [],
    errors: [],
    warnings: [],
  }
  let refreshes = 0
  const board: BoardManager = {
    snapshot: async () => snapshot,
    currentSeq: () => 0,
    rebuild: async () => snapshot,
    refresh: () => {
      refreshes++
      return snapshot
    },
    start: async () => {},
    stop: async () => {},
  }
  const backend = createClaudeBackend({ logDir: join(dir, "logs") })
  const settings = { permissionMode: "auto" } as unknown as Settings
  // createRouter is lazy: unrelated procedures do not read the omitted context fields. Keep this
  // focused on the permission route's real storage/board/backend dependencies.
  const ctx = {
    project,
    storage,
    board,
    tailer,
    // followUp pushes a transcript frame the moment it opens a ledger entry (the ledger is not JSONL
    // bytes, so nothing else would). Tests only need it to exist; assertions read the ledger itself.
    transcriptChange: new Emitter<string[]>(),
    // The tailer's turn-done notification rides this, and a held ("Send to queue") message is released on it.
    bus: new Bus(),
    backendFor: () => backend,
    getSettings: () => settings,
    // These threads started no terminals, and no slug here names one.
    terminalRunner: {
      live: () => [],
      has: () => false,
      stopMany: async () => {},
      terminals: () => [],
    },
    dispatcher: {
      dispatch: async () => ({ slug: "dispatched", sessionId: "sid-dispatched" }),
    },
  } as unknown as AppContext
  const addExitedThread = (slug: string) =>
    snapshot.threads.push({
      id: slug,
      title: slug,
      status: "active",
      hasPlan: false,
      mechanism: null,
      humanBlocked: false,
      ready: false,
      dependsOn: [],
      externalDeps: [],
      agents: [],
      errors: [],
      warnings: [],
      runtime: "exited",
      unread: false,
      archived: false,
      subAgents: [],
      bgShells: [],
      watches: [],
      pendingQuestion: false,
      questions: [],
      kind: "session",
      foreign: false,
    } satisfies ThreadView)
  // `ctx` is exposed so a test can install an optional collaborator (e.g. codexAppServer) after
  // construction; createRouter closes over the object and reads those fields per-call, not at build time.
  return { dir, ctx, storage, board, snapshot, router: createRouter(ctx), addExitedThread, refreshes: () => refreshes }
}

// `archived` is a LEGACY column, and writing it is not archiving. `effectiveSessionState` (board.ts)
// reads it only when `state` is NULL — "an explicit state write wins" — and every row the dispatch path
// creates has `state = "open"` written explicitly. So an archiveThread that only set the column answered
// success while the card sat exactly where it was, which is what it did until 2026-08-08.
test("archiveThread archives the row a dispatch actually creates, not just the legacy bit", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("live-row"))          // state: "open", as dispatch writes it
    assert.equal(h.storage.getSession("live-row")?.state, "open")

    await h.router.archiveThread.handler({ input: { slug: "live-row" } })

    const after = h.storage.getSession("live-row")
    assert.equal(after?.state, "archived", "the state is what the board reads — setting `archived` alone is a no-op")
    assert.equal(after?.archived, 1, "and the legacy column stays in sync for pre-restart readers")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test("auto-titled sessions never read or mutate a same-slug legacy file through RPCs", async () => {
  const h = harness()
  const ntwine = join(h.dir, ".ntwine")
  const regular = join(ntwine, "auto-file.md")
  const repair = join(ntwine, "auto-repair.md")
  const external = join(h.dir, "outside.md")
  const linked = join(ntwine, "auto-link.md")
  const regularBody = "---\ntitle: Planted\nstatus: active\n---\nregular sentinel\n"
  try {
    mkdirSync(ntwine)
    writeFileSync(regular, regularBody)
    writeFileSync(repair, "repair sentinel\n")
    writeFileSync(external, "external sentinel\n")
    symlinkSync(external, linked)
    for (const slug of ["auto-file", "auto-repair", "auto-link"]) {
      h.storage.upsertSession({ ...row(slug), title_auto: 1 })
    }
    h.addExitedThread("auto-file")

    assert.deepEqual(await h.router.threadBody.handler({ input: { slug: "auto-file" } }), { markdown: "" })
    assert.deepEqual(await h.router.threadBody.handler({ input: { slug: "auto-link" } }), { markdown: "" })

    await h.router.archiveThread.handler({ input: { slug: "auto-file" } })
    for (const mutation of [
      () => h.router.markComplete.handler({ input: { slug: "auto-file" } }),
      () => h.router.setThreadStatus.handler({ input: { slug: "auto-file", status: "done" } }),
      () => h.router.dismissThread.handler({ input: { slug: "auto-file" } }),
      () => h.router.repairThread.handler({ input: { file: "auto-repair.md" } }),
    ]) {
      await assert.rejects(mutation, /session-first auto-titled threads do not own a legacy thread file/)
    }

    assert.equal(readFileSync(regular, "utf8"), regularBody)
    assert.equal(readFileSync(repair, "utf8"), "repair sentinel\n")
    assert.equal(readFileSync(external, "utf8"), "external sentinel\n")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test("renameThread RPC: commits a trimmed human title for Codex without touching the running agent", async () => {
  const h = harness()
  h.storage.upsertSession({ ...row("generated-slug"), title: "generated-slug", title_auto: 1, exited: 0 })
  h.storage.setBackend("generated-slug", "codex")
  const proc = h.router.renameThread
  const input = proc.input.parse({ slug: "generated-slug", title: "  Human-readable thread title  " })

  await proc.handler({ input })

  const saved = h.storage.getSession("generated-slug")!
  assert.equal(saved.title, "Human-readable thread title")
  assert.equal(saved.title_auto, 0)
  assert.equal(saved.exited, 0, "renaming metadata must not stop or reattach the live process")
  assert.equal(saved.backend, "codex")
  assert.equal(h.refreshes(), 1, "the saved title is published immediately through a board delta")
  h.storage.close()
})

test("renameThread RPC: empty titles are rejected and rowless/foreign threads remain read-only", async () => {
  const h = harness()
  const proc = h.router.renameThread
  assert.equal(proc.input.safeParse({ slug: "t", title: "   " }).success, false)
  assert.equal(proc.input.safeParse({ slug: "t", title: "x".repeat(201) }).success, false)
  await assert.rejects(proc.handler({ input: { slug: "external", title: "No row" } }), /not editable/)
  assert.equal(h.refreshes(), 0)
  h.storage.close()
})

// NAMES ARE NEVER DUPLICATED (thread-names.ts), and every writer is held to it — here the two the router
// owns: a human's rename (an inline error in the header editor) and the worker's `mcp__ntwine__title`
// (a refusal that names the holder). Each has its negative control: a distinct name goes straight in.
test("renameThread RPC: a human rename that duplicates an open thread's name is refused; a distinct one locks", async () => {
  const h = harness()
  h.storage.upsertSession(row("holder"))
  h.storage.setTitle("holder", "Shell budgets")
  h.storage.upsertSession({ ...row("mine"), title_auto: 1, title_locked: 0, title: "chop…" })
  await assert.rejects(
    h.router.renameThread.handler({ input: { slug: "mine", title: "shell-budgets" } }),
    /“Shell budgets” is already another open thread's name/,
  )
  assert.equal(h.storage.getSession("mine")?.title, "chop…", "the refused name never landed")
  assert.equal(h.storage.getSession("mine")?.title_locked, 0)
  await h.router.renameThread.handler({ input: { slug: "mine", title: "Budget defaults" } })
  assert.equal(h.storage.getSession("mine")?.title, "Budget defaults")
  assert.equal(h.storage.getSession("mine")?.title_locked, 1, "a human rename locks the name")
  // Renaming a thread to its own current name is not a collision with itself.
  await h.router.renameThread.handler({ input: { slug: "holder", title: "Shell budgets" } })
  h.storage.close()
})

test("setOwnThreadTitle RPC: a duplicate is refused NAMING its holder, a distinct one names an unnamed thread, and a named thread is never renamed", async () => {
  const h = harness()
  h.storage.upsertSession(row("holder"))
  h.storage.setTitle("holder", "Focus mode")
  h.storage.upsertSession({ ...row("worker"), title_auto: 1, title_locked: 0, title: "chop…" })
  const call = (title: string) => h.router.setOwnThreadTitle.handler({ input: { slug: "worker", title } })

  const dupe = await call("Focus Mode")
  assert.equal(dupe.accepted, false)
  assert.equal(dupe.lockedByHuman, false)
  assert.match(dupe.refusal ?? "", /already named "Focus mode" \(@focus-mode\)/)
  assert.match(dupe.refusal ?? "", /different one- or two-word subject/)
  assert.equal(h.storage.getSession("worker")?.title_worker_renamed, 0, "a refusal does not spend the rename")

  const long = await call("Fix the focus mode rail")
  assert.equal(long.accepted, false)
  assert.match(long.refusal ?? "", /longer than two words/)
  const untypable = await call("Visualization distinctions")
  assert.equal(untypable.accepted, false)
  assert.match(untypable.refusal ?? "", /@visualization-distinctions is 26 characters, past the limit of 20/)

  const ok = await call("Focus rail")
  assert.deepEqual(ok, { accepted: true, title: "Focus rail", lockedByHuman: false })
  assert.equal(h.storage.getSession("worker")?.title, "Focus rail")

  const again = await call("Rail focus")
  assert.equal(again.accepted, false)
  assert.match(again.refusal ?? "", /already named "Focus rail", and a name never changes once the board has shown it .* @focus-rail/)
  assert.equal(h.storage.getSession("worker")?.title, "Focus rail", "a name is final once it exists")

  // A minted name and a caller's dispatch title are names too: the worker never renames either.
  h.storage.upsertSession({ ...row("minted"), title_auto: 1, title_locked: 0, title: "chop…" })
  h.storage.setMintedTitle("minted", row("minted").session_id, "Perf review")
  h.storage.upsertSession({ ...row("spun"), title_auto: 0, title_locked: 0, title: "Cache review" })
  for (const slug of ["minted", "spun"]) {
    const refused = await h.router.setOwnThreadTitle.handler({ input: { slug, title: "Perf bench" } })
    assert.equal(refused.accepted, false, slug)
    assert.match(refused.refusal ?? "", /already named/)
  }
  assert.equal(h.storage.getSession("minted")?.title, "Perf review")
  assert.equal(h.storage.getSession("spun")?.title, "Cache review")
  h.storage.close()
})

test("setThreadPermission RPC: validates input and persists an exited thread override for next resume", async () => {
  const h = harness()
  h.storage.upsertSession(row("rpc-permission"))
  h.addExitedThread("rpc-permission")
  const proc = h.router.setThreadPermission
  assert.equal(proc.input.safeParse({ slug: "rpc-permission", permissionMode: "bogus" }).success, false)
  const result = await proc.handler({ input: { slug: "rpc-permission", permissionMode: "bypassPermissions" } })
  assert.deepEqual(result, { effect: "next-resume" })
  assert.equal(h.storage.getSession("rpc-permission")?.permission_mode, "bypassPermissions")
  h.storage.close()
})

// The permission/profile controllers are CLAUDE-only since the codex TUI composer was removed (they
// parse the pane with inspectClaudeComposer). A LEGACY codex row — dispatched before the app-server
// cutover, so codex_runtime is still NULL — must therefore persist like any other codex row instead of
// being handed to them, which is what gating on `codex_runtime === "app-server"` used to do.
test("setThreadPermission/setThreadProfile RPC: every row persists intent and reports next-resume", async () => {
  const h = harness()
  const slug = "legacy-codex-row"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex") // codex_runtime deliberately left NULL
  h.addExitedThread(slug)

  assert.deepEqual(
    await h.router.setThreadPermission.handler({ input: { slug, permissionMode: "bypassPermissions" } }),
    { effect: "next-resume" },
  )
  assert.deepEqual(
    await h.router.setThreadProfile.handler({ input: { slug, model: "gpt-5.6-sol", effort: "high" } }),
    { effect: "next-resume" },
  )
  const saved = h.storage.getSession(slug)!
  assert.equal(saved.permission_mode, "bypassPermissions")
  assert.equal(saved.model, "gpt-5.6-sol")
  assert.equal(saved.effort, "high")
  assert.equal(saved.runtime_control ?? null, null, "no durable runtime control was armed")
  h.storage.close()
})

test("setThreadPermission RPC: rowless/foreign-style threads are read-only", async () => {
  const h = harness()
  await assert.rejects(
    h.router.setThreadPermission.handler({ input: { slug: "external", permissionMode: "bypassPermissions" } }),
    /not editable/,
  )
  h.storage.close()
})

test("setThreadSnooze RPC validates canonical future UTC and persists any owned open queue card", async () => {
  const h = harness()
  const slug = "rpc-snooze"
  h.storage.upsertSession(row(slug))
  h.addExitedThread(slug)
  const thread = h.snapshot.threads.at(-1)!
  thread.needsYou = true // ordinary clean rest is queue-worthy but still snoozable
  thread.crashed = false
  const proc = h.router.setThreadSnooze
  for (const until of ["tomorrow", "2026-07-14T08:45:00Z", "2026-07-14 08:45:00.000Z", "2026-07-14T08:45:00.000+00:00", "2099-02-31T08:45:00.000Z"]) {
    assert.equal(proc.input.safeParse({ slug, sessionId: `sid-${slug}`, until }).success, false, until)
  }
  assert.equal(proc.input.safeParse({ slug, sessionId: `sid-${slug}`, until: "2099-07-14T08:45:00.000Z", extra: true }).success, false)
  await assert.rejects(
    proc.handler({ input: { slug, sessionId: `sid-${slug}`, until: "2000-01-01T00:00:00.000Z" } }),
    /future/,
  )

  const exact = "2099-07-14T08:45:00.000Z"
  await proc.handler({ input: { slug, sessionId: `sid-${slug}`, until: exact } })
  assert.equal(h.storage.getSession(slug)?.snoozed_until, exact)
  assert.equal(h.refreshes(), 1)

  thread.pendingQuestion = true
  const replacement = "2099-07-15T08:45:00.000Z"
  await proc.handler({ input: { slug, sessionId: `sid-${slug}`, until: replacement } })
  assert.equal(h.storage.getSession(slug)?.snoozed_until, replacement, "an unresolved question remains explicitly snoozable")

  await proc.handler({ input: { slug, sessionId: `sid-${slug}`, until: null } })
  assert.equal(h.storage.getSession(slug)?.snoozed_until, null, "wake-now remains available with the same validation contract")
  h.storage.close()
})

// A WORKING THREAD CANNOT BE SNOOZED (2026-10-14): a stray `s` then Enter hid @precompile-design while
// its sub-agents ran. Motion is a running turn or the thread's own live sub-agents/shells at rest; a
// `watching` rest is a wait on the world, not motion, and stays snoozable. Wake now always works.
test("setThreadSnooze RPC refuses a working thread, and lets one waiting on the world be snoozed", async () => {
  const h = harness()
  const slug = "rpc-snooze-working"
  h.storage.upsertSession(row(slug))
  h.addExitedThread(slug)
  const thread = h.snapshot.threads.at(-1)!
  const until = "2099-07-14T08:45:00.000Z"
  const snooze = (to: string | null) => h.router.setThreadSnooze.handler({ input: { slug, sessionId: `sid-${slug}`, until: to } })
  thread.runtime = "running"
  await assert.rejects(snooze(until), /working/)
  thread.runtime = "turn-idle"
  thread.subAgents = [{ id: "a", label: "audit", startedAt: "2026-10-14T00:00:00.000Z", state: "running" }]
  await assert.rejects(snooze(until), /working/, "its own sub-agent out is still work")
  assert.equal(h.storage.getSession(slug)?.snoozed_until ?? null, null)
  thread.waitStatus = "watching"
  await snooze(until)
  assert.equal(h.storage.getSession(slug)?.snoozed_until, until, "a watching rest is a wait, not motion")
  assert.ok(h.storage.getSession(slug)?.snooze_set_at, "the set instant is stamped for the next-rest wake")
  thread.waitStatus = undefined
  await snooze(null)
  assert.equal(h.storage.getSession(slug)?.snoozed_until, null, "wake now is never refused")
  assert.equal(h.storage.getSession(slug)?.snooze_set_at ?? null, null)
  h.storage.close()
})

test("recategorizing: Done → Snoozed reopens and snoozes atomically, and Done/Snoozed/Waiting → Ready clears holds", async () => {
  const h = harness()
  const slug = "rpc-recat"
  h.storage.upsertSession(row(slug))
  h.storage.setRestedAt(slug, "2026-11-25T12:00:00.000Z")
  h.storage.setState(slug, "archived")
  h.addExitedThread(slug)
  const thread = h.snapshot.threads.at(-1)!
  thread.state = "archived"
  thread.archived = true
  const until = "2099-07-14T08:45:00.000Z"

  // Done → Snoozed: reopens and sets snooze in one call.
  await h.router.setThreadSnooze.handler({ input: { slug, sessionId: `sid-${slug}`, until } })
  assert.equal(h.storage.getSession(slug)?.state, "open")
  assert.equal(h.storage.getSession(slug)?.archived, 0)
  assert.equal(h.storage.getSession(slug)?.snoozed_until, until)
  assert.ok(h.storage.getSession(slug)?.snooze_set_at)

  // Still refuses Done → Snoozed if the archived thread is actively draining a turn.
  h.storage.setState(slug, "archived")
  thread.state = "archived"
  thread.runtime = "running"
  await assert.rejects(
    h.router.setThreadSnooze.handler({ input: { slug, sessionId: `sid-${slug}`, until } }),
    /working/,
  )
  assert.equal(h.storage.getSession(slug)?.state, "archived")

  // Snoozed → Ready via setThreadState(open) clears snooze and stamps unparked_rested_at.
  thread.runtime = "turn-idle"
  thread.state = "open"
  h.storage.setState(slug, "open")
  h.storage.setSnoozedUntil(slug, until, "check CI", "2026-11-25T12:01:00.000Z")
  h.storage.setBgSnoozeRestedAt(slug, "2026-11-25T12:00:00.000Z")
  await h.router.setThreadState.handler({ input: { slug, state: "open" } })
  const opened = h.storage.getSession(slug)!
  assert.equal(opened.state, "open")
  assert.equal(opened.snoozed_until, null)
  assert.equal(opened.snooze_prompt, null)
  assert.equal(opened.bg_snooze_rested_at, null)
  assert.equal(opened.unparked_rested_at, "2026-11-25T12:00:00.000Z")

  // Archiving clears unparked_rested_at again.
  await h.router.setThreadState.handler({ input: { slug, state: "archived" } })
  assert.equal(h.storage.getSession(slug)?.unparked_rested_at, null)
  h.storage.close()
})

// The writer-yield guard exists to avoid racing an operator driving the thread from their own
// terminal. A rollout FROZEN by a dead app-server looks identical from the rollout alone, and yielding
// to it left the operator unable to answer their own stalled thread at all — the second half of the
// 2026-07-22 stall (the first was the board showing it as forever-running).
test("followUp yields to a live external writer but still answers a thread whose turn died", async () => {
  const h = harness()
  const ownedSince = "2026-07-09T10:00:00.000Z"
  const install = (liveness: { bridgeTurn: boolean; ownedSince: string } | undefined, sent: string[]) => {
    ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
      binding: () => ({ state: "active", currentTurnId: null }),
      turnLiveness: () => liveness,
      resumeOwnedSession: async () => {},
      followUp: async ({ text }: { text: string }) => void sent.push(text),
    }
  }
  // Both threads read in-flight off their rollout; only the timestamps differ.
  const external = "external-writer"
  const stalled = "stalled-writer"
  for (const slug of [external, stalled]) {
    h.storage.upsertSession(row(slug))
    h.storage.setBackend(slug, "codex")
    h.storage.setCodexRuntime(slug, "app-server")
  }
  h.ctx.tailer = {
    ...noopTailer,
    get: (slug: string) => ({
      turn: "in-flight" as const,
      permPrompt: false,
      subAgents: [],
      bgShells: [],
      watches: [],
      pendingQuestion: false,
      // The external writer is still appending; the stalled one froze before ntwine took the thread.
      lastActivityAt: slug === external ? new Date().toISOString() : "2026-07-09T09:59:00.000Z",
    }),
  }

  const yielded: string[] = []
  install({ bridgeTurn: false, ownedSince: new Date().toISOString() }, yielded)
  await assert.rejects(
    h.router.followUp.handler({ input: { slug: external, sessionId: `sid-${external}`, message: "hello" } }),
    /driven outside ntwine/,
  )
  assert.deepEqual(yielded, [], "ntwine must not race a second writer onto a live external turn")

  const delivered: string[] = []
  install({ bridgeTurn: false, ownedSince }, delivered)
  await h.router.followUp.handler({ input: { slug: stalled, sessionId: `sid-${stalled}`, message: "still there?" } })
  assert.deepEqual(delivered, ["still there?"], "a stalled thread stays answerable")
  h.storage.close()
})

// Reprompting IS re-engagement, so it disables the park: without this the answer to the turn you just
// sent re-parks the moment it rests and drops back out of your queue unseen. Driven through the codex
// app-server branch because it is the one followUp path that reaches a stubbable bridge instead of a
// real worker; the un-park runs above the runtime split, so the invariant is branch-independent.
test("followUp wakes a snoozed thread and disarms the bump it owed", async () => {
  const h = harness()
  const slug = "snoozed-followup"
  const until = "2099-07-14T08:45:00.000Z"
  const bump = "Check whether CI went green and land it if so."
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  h.storage.setSnoozedUntil(slug, until, bump)

  const sent: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async ({ text }: { text: string }) => void sent.push(text),
  }

  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "also use a squash merge" } })

  assert.deepEqual(sent, ["also use a squash merge"], "the message still reaches the worker")
  assert.equal(h.storage.getSession(slug)?.snoozed_until, null, "the park is disabled by the follow-up")
  assert.equal(h.storage.getSession(slug)?.snooze_prompt, null, "and so is the bump it owed at that deadline")
  h.storage.close()
})
// A TYPED MESSAGE PASSES OVER THE OPEN QUESTIONS (2026-10-14), so it reaches the worker as the human's
// words alone: there is nothing left to name or withdraw, and no note naming the questions rides it.
test("a typed follow-up to a thread with a question open reaches the worker bare", async () => {
  const h = harness()
  const slug = "asking-followup"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  const sent: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async ({ text }: { text: string }) => void sent.push(text),
  }
  h.storage.askThreadQuestion({ id: "qst_open0000001", slug, askedAtMs: Date.now(), spec: JSON.stringify({ question: "SQLite or a JSON file?", kind: "question" }) })
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "should we use this thread or the other one?" } })
  assert.deepEqual(sent, ["should we use this thread or the other one?"])
  h.storage.close()
})

test("followUp appends the configured verbosity rider for the worker and stripFollowUpRiders removes it", async () => {
  const h = harness()
  const slug = "verbosity-followup"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  ;(h.ctx as { getSettings: () => Settings }).getSettings = () => ({ permissionMode: "auto", verbosity: "minimal" }) as unknown as Settings
  const sent: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async ({ text }: { text: string }) => void sent.push(text),
  }
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "is everything up to date?" } })
  assert.equal(sent.length, 1)
  assert.equal(sent[0], `is everything up to date?\n\n${verbosityNote("minimal")}`)
  assert.equal(stripFollowUpRiders(sent[0]!), "is everything up to date?")
  h.storage.close()
})

// (A test for a deleted awaiting-hint kind was removed here on 2026-08-15. See the AwaitingHint doc
// block in @ntwine/shared for why `human:`, `timer: <instant>` and `pr-watch:` no longer exist.)

test("setThreadPermission RPC safety: running and stale background entries are unresolved", () => {
  assert.equal(hasUnresolvedBackgroundOps({ subAgents: [{ state: "stale" }], bgShells: [{ state: "stale" }] }), true)
  assert.equal(hasUnresolvedBackgroundOps({ subAgents: [{ state: "running" }], bgShells: [] }), true)
  assert.equal(hasUnresolvedBackgroundOps({ subAgents: [], bgShells: [{ state: "running" }] }), true)
  assert.equal(hasUnresolvedBackgroundOps({ subAgents: [], bgShells: [] }), false)
})

test("follow-up safety: a durable permission handoff blocks every composer surface", () => {
  assert.equal(hasPendingPermissionChange({ permission_pending: "bypassPermissions" }), true)
  assert.equal(hasPendingPermissionChange({ permission_pending: null }), false)
  assert.equal(hasPendingPermissionChange({ permission_pending: "future-mode" }), true, "unknown durable state fails closed")
})

// The verdict alone left the dialog saying "this thread is still running", which answers nothing the
// human can act on — they clicked Done because they believed it was finished. The hold carries the
// server's actual evidence so the confirmation can name the executing turn and every child it is
// about to kill, by count and by label.
test("completionConfirmationHold names WHY it declined: the executing turn plus every live child", () => {
  const base = { turn: "idle" as const, permPrompt: false, pendingQuestion: false, subAgents: [], bgShells: [] }
  assert.equal(completionConfirmationHold({ ...base }), undefined, "a resting session with no children holds nothing")
  assert.equal(
    completionConfirmationHold({ ...base, turn: "in-flight", permPrompt: true }),
    undefined,
    "a verified permission pause is a human wait, not executing work",
  )

  const at = "2026-07-15T00:00:00.000Z"
  const hold = completionConfirmationHold({
    ...base,
    turn: "in-flight",
    subAgents: [
      { id: "a1", label: "Audit the resolver", startedAt: at, state: "running" as const },
      // A STALE child: its completion signal was lost AND its transcript has been silent past the
      // 15-min ceiling. That reads as finished/dead, not working — and hasLiveBackgroundWork already
      // keeps such a parent IN the queue as at-rest, so the Done dialog must not contradict it.
      { id: "a2", label: "Silent past the staleness ceiling", startedAt: at, state: "stale" as const },
    ],
    bgShells: [
      { label: "Watch CI", startedAt: at, state: "running" as const },
    ],
  })
  // Mid-turn AND owning RUNNING children is one honest reading, not two competing ones — both travel.
  // The stale sub-agent is NOT named: it is not something Done meaningfully still has to kill.
  assert.deepEqual(hold, {
    turnInFlight: true,
    unobservable: false,
    subAgents: [{ label: "Audit the resolver", state: "running" }],
    subAgentCount: 1,
    bgShells: [{ label: "Watch CI", state: "running" }],
    bgShellCount: 1,
  }, "only ACTIVELY-running ops are named; a stale child no longer holds Done, matching the queue rule")
})

// A worker that signed off done has disowned its shells (the contract: fence done over a watcher you have
// moved on from). Asking about them left the thread unarchived behind an unconfirmed dialog, and it came
// back to the queue when the shell ended. Its sub-agents and an executing turn still ask.
test("completionConfirmationHold lets a done sign-off take its own shells down without asking", () => {
  const at = "2026-09-30T00:00:00.000Z"
  const done = { kind: "done" as const, body: "Shipped.", hints: [], registered: true as const }
  const base = { turn: "idle" as const, permPrompt: false, pendingQuestion: false, subAgents: [], bgShells: [{ label: "Hung test run", startedAt: at, state: "running" as const }] }
  assert.equal(completionConfirmationHold({ ...base, lastFence: done }), undefined, "a done rest's shell does not hold Done")
  assert.equal(completionConfirmationHold({ ...base })?.bgShellCount, 1, "without the done, the shell still asks")
  assert.equal(
    completionConfirmationHold({ ...base, lastFence: done, subAgents: [{ id: "a1", label: "Child", startedAt: at, state: "running" as const }] })?.subAgentCount,
    1,
    "a running sub-agent still asks after a done",
  )
  assert.equal(completionConfirmationHold({ ...base, lastFence: done, turn: "in-flight" })?.turnInFlight, true, "an executing turn still asks")
})

test("completionConfirmationHold caps worker-authored labels but reports the untruncated count", () => {
  const at = "2026-07-15T00:00:00.000Z"
  const hold = completionConfirmationHold({
    turn: "idle",
    permPrompt: false,
    pendingQuestion: false,
    subAgents: Array.from({ length: 11 }, (_, i) => ({ id: `a${i}`, label: `child ${i}`, startedAt: at, state: "running" as const })),
    bgShells: [{ label: "x".repeat(500), startedAt: at, state: "running" as const }],
  })
  assert.equal(hold?.turnInFlight, false, "an idle parent with live children is held by the children alone")
  assert.equal(hold?.subAgents.length, 8, "the named list is capped")
  assert.equal(hold?.subAgentCount, 11, "the count is NOT capped — the dialog says '+3 more', never a silent truncation")
  assert.equal(hold?.bgShells[0].label.length, 100, "a runaway label cannot blow out the dialog")
})

test("completion only trusts known resting telemetry; a live unobservable runtime remains protected", () => {
  assert.equal(completionNeedsConfirmation(undefined), true)
  assert.equal(completionNeedsConfirmation({
    turn: "in-flight",
    permPrompt: true,
    pendingQuestion: false,
    subAgents: [],
    bgShells: [],
  }), false, "a verified native permission pause is not executing work")
})

test("completeRegisteredThread archives an inactive session without a confirmation or termination", async () => {
  const h = harness()
  const slug = "inactive-complete"
  const saved = row(slug)
  let kills = 0
  try {
    h.storage.upsertSession(saved)
    assert.deepEqual(await completeRegisteredThread(h.storage, saved, false, {
      killSession: () => { kills++ },
      isLive: () => false,
    }), { needsConfirmation: false })
    assert.equal(kills, 0)
    assert.equal(h.storage.getSession(slug)?.state, "archived")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// THE TERMINALS A THREAD STARTED outlive its Done (plans/terminal-threads.md): alone they raise no dialog,
// and Done detaches them. On a dialog the agent's own state raised, each is listed with a stop checkbox,
// unticked — and only the ticked ones go down, before Done is recorded.
test("completeRegisteredThread detaches live terminals; a raised dialog lists them and stops only the ticked ones", async () => {
  const h = harness()
  const dead = {
    killSession: () => { throw new Error("a dead runtime must never be terminated") },
    isLive: () => false,
  }
  const tele = { turn: "idle" as const, permPrompt: false, pendingQuestion: false, subAgents: [], bgShells: [] }
  const log: string[] = []
  const terminals = (slug: string, live: { id: string; command: string; shell?: boolean }[]) => ({
    live,
    stop: async () => { log.push(`stop while ${h.storage.getSession(slug)?.state}`) },
  })
  try {
    const resting = row("resting-with-terminals")
    h.storage.upsertSession(resting)
    const devServer = terminals(resting.slug, [{ id: "term-a", command: "npm run dev" }])
    assert.deepEqual(await completeRegisteredThread(h.storage, resting, false, dead, tele, undefined, undefined, undefined, devServer), { needsConfirmation: false })
    assert.deepEqual(log, ["stop while open"], "only the ticked ones are stopped, and none were ticked")
    assert.equal(h.storage.getSession(resting.slug)?.state, "archived", "a resting worker's Done detaches its terminals")
    log.length = 0

    const saved = row("with-terminals")
    h.storage.upsertSession(saved)
    const running = terminals(saved.slug, [{ id: "term-a", command: "npm run dev" }, { id: "term-b", command: "zsh", shell: true }])
    const asked = await completeRegisteredThread(h.storage, saved, false, dead, { ...tele, turn: "in-flight" }, undefined, undefined, undefined, running)
    assert.equal(asked.needsConfirmation, true, "a cut-off worker is asked about, and its terminals ride along")
    assert.deepEqual(asked.hold?.terminals?.map((t) => [t.id, t.label]), [["term-a", "npm run dev"], ["term-b", "zsh (shell)"]])
    assert.deepEqual(log, [], "nothing is stopped on the ask")
    assert.equal(h.storage.getSession(saved.slug)?.state, "open")

    assert.deepEqual(await completeRegisteredThread(h.storage, saved, true, dead, tele, undefined, undefined, undefined, running), { needsConfirmation: false })
    assert.deepEqual(log, ["stop while open"], "the ticked ones go down before Done is recorded")
    assert.equal(h.storage.getSession(saved.slug)?.state, "archived")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// A worker that is DEAD but whose recorded turn never ended was cut off — a reboot, a signal, a crash
// mid-tool-call. Its thread reads like the executing one, yet `live` is false, so the live hold was never
// consulted and one click filed it under Done with its last tool call still open (2026-09-03: a reboot
// cut eight nub workers off mid-turn and one of them was archived as ✓ Done — "a lot of cancelled sessions
// got incorrectly marked as Done"). It is asked about now, and only the confirmation archives it.
test("completeRegisteredThread asks before filing a cut-off worker as Done; the confirmation archives it", async () => {
  const h = harness()
  const slug = "cut-off-complete"
  const saved = row(slug)
  const dead = {
    killSession: () => { throw new Error("a dead runtime must never be terminated") },
    isLive: () => false,
  }
  const tele = { permPrompt: false, pendingQuestion: false, subAgents: [], bgShells: [] }
  try {
    h.storage.upsertSession(saved)
    // The transcript's own reading: a tool call with no result stays in-flight, so the worker did not finish.
    const asked = await completeRegisteredThread(h.storage, saved, false, dead, { ...tele, turn: "in-flight" })
    assert.equal(asked.needsConfirmation, true, "a cut-off worker is asked about, exactly like an executing one")
    assert.equal(asked.hold?.cutOff, true, "…and the dialog is told WHY: the worker is gone, not busy")
    assert.equal(asked.hold?.turnInFlight, true)
    assert.deepEqual([asked.hold?.subAgentCount, asked.hold?.bgShellCount], [0, 0], "a dead daemon's children are never claimed to be running")
    assert.equal(h.storage.getSession(slug)?.state, "open", "nothing was archived on the refusal")

    // The human's confirmation is the same word it is for the live case, and there is nothing to kill.
    assert.deepEqual(await completeRegisteredThread(h.storage, saved, true, dead, { ...tele, turn: "in-flight" }), { needsConfirmation: false })
    assert.equal(h.storage.getSession(slug)?.state, "archived")

    // A dead worker at REST is finished business and archives in one click, as it always has.
    const rested = row("rested-dead")
    h.storage.upsertSession(rested)
    assert.deepEqual(await completeRegisteredThread(h.storage, rested, false, dead, { ...tele, turn: "idle" }), { needsConfirmation: false })
    assert.equal(h.storage.getSession("rested-dead")?.state, "archived")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// A SENT MESSAGE THE AGENT HAS NOT READ holds Done back. The tailer reads a rested thread as idle until the
// CLI writes the message's record and a tick folds it — ~2s on a cold resume — and a Done tapped inside
// that window (the phone bar's Done takes the Send button's place as the box empties) ended the session
// before its first token — the kill seen twice on @precompile-design, whose message then sat unanswered.
test("Mark as done asks before ending a session that has not read the message just sent to it", async () => {
  const tele = { turn: "idle", permPrompt: false, pendingQuestion: false, subAgents: [], bgShells: [] }
  const h = harness({ ...noopTailer, get: () => tele as never })
  const slug = "just-sent"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  const released: string[] = []
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async () => {},
    isDaemonAlive: () => true,
    releaseSession: (_slug: string, sessionId: string, reason: string) => void released.push(`${sessionId}/${reason}`),
  }
  const complete = (terminateLive = false) => h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive } })
  try {
    await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "Another full day of cleanup", deliveryId: "d-sunday" } })
    const asked = await complete()
    assert.equal(asked.needsConfirmation, true, "the turn the message opens is not on disk yet, but it is running")
    assert.deepEqual([asked.hold?.unreadMessage, asked.hold?.turnInFlight], [true, true])
    assert.deepEqual(released, [], "nothing is stopped on the ask")
    assert.equal(h.storage.getSession(slug)?.state, "open")

    // The record landed and was answered: the tailer retires the entry in the fold that reads the turn.
    h.storage.setDeliveryLedger(slug, null)
    assert.deepEqual(await complete(), { needsConfirmation: false }, "a session that has read everything files in one click, as before")
    assert.deepEqual(released, [`sid-${slug}/session-deleted`])
    assert.equal(h.storage.getSession(slug)?.state, "archived")
  } finally {
    h.storage.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// A destructive verb acts on the row the caller read. If a resume or a replacement landed since, it must
// refuse before stopping anything: the worker it would stop now belongs to someone else.
test("dismissing a stale replaced row stops nothing and preserves the new worker", async () => {
  const storage = createStorage(join(mkdtempSync(join(tmpdir(), "ntwine-router-stale-")), "ui.db"), "p")
  const slug = "router-stale-row"
  const stale = row(slug)
  storage.upsertSession(stale)
  storage.upsertSession({ ...stale, session_id: "replacement", runtime_generation: 0 })
  const killed: string[] = []
  const runtime = { killSession: (target: string) => void killed.push(target), isLive: () => false }
  await assert.rejects(() => stopAndForgetRegisteredRuntime(storage, stale, runtime), /changed while it was being dismissed/)
  await assert.rejects(() => completeRegisteredThread(storage, stale, true, runtime), /resumed or was replaced/)
  assert.deepEqual(killed, [])
  assert.equal(storage.getSession(slug)?.session_id, "replacement")
  assert.equal(storage.getSession(slug)?.state, "open")
  storage.close()
})

test("a rowless slug has no runtime identity to stop", async () => {
  const killed: string[] = []
  const runtime = { killSession: (target: string) => void killed.push(target), isLive: () => false }
  await assert.rejects(() => stopRuntimeBySlug({ getSession: () => undefined }, "rowless", runtime), /nothing was stopped/)
  assert.deepEqual(killed, [])
})

// ── Stopping an app-server Codex thread (2026-07-23) ───────────────────────────────────────────────
// An app-server Codex thread has NO worker process of its own: its worker is a turn inside the shared
// codex app-server, which now lives in a DETACHED daemon that outlives the ntwine runtime. Routed through
// the registered-runtime terminator every stop verb reached stopRegisteredRuntime, issued kill-session
// for a session that never existed, and reported "stopped" — while the turn kept running, burning
// tokens and touching the repo with no ntwine-side owner. Before the daemon worked this was masked,
// because the app-server died with the runtime.
function codexSessionRow(
  storage: ReturnType<typeof createStorage>,
  slug: string,
  runtime: "app-server" | "pre-app-server",
): SessionRow {
  storage.upsertSession({ ...row(slug), exited: 0 })
  storage.setBackend(slug, "codex")
  if (runtime === "app-server") storage.setCodexRuntime(slug, "app-server")
  return storage.getSession(slug)!
}

function bridgeStub(options: { turnLive: boolean; interrupt?: () => Promise<{ interrupted: boolean }> }) {
  const interrupts: string[] = []
  return {
    interrupts,
    bridge: {
      turnLiveness: () => ({ bridgeTurn: options.turnLive, ownedSince: "2026-07-23T00:00:00.000Z" }),
      interruptTurn: async (slug: string, sessionId: string) => {
        interrupts.push(`${slug}/${sessionId}`)
        return options.interrupt ? options.interrupt() : { interrupted: true }
      },
    },
  }
}

test("killAgent interrupts a live app-server Codex turn instead of killing a worker process it never had", async () => {
  const h = harness()
  const slug = "codex-kill"
  codexSessionRow(h.storage, slug, "app-server")
  const stub = bridgeStub({ turnLive: true })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  await h.router.killAgent.handler({ input: { slug } })

  assert.deepEqual(stub.interrupts, [`${slug}/sid-${slug}`], "the turn is stopped where it actually lives")
  assert.equal(h.storage.getSession(slug)?.exited, 1, "and only then is the row recorded as stopped")
  h.storage.close()
})

test("a Codex interrupt that could not be delivered never records the worker as stopped", async () => {
  const h = harness()
  const slug = "codex-kill-fails"
  codexSessionRow(h.storage, slug, "app-server")
  const stub = bridgeStub({
    turnLive: true,
    interrupt: async () => { throw new Error("Codex app-server session detached; cannot interrupt") },
  })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  await assert.rejects(h.router.killAgent.handler({ input: { slug } }), /cannot interrupt/)
  assert.equal(h.storage.getSession(slug)?.exited, 0, "the row must not claim a stop that did not happen")
  assert.equal(h.storage.getSession(slug)?.state, "open")
  h.storage.close()
})

test("stopping a Codex thread with no active turn is a no-op, not an error", async () => {
  const h = harness()
  const slug = "codex-kill-idle"
  codexSessionRow(h.storage, slug, "app-server")
  const stub = bridgeStub({
    turnLive: false,
    // Reaching the bridge at all here would spawn/attach an app-server just to be told there is
    // nothing to stop; turnLiveness is a pure read and already answers that.
    interrupt: async () => { throw new Error("interruptTurn must not be reached for a resting thread") },
  })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  await h.router.killAgent.handler({ input: { slug } })
  assert.deepEqual(stub.interrupts, [])
  assert.equal(h.storage.getSession(slug)?.exited, 1, "a resting thread still settles as stopped")
  h.storage.close()
})

test("a LEGACY pre-app-server Codex row keeps the registered-runtime terminator and never reaches the bridge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ntwine-legacy-codex-stop-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  const slug = "legacy-codex"
  // Dispatched pre-cutover: backend=codex but codex_runtime is NULL, so it really does own a pane and
  // is migrated only when a follow-up first touches it. followUp/setThreadPermission branch on the
  // BACKEND because the controller they avoid is Claude-only; termination is the opposite case.
  const saved = codexSessionRow(storage, slug, "pre-app-server")
  assert.equal(isAppServerCodexRow(saved), false)
  const killed: string[] = []
  const outcome = await stopThreadRuntime(
    saved,
    {
      killSession: (target: string) => killed.push(target),
      isLive: () => false,
    },
    {
      turnLiveness: () => { throw new Error("a legacy pre-app-server row must not consult the bridge") },
      interruptTurn: async () => { throw new Error("a legacy pre-app-server row must not be interrupted") },
    },
  )
  assert.equal(outcome, "stopped")
  assert.deepEqual(killed, [slug])
  storage.close()
  rmSync(dir, { recursive: true, force: true })
})

test("Mark as done asks before ending a running Codex turn, then actually interrupts it", async () => {
  const h = harness()
  const slug = "codex-done"
  codexSessionRow(h.storage, slug, "app-server")
  const stub = bridgeStub({ turnLive: true })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  // Before this change the registered-runtime terminator answered "not live" for every app-server codex row, so the
  // hold was never computed: a running codex thread archived silently, unasked and uninterrupted.
  const asked = await h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive: false } })
  assert.equal(asked.needsConfirmation, true)
  assert.deepEqual(stub.interrupts, [])
  assert.equal(h.storage.getSession(slug)?.state, "open")

  const done = await h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive: true } })
  assert.equal(done.needsConfirmation, false)
  assert.deepEqual(stub.interrupts, [`${slug}/sid-${slug}`])
  assert.equal(h.storage.getSession(slug)?.state, "archived")
  assert.equal(h.storage.getSession(slug)?.exited, 1)
  h.storage.close()
})

test("Mark as done on a Codex thread whose interrupt fails leaves it open, not archived", async () => {
  const h = harness()
  const slug = "codex-done-fails"
  codexSessionRow(h.storage, slug, "app-server")
  const stub = bridgeStub({
    turnLive: true,
    interrupt: async () => { throw new Error("Codex accepted the interrupt but the turn has not ended; nothing was stopped") },
  })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  await assert.rejects(
    h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive: true } }),
    /nothing was stopped/,
  )
  assert.equal(h.storage.getSession(slug)?.state, "open", "an archived row whose turn still runs has no card left to act on")
  h.storage.close()
})

test("dismissing a Codex thread stops its turn through the bridge", async () => {
  const h = harness()
  const slug = "codex-dismiss"
  codexSessionRow(h.storage, slug, "app-server")
  mkdirSync(join(h.dir, ".ntwine"), { recursive: true })
  writeFileSync(join(h.dir, ".ntwine", `${slug}.md`), `---\nstatus: active\n---\n\n# ${slug}\n`)
  const stub = bridgeStub({ turnLive: true })
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = stub.bridge

  await h.router.setThreadStatus.handler({ input: { slug, status: "dismissed" } })
  assert.deepEqual(stub.interrupts, [`${slug}/sid-${slug}`])
  assert.equal(h.storage.getSession(slug)?.exited, 1)
  h.storage.close()
})

// ── Restart worker (the operator-driven freshProcess) ────────────────────────────────────────────
// A worker reads its plugin (hooks) and system prompt ONCE, at process start, so the only way to move a
// running one onto a newer ntwine build is to replace the process. `freshProcess` is how the operator
// asks; these pin the two refusals, because a restart that quietly degrades to an ordinary follow-up is
// worse than an error — the operator would believe their worker came back on the new build when it is
// still the old process.
function restartHarness(subAgents: { state: string }[] = []) {
  const tailer = { ...noopTailer, get: () => ({ turn: "idle", subAgents }) as never }
  const h = harness(tailer)
  const slug = "restart-me"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  const calls: { text: string; freshProcess?: boolean; permissionMode?: string }[] = []
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async (input: { text: string; freshProcess?: boolean; permissionMode?: string }) => void calls.push(input),
  }
  return { h, slug, calls }
}

// A resting thread's session is hibernated after an hour idle, so its harness has no skill list to give.
// The `/` menu then gets the last list that thread gave, else its project's latest on the same backend —
// persisted, so a restart still has one — marked stale; with no list ever seen it still fails.
test("threadSkills answers a thread with no running session from the last list seen", async () => {
  const h = harness()
  for (const slug of ["awake", "asleep"]) {
    h.storage.upsertSession(row(slug))
    h.storage.setBackend(slug, "claude")
    h.storage.setClaudeRuntime(slug, "broker")
  }
  const running = new Set(["awake"])
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    listSkills: async ({ threadSlug }: { threadSlug: string }) => {
      if (!running.has(threadSlug)) throw new Error("This thread's Claude session is not running")
      return [{ name: "ntwine-stack", description: "Boot a stack", source: "project" }]
    },
  }
  try {
    await assert.rejects(() => h.router.threadSkills.handler({ input: { slug: "asleep" } }), /not running/, "nothing seen yet: still a failure")
    const live = await h.router.threadSkills.handler({ input: { slug: "awake" } })
    assert.deepEqual(live, { skills: [{ name: "ntwine-stack", description: "Boot a stack", source: "project" }] })
    running.delete("awake")
    assert.deepEqual(await h.router.threadSkills.handler({ input: { slug: "awake" } }), { ...live, stale: true }, "its own last list")
    assert.deepEqual(await h.router.threadSkills.handler({ input: { slug: "asleep" } }), { ...live, stale: true }, "a sibling's")
    const restarted = createRouter(h.ctx)
    assert.deepEqual(await restarted.threadSkills.handler({ input: { slug: "asleep" } }), { ...live, stale: true }, "across a restart")
  } finally {
    h.storage.close()
  }
})

// A row promoted from the External band by a build that stamped NO permission mode used to hand the
// bridge `undefined`, which a cold attach turns into Claude's `default` — the prompt-on-everything mode
// the worker's perm-policy hook defers call by call, so every Edit parked on a card (observed
// 2026-09-03). The follow-up substitutes the dispatch floor for such a row. It shapes the FORK only: a
// daemon that outlived the upgrade is rebound as it is (the bridge ignores launch options for a held
// daemon), and only a process replacement moves it. The stub here stands in for a bridge with no held
// daemon, which is the case the substitute can reach.
test("a follow-up on a row with no recorded permission mode cold-resumes at the dispatch floor", async () => {
  const { h, slug, calls } = restartHarness()
  assert.equal(h.storage.getSession(slug)?.permission_mode, null, "the legacy row carries no mode")
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "carry on" } })
  // This harness's Settings ask for `auto`, so `auto` is the dispatch floor here — and NOT undefined.
  assert.equal(calls[0]?.permissionMode, "auto", "the dispatch floor, not undefined → default")
  h.storage.close()
})

// …and a mode the operator persisted on the thread always wins over that floor.
test("a follow-up on a row with a persisted permission mode carries that mode", async () => {
  const { h, slug, calls } = restartHarness()
  h.storage.setPermissionMode(slug, "bypassPermissions")
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "carry on" } })
  assert.equal(calls[0]?.permissionMode, "bypassPermissions")
  h.storage.close()
})

test("Restart worker retires the live process, carrying the continuation into the fresh one", async () => {
  const { h, slug, calls } = restartHarness()
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "come back on current tooling", freshProcess: true },
  })
  assert.equal(calls.length, 1, "the message still reaches the worker")
  assert.equal(calls[0].freshProcess, true, "and it lands in a process that has just started")
  h.storage.close()
})

// `exited` records a deliberate stop, and a follow-up ends it: the bridge reconnects or cold-resumes
// the worker, so a row that still read `exited = 1` afterwards was lying about a thread that then ran
// for hours (four of them on 2026-09-03, resumed by a typed "continue"). The board never showed it —
// a broker row's liveness is derived live — but the column is what every direct reader believes.
test("followUp clears a stale `exited` stamp once the bridge has accepted the send", async () => {
  const { h, slug, calls } = restartHarness()
  h.storage.setExited(slug, true)
  assert.equal(h.storage.getSession(slug)?.exited, 1, "precondition: the row records a deliberate stop")
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "continue" } })
  assert.equal(calls.length, 1, "the message reached the worker")
  assert.equal(h.storage.getSession(slug)?.exited, 0, "and the stop it records is over")
  h.storage.close()
})

// THE WRITE-AHEAD (delivery-ledger.ts). A ~4,000-character dictated steer was lost on 2026-09-30: the
// cold resume threw, the ledger entry was written only AFTER a successful bridge call, and the browser's
// draft — the only copy left — died with a Chrome restart. The server now holds the text before it
// touches the transport, and a throw leaves it as a failed entry the operator can retry, edit or dismiss.
test("a follow-up whose delivery throws keeps its full text on the server as a failed send", async () => {
  const { h, slug } = restartHarness()
  const dictated = "Please restructure the release notes so that each package gets its own section. ".repeat(50)
  let ledgerAtCall: string | null | undefined
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async () => {
      ledgerAtCall = h.storage.getSession(slug)?.delivery_ledger
      throw new Error("cold resume failed: the broker daemon exited during startup")
    },
  }
  const error = await h.router.followUp
    .handler({ input: { slug, sessionId: `sid-${slug}`, message: dictated, deliveryId: "d-dictated" } })
    .then(() => null, (e: unknown) => e)
  assert.ok(error instanceof Error, "the operator still hears that the send failed")
  assert.equal((error as { deliveryKept?: unknown }).deliveryKept, true, "…and that the server kept the words")
  assert.deepEqual(parseDeliveryLedger(ledgerAtCall).map((i) => [i.id, i.state]), [["d-dictated", "sending"]], "written BEFORE the transport was touched")
  const [kept] = parseDeliveryLedger(h.storage.getSession(slug)?.delivery_ledger)
  assert.equal(kept.state, "failed")
  assert.equal(kept.text, dictated)
  assert.equal(kept.error, "cold resume failed: the broker daemon exited during startup")
  // Never retried on its own: a replay of the same id is answered without touching the transport.
  let calls = 0
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { followUp: async () => void calls++ }
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: dictated, deliveryId: "d-dictated" } })
  assert.equal(calls, 0, "an ambiguous failure is never re-sent under its own id")
  // The operator's Retry — a new id that supersedes it — delivers and replaces the failed entry.
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: dictated, deliveryId: "d-retry", supersedes: "d-dictated" } })
  assert.equal(calls, 1)
  assert.deepEqual(parseDeliveryLedger(h.storage.getSession(slug)?.delivery_ledger).map((i) => [i.id, i.state]), [["d-retry", "delivered"]])
  h.storage.close()
})

test("a refusal BEFORE the write-ahead records nothing — the send never started", async () => {
  const { h, slug } = restartHarness()
  await assert.rejects(
    h.router.followUp.handler({ input: { slug, sessionId: "sid-someone-else", message: "stale tab", deliveryId: "d-stale" } }),
    (error: unknown) => (error as { deliveryKept?: unknown }).deliveryKept !== true,
  )
  assert.equal(h.storage.getSession(slug)?.delivery_ledger ?? null, null)
  h.storage.close()
})

test("dismissFailedFollowUp removes a failed send and nothing else", async () => {
  const { h, slug } = restartHarness()
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { followUp: async () => { throw new Error("boom") } }
  await assert.rejects(h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "x", deliveryId: "d-1" } }))
  assert.deepEqual(await h.router.dismissFailedFollowUp.handler({ input: { slug, deliveryId: "d-1" } }), { dismissed: true })
  assert.deepEqual(await h.router.dismissFailedFollowUp.handler({ input: { slug, deliveryId: "d-1" } }), { dismissed: false })
  assert.equal(h.storage.getSession(slug)?.delivery_ledger ?? null, null)
  h.storage.close()
})

// Codex shared the gap: its ledger entry, too, was written only after `bridge.followUp` returned. The
// write-ahead wraps every runtime branch, so a codex send that throws is kept exactly like a Claude one.
test("a codex follow-up whose delivery throws is kept as a failed send too", async () => {
  const h = harness()
  const slug = "codex-kept"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async () => { throw new Error("turn/start timed out") },
  }
  const error = await h.router.followUp
    .handler({ input: { slug, sessionId: `sid-${slug}`, message: "rebase and push", deliveryId: "d-codex" } })
    .then(() => null, (e: unknown) => e)
  assert.equal((error as { deliveryKept?: unknown }).deliveryKept, true)
  const [kept] = parseDeliveryLedger(h.storage.getSession(slug)?.delivery_ledger)
  assert.deepEqual([kept.state, kept.text, kept.error], ["failed", "rebase and push", "turn/start timed out"])
  h.storage.close()
})

test("followUp leaves `exited` alone when the bridge refuses the send", async () => {
  const { h, slug } = restartHarness()
  h.storage.setExited(slug, true)
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async () => { throw new Error("the session broker is unavailable") },
  }
  await assert.rejects(h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "continue" } }))
  assert.equal(h.storage.getSession(slug)?.exited, 1, "nothing resumed, so the stop still stands")
  h.storage.close()
})

// A restart RETIRES the sends the dead process was still holding. Reported 2026-08-01 by the
// maintainer, who restarted a worker whose follow-ups had stopped arriving and found them still on
// screen afterwards: "the old messages are still showing up as ghost bubbles". They are unreachable
// by hand too — the unqueue click asks the NEW daemon about a uuid it never heard of and answers
// "Too late — that message has already left the queue", the exact opposite of what happened — so
// without this they sit there for the rest of the hour. `cancelled` tombstones are left ALONE: they
// suppress a real JSONL bubble and retiring one would un-hide a message the operator retracted.
test("Restart worker clears the sends the retired process was still holding", async () => {
  const { h, slug, calls } = restartHarness()
  appendDelivery(h.storage, slug, { id: "d-stuck-1", text: "never arrived", state: "enqueued" })
  appendDelivery(h.storage, slug, { id: "d-stuck-2", text: "also never arrived", state: "pending" })
  appendDelivery(h.storage, slug, { id: "d-taken-back", text: "retracted on purpose", state: "cancelled" })

  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "restarted, carry on", deliveryId: "d-restart", freshProcess: true },
  })

  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.deepEqual(
    after.map((i) => i.id).sort(),
    ["d-restart", "d-taken-back"],
    "both stranded sends are gone; the restart's own entry and the tombstone remain",
  )
  assert.equal(calls.length, 1, "and the restart itself still went through")
  h.storage.close()
})

// An ORDINARY follow-up must not clear them: the process holding those sends is still alive, so they
// may yet be read. Only the restart is evidence of death.
test("an ordinary follow-up leaves earlier outstanding sends queued", async () => {
  const { h, slug } = restartHarness()
  appendDelivery(h.storage, slug, { id: "d-waiting", text: "still in flight", state: "enqueued" })

  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "one more thing", deliveryId: "d-next" },
  })

  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.ok(after.some((i) => i.id === "d-waiting" && i.state === "enqueued"), "the in-flight send is untouched")
  h.storage.close()
})

// Running sub-agents do NOT refuse the operator's restart. This asserted the OPPOSITE until
// 2026-08-01: the completion invariant (an agent runs to its terminal return) was read as covering an
// explicit human instruction, so the verb threw whenever a child was live — which fenced off the one
// recovery affordance in exactly the state that motivates reaching for it, a worker stuck behind
// background work that will not finish. The invariant governs ntwine's own initiative
// (needsFreshProcessForLimit still spares a live child when NTWINE chooses the restart); an operator
// asking outright is not that.
test("Restart worker proceeds even while sub-agents are still running", async () => {
  const { h, slug, calls } = restartHarness([{ state: "running" }])
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "restart please", freshProcess: true },
  })
  assert.equal(calls.length, 1, "the restart is delivered, not refused")
  assert.equal(calls[0].freshProcess, true, "and it retires the live process as asked")
  h.storage.close()
})

// An ordinary follow-up on that same thread does NOT restart anything: only the explicit verb does.
test("a plain follow-up still reaches a worker whose sub-agents are running", async () => {
  const { h, slug, calls } = restartHarness([{ state: "running" }])
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "extra context" } })
  assert.equal(calls.length, 1)
  assert.notEqual(calls[0].freshProcess, true, "and it does NOT restart the process behind their backs")
  h.storage.close()
})

// ── Interrupt and send ──────────────────────────────────────────────────────────────────────────
// The operator's "this can't wait" verb. Claude Code already dequeues at the first sampling boundary
// that exists, so the wait is the remaining time of whatever was in flight — measured over 14 days of
// this repo's transcripts, mid-turn operator prose waited p50 13.8s / p90 49s / p99 2.5m. Preempting
// is the only lever, and ORDER is the entire mechanism: the SDK's interrupt aborts the turn WITHOUT
// discarding queued inputs, so the message must already be queued when the interrupt lands. Reversed,
// the interrupt would abort into an empty queue and the message would merely open an ordinary turn —
// i.e. exactly the latency this verb exists to remove, with the in-flight work destroyed for nothing.
function interruptHarness() {
  const tailer = { ...noopTailer, get: () => ({ turn: "in-flight", subAgents: [] }) as never }
  const h = harness(tailer)
  const slug = "interrupt-me"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  const order: string[] = []
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async () => void order.push("followUp"),
    interruptTurn: () => { order.push("interruptTurn"); return true },
  }
  return { h, slug, order }
}

test("interrupt and send preempts the turn, and only AFTER the message is queued", async () => {
  const { h, slug, order } = interruptHarness()
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "stop, read this", deliveryId: "d-int", interrupt: true },
  })
  assert.deepEqual(order, ["followUp", "interruptTurn"], "queued first, preempted second")
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  // Mid-turn, and still `delivered` — the landed interrupt IS the receipt. This used to open
  // `enqueued` "like any other send", which rendered the one message the operator paid a turn abort
  // to be read NOW as a gray bubble pinned under the working indicator answering it, for the whole
  // window before the delivery record reached disk (maintainer 2026-08-24: "I hate that there is
  // always a delay after I force push a message").
  assert.ok(after.some((i) => i.id === "d-int" && i.state === "delivered"), "and the preempted send is not still waiting")
  h.storage.close()
})

// The interrupt preempts the TURN, not one message, and the queue behind it is FIFO — so the sends
// already waiting are read by that same next turn. Leaving them gray while the message that triggered
// the interrupt goes solid would say the opposite of what happens.
test("interrupt and send frees the sends already queued ahead of it too", async () => {
  const { h, slug } = interruptHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "first", deliveryId: "d-first" } })
  assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "enqueued", "waiting, as it should be")
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "and now this", deliveryId: "d-second", interrupt: true },
  })
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.deepEqual(after.map((i) => i.state), ["delivered", "delivered"])
  h.storage.close()
})

test("an ordinary follow-up never preempts the turn", async () => {
  const { h, slug, order } = interruptHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "whenever you get to it" } })
  assert.deepEqual(order, ["followUp"], "the running command is left alone unless the operator asked")
  h.storage.close()
})

// ── Pushing an ALREADY-queued message through (the ↑ on the queued bubble) ───────────────────────
// The same preemption, asked for after the fact instead of at send time. The message is already in the
// daemon's queue, so this route sends nothing at all — it is the interrupt half on its own, which works
// only because the SDK's interrupt leaves queued input intact for the next turn to open on.
test("push-it-now interrupts the turn and delivers no second copy of the message", async () => {
  const { h, slug, order } = interruptHarness()
  const result = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.deepEqual(result, { interrupted: true })
  assert.deepEqual(order, ["interruptTurn"], "no followUp — the words are already queued")
  h.storage.close()
})

// What the ↑ is FOR. The words were already queued, so the only observable outcome of the click is that
// they stop reading as "still waiting" — and that has to be server truth, or it dies on the next
// transcript push and does not survive a reload or reach a second tab.
test("push-it-now stops the queue it freed from rendering as queued", async () => {
  const { h, slug } = interruptHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "waiting", deliveryId: "d-wait" } })
  assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "enqueued")
  await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "delivered")
  h.storage.close()
})

// The JOIN, because a ledger state nobody renders differently would be a no-op: the SAME flip, put back
// through the projection that owns the transcript, un-grays the fold's own gray bubble for that send.
// This is the whole observable effect of the gesture — everything above it is bookkeeping.
test("push-it-now un-grays the bubble the operator was looking at", async () => {
  const { h, slug } = interruptHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "read this now", deliveryId: "d-join" } })
  const fold = (): TranscriptMessage[] => [{ sourceId: "fold-1", role: "user", text: "read this now", tools: [], parts: [], queued: true }]
  const before = projectDeliveryLedger(fold(), parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger))
  assert.equal(before[0].queued, true, "gray while it waits behind the turn")
  await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  const after = projectDeliveryLedger(fold(), parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger))
  assert.equal(after[0].queued, false, "solid the moment the turn in front of it is preempted")
  assert.equal(after.length, 1, "and no second copy of it")
  h.storage.close()
})

// A refusal must change nothing: the send is still sitting in a queue nobody preempted, and un-graying
// it there would claim a turn abort that never happened.
test("push-it-now leaves the queue alone when there was nothing to interrupt", async () => {
  const { h, slug } = interruptHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "waiting", deliveryId: "d-wait" } })
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { interruptTurn: () => false }
  await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "enqueued")
  h.storage.close()
})

// "No live daemon" is the ordinary resting case, not a failure: the queued send is still queued and is
// read at the ordinary time. Reporting it as an error would tell the operator their message was lost.
test("push-it-now reports a thread with no running turn instead of throwing", async () => {
  const { h, slug } = interruptHarness()
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { interruptTurn: () => false }
  const result = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.equal(result.interrupted, false)
  assert.match(result.reason ?? "", /no turn running/)
  h.storage.close()
})

// A pre-broker Claude row's follow-up was typed into Claude Code's own TUI composer and a codex steer
// went straight into the running turn — neither leaves ntwine a turn it can preempt.
test("push-it-now refuses a runtime ntwine holds no control channel into", async () => {
  const { h, slug } = interruptHarness()
  h.storage.setClaudeRuntime(slug, "legacy")
  const result = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.equal(result.interrupted, false)
  assert.match(result.reason ?? "", /can't be interrupted/)
  h.storage.close()
})

// The same staleness guard every session-scoped mutation carries: a tab left open across a re-dispatch
// must not interrupt whatever now owns the slug.
test("push-it-now fails closed for a stale session id", async () => {
  const { h, slug } = interruptHarness()
  await assert.rejects(
    () => h.router.deliverQueuedNow.handler({ input: { slug, sessionId: "sid-from-a-dead-session" } }),
    /replaced; refresh before acting/,
  )
  h.storage.close()
})

// ── Reopening an archived thread by messaging it (every runtime) ─────────────────────────────────
// There is no Reopen verb in ntwine: an archived thread's header states "Done" and the composer under it
// IS the reopen affordance ("Marked done — send a message to reopen it"). The un-archive that backs that
// promise lived inside resumeThread, which ONLY the spawned-CLI path reaches — so a broker-backed Claude row
// and an app-server Codex row resumed their WORKER and left their ROW archived. The thread then executed
// away while the board rendered it Done, and an archived thread has no lifecycle verbs, so there was no
// Mark-as-done button left to stop it with. Observed 2026-07-31 on a live broker thread: a `--resume`
// process running for minutes against a row still reading `exited=1, state='archived'`.
test("a follow-up reopens an archived BROKER-backed Claude thread, not just its worker", async () => {
  const { h, slug, calls } = restartHarness()
  h.storage.setState(slug, "archived")
  assert.equal(h.storage.getSession(slug)?.state, "archived")

  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "continue" } })

  assert.equal(calls.length, 1, "the message still reaches the worker")
  const reopened = h.storage.getSession(slug)
  assert.equal(reopened?.state, "open", "and the row it woke is Active again, not stranded in Done")
  assert.equal(reopened?.archived, 0, "including the legacy flag the board also honors")
  h.storage.close()
})

test("a follow-up reopens an archived app-server CODEX thread, not just its worker", async () => {
  const h = harness()
  const slug = "archived-codex"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  h.storage.setState(slug, "archived")

  const sent: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async ({ text }: { text: string }) => void sent.push(text),
  }

  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "continue" } })

  assert.deepEqual(sent, ["continue"], "the message still reaches the worker")
  const reopened = h.storage.getSession(slug)
  assert.equal(reopened?.state, "open")
  assert.equal(reopened?.archived, 0)
  h.storage.close()
})

// The reopen is session-guarded, so it cannot resurrect a row that was re-dispatched under a stale tab —
// and it is a NO-OP on an open thread, so an ordinary live steer writes nothing per keystroke.
test("a follow-up to an already-open thread writes no lifecycle change", async () => {
  const { h, slug, calls } = restartHarness()
  const before = h.storage.getSession(slug)

  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "more context" } })

  assert.equal(calls.length, 1)
  const after = h.storage.getSession(slug)
  assert.equal(after?.state, before?.state, "the lifecycle column is untouched")
  assert.equal(after?.archived, before?.archived)
  h.storage.close()
})

test("Restart worker is refused on a thread that is not a broker-backed Claude worker", async () => {
  const h = harness()
  const slug = "codex-restart"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  await assert.rejects(
    h.router.followUp.handler({
      input: { slug, sessionId: `sid-${slug}`, message: "restart please", freshProcess: true },
    }),
    /broker-backed Claude worker/,
  )
  h.storage.close()
})

// ---- The superseded worker procedures ------------------------------------------------------------
// A worker's `ntwine-mcp.mjs` is spawned once from the build its session was dispatched with and outlives
// every server restart, so `/_ntwine/rpc` is a versioned contract between two independently-updated processes.
// Merging the old `stop_hook` + `heartbeat` tools into `recurring_prompt` renamed the procedure and gave
// every in-flight worker a bare 404 from the one tool that keeps a long effort moving. These pin that
// each superseded name still lands on the merged row.

test("superseded worker procedures still route, and each writes only the trigger it owns", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("legacy-thread"))

    // The old ON-REST feature.
    await h.router.setOwnThreadStopHook.handler({
      input: { slug: "legacy-thread", prompt: "keep the migration moving", enabled: true },
    })
    let saved = h.storage.getSession("legacy-thread")!
    assert.equal(saved.recurring_prompt, "keep the migration moving")
    assert.equal(saved.recurring_on_rest, 1)
    assert.equal(saved.recurring_on_schedule, 0)

    // The old ON-SCHEDULE feature, arriving second. It must NOT disarm the rest trigger it never
    // mentions — under the old server those were two independent features, and a worker driving the old
    // tools cannot see the merged row to know it would be clobbering one with the other.
    await h.router.setOwnThreadHeartbeat.handler({
      input: { slug: "legacy-thread", prompt: "check the deploy", intervalSeconds: 600, enabled: true },
    })
    saved = h.storage.getSession("legacy-thread")!
    assert.equal(saved.recurring_on_rest, 1, "arming the heartbeat leaves the stop hook armed")
    assert.equal(saved.recurring_on_schedule, 1)
    assert.equal(saved.recurring_interval_ms, 600_000)
    // The single shared TEXT is the one thing the merge cannot preserve — last words supplied win.
    assert.equal(saved.recurring_prompt, "check the deploy")

    // Stopping ONE leaves the other running, still carrying the text it needs to fire.
    await h.router.setOwnThreadHeartbeat.handler({
      input: { slug: "legacy-thread", prompt: null, enabled: false },
    })
    saved = h.storage.getSession("legacy-thread")!
    assert.equal(saved.recurring_on_schedule, 0)
    assert.equal(saved.recurring_on_rest, 1, "stopping the heartbeat must not silently stop the stop hook")
    assert.equal(saved.recurring_prompt, "check the deploy")
    assert.equal(saved.recurring_interval_ms, 600_000, "the cadence is kept so the panel can switch it back on")

    // Stopping the LAST one clears the row outright, exactly as the current tool's `stop` does.
    await h.router.setOwnThreadStopHook.handler({
      input: { slug: "legacy-thread", prompt: null, enabled: false },
    })
    saved = h.storage.getSession("legacy-thread")!
    assert.equal(saved.recurring_prompt, null)
    assert.equal(saved.recurring_on_rest, 0)
    assert.equal(saved.recurring_on_schedule, 0)
  } finally {
    h.storage.close()
  }
})

test("the OLDEST heartbeat shape arms without an `enabled` field — a non-null prompt is the arming", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("oldest-thread"))

    // `setThreadHeartbeat` is the name the pre-merge builds POST, and it carried no `enabled` at all.
    await h.router.setThreadHeartbeat.handler({
      input: { slug: "oldest-thread", prompt: "poll the corpus", intervalSeconds: 900 },
    })
    let saved = h.storage.getSession("oldest-thread")!
    assert.equal(saved.recurring_prompt, "poll the corpus")
    assert.equal(saved.recurring_on_schedule, 1)
    assert.equal(saved.recurring_interval_ms, 900_000)

    // Its stop signalled with `prompt: null` alone.
    await h.router.setThreadHeartbeat.handler({ input: { slug: "oldest-thread", prompt: null } })
    saved = h.storage.getSession("oldest-thread")!
    assert.equal(saved.recurring_prompt, null)
    assert.equal(saved.recurring_on_schedule, 0)
  } finally {
    h.storage.close()
  }
})

test("a superseded worker procedure refuses an unregistered thread rather than writing nothing quietly", async () => {
  const h = harness()
  try {
    await assert.rejects(
      h.router.setOwnThreadStopHook.handler({ input: { slug: "never-dispatched", prompt: "go", enabled: true } }),
      /not registered/,
    )
  } finally {
    h.storage.close()
  }
})

test("an unknown RPC procedure answers 404 NAMING it, so the next version skew diagnoses itself", async () => {
  const h = harness()
  try {
    const app = new Hono()
    mountRouter(app, "/_ntwine/rpc", h.router)
    const res = await app.request("/_ntwine/rpc/setOwnThreadPreviousName", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "legacy-thread" }),
    })
    assert.equal(res.status, 404)
    const body = await res.json() as { error: string }
    // A bare `404 Not Found` naming nothing is what cost a live worker three silent retries.
    assert.match(body.error, /setOwnThreadPreviousName/)
    assert.match(body.error, /different version of ntwine/)

    // And the catch-all must not shadow a real procedure registered before it.
    const real = await app.request("/_ntwine/rpc/setOwnThreadStopHook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "never-dispatched", prompt: "go", enabled: true }),
    })
    assert.equal(real.status, 500, "a routed procedure reports ITS failure, not a routing miss")
  } finally {
    h.storage.close()
  }
})

// An EXTERNAL session is read only. Steering one used to promote it into an ordinary thread (removed
// 2026-10-14); a send now says where to continue it, and writes no row and no ledger entry.
test("followUp refuses an EXTERNAL session and registers nothing", async () => {
  const EXTERNAL = "6543d3fb-e38e-461a-b10a-9c78261b67b2"
  const h = harness({ ...noopTailer, foreignIds: () => [EXTERNAL] } as unknown as Tailer)
  const delivered: string[] = []
  ;(h.ctx as unknown as { claudeBroker: unknown }).claudeBroker = {
    followUp: async ({ text }: { text: string }) => void delivered.push(text),
  }
  try {
    await assert.rejects(
      () => h.router.followUp.handler({ input: { slug: EXTERNAL, sessionId: EXTERNAL, message: "carry on from here" } }),
      /continue it in its own terminal/,
    )
    assert.equal(h.storage.getSession(EXTERNAL), undefined)
    assert.deepEqual(delivered, [])

    // An id nothing lists is the ordinary stale-thread refusal.
    const UNKNOWN = "11111111-1111-4111-8111-111111111111"
    await assert.rejects(
      () => h.router.followUp.handler({ input: { slug: UNKNOWN, sessionId: UNKNOWN, message: "hi" } }),
      /replaced/,
    )
  } finally {
    h.storage.close()
  }
})

// ── The state a follow-up's ledger entry opens in ───────────────────────────────────────────────
// `enqueued` is a claim that something is AHEAD of the message; `delivered` says the provider took it
// straight into a turn. Rendering a delivered send gray is how a message "still looks enqueued while
// the agent is answering it" — for codex, for the whole rollout-materialization window; for Claude,
// for a cold resume's whole spin-up.
test("a follow-up to an idle Claude thread opens the ledger entry delivered", async () => {
  const { h, slug } = restartHarness() // its tailer reports turn "idle"
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "new task", deliveryId: "d-idle" },
  })
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.equal(after.find((i) => i.id === "d-idle")?.state, "delivered")
  h.storage.close()
})

test("a follow-up to a mid-turn Claude thread opens the ledger entry enqueued", async () => {
  const { h, slug } = interruptHarness() // its tailer reports turn "in-flight"
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "while you work", deliveryId: "d-mid" },
  })
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.equal(after.find((i) => i.id === "d-mid")?.state, "enqueued")
  h.storage.close()
})

test("a freshProcess restart's own message opens delivered even mid-turn", async () => {
  // The old process's turn dies with it; this message opens the new process's first turn.
  const { h, slug } = interruptHarness()
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "come back", deliveryId: "d-fresh", freshProcess: true },
  })
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.equal(after.find((i) => i.id === "d-fresh")?.state, "delivered")
  h.storage.close()
})

test("a codex follow-up opens the ledger entry delivered — its receipt names the turn", async () => {
  const h = harness()
  const slug = "codex-delivered"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    turnLiveness: () => undefined,
    resumeOwnedSession: async () => {},
    followUp: async () => ({ turnId: "t-1", mode: "start", deduped: false }),
  }
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "go", deliveryId: "d-cdx" },
  })
  const after = parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  assert.equal(after.find((i) => i.id === "d-cdx")?.state, "delivered")
  h.storage.close()
})

// The kirby bug (2026-09-02): ~/Documents was itself an adopted project, so picking a brand-new
// empty folder under it "added" documents — the picker navigated to another project's board, and no
// flow could create the new project at all.
test("projectAdd: a picked folder under an adopted plain directory becomes its own project", () => {
  const home = mkdtempSync(join(tmpdir(), "ntwine-add-"))
  try {
    const umbrella = join(home, "Documents")
    const picked = join(umbrella, "projects", "kirby")
    mkdirSync(picked, { recursive: true })
    writeProjectIdFile(umbrella, "88abce4f-16e9-42b3-899d-2576382b2ff3")
    registerProject({ dir: umbrella, id: "88abce4f-16e9-42b3-899d-2576382b2ff3" }, home)
    const result = addProjectAtPath(picked, home)
    assert.equal(result.kind, "added")
    const card = result.kind === "added" ? result.project : assert.fail("not added")
    assert.equal(card.path, realpathSync(picked))
    assert.equal(card.slug, "kirby")
    // The pick minted the folder's OWN id — it did not reopen or touch the umbrella's.
    assert.ok(readProjectIdFile(picked))
    assert.notEqual(readProjectIdFile(picked), readProjectIdFile(umbrella))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// The silent-reopen bug (2026-09-28): adding ~/app/yes — a folder with no marker of its own inside the
// ~/app checkout — reopened ~/app and navigated to its board, which read as the add doing nothing.
test("projectAdd: a folder inside a checkout answers enclosed, and exact adopts the folder itself", () => {
  const home = mkdtempSync(join(tmpdir(), "ntwine-add-enclosed-"))
  try {
    const repo = join(home, "app")
    const picked = join(repo, "yes")
    mkdirSync(picked, { recursive: true })
    execFileSync("git", ["init", "-q", repo])
    // The repository's id lives only in git config, as an established pre-gitless board's does. It must
    // never leak into the subfolder: `git config` run there answers for the enclosing repository.
    const repoId = "5d0b8a0e-3c55-4a7e-9d8e-0f4f6b7c2a11"
    execFileSync("git", ["-C", repo, "config", "ntwine.id", repoId])
    registerProject({ dir: repo, id: repoId }, home)

    const asked = addProjectAtPath(picked, home)
    assert.deepEqual(asked, { kind: "enclosed", path: realpathSync(picked), root: realpathSync(repo), rootName: "app", rootRegistered: true })
    assert.equal(existsSync(join(picked, ".ntwine")), false, "asking writes nothing")

    const added = addProjectAtPath(picked, home, { exact: true })
    const card = added.kind === "added" ? added.project : assert.fail("not added")
    assert.equal(card.path, realpathSync(picked))
    const ownId = readProjectIdFile(picked)
    assert.ok(ownId)
    assert.notEqual(ownId, repoId)
    assert.equal(card.id, ownId)
    // The checkout's own entry is untouched — same id, same path.
    assert.equal(findByPath(realpathSync(repo), home)?.id, repoId)

    // Once adopted, the folder is a root in its own right: a plain re-add finds it, no question asked.
    const again = addProjectAtPath(picked, home)
    assert.equal(again.kind === "added" ? again.project.id : undefined, ownId)
    // And the checkout itself still adds as the checkout.
    const root = addProjectAtPath(repo, home)
    assert.equal(root.kind === "added" ? root.project.id : undefined, repoId)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// ~/app/action/yes (2026-09-28): `action` is a package root of its own, nearer than the `app` checkout,
// but the operator knows the folder as part of their `app` project — the dialog must name that, and
// its "open" answer must open `app` rather than add `action`.
test("projectAdd: a folder under a nested package root names the enclosing registered project", () => {
  const home = mkdtempSync(join(tmpdir(), "ntwine-add-nested-"))
  try {
    const repo = join(home, "app")
    const pkg = join(repo, "action")
    const picked = join(pkg, "yes")
    mkdirSync(picked, { recursive: true })
    execFileSync("git", ["init", "-q", repo])
    writeFileSync(join(pkg, "package.json"), "{}")
    registerProject({ dir: realpathSync(repo), id: "6e1c9b1f-4d66-4b8f-8e9f-1a5a7c8d3b22" }, home)

    assert.deepEqual(addProjectAtPath(picked, home), {
      kind: "enclosed",
      path: realpathSync(picked),
      root: realpathSync(repo),
      rootName: "app",
      rootRegistered: true,
    })
    // Negative control: with nothing registered, the nearest root is still what it names.
    const bare = mkdtempSync(join(tmpdir(), "ntwine-add-nested-bare-"))
    try {
      const asked = addProjectAtPath(picked, bare)
      assert.equal(asked.kind === "enclosed" ? asked.rootName : undefined, "action")
      assert.equal(asked.kind === "enclosed" ? asked.rootRegistered : undefined, false)
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// Minting an id in $HOME writes a project into ~/.ntwine, ntwine's own state root, and every unmarked
// directory under home then resolves to it. The launcher refuses this (2026-08-06); the grid must too.
test("projectAdd: the home directory itself is refused, and nothing is written", () => {
  const home = mkdtempSync(join(tmpdir(), "ntwine-add-home-"))
  try {
    assert.throws(() => addProjectAtPath(home, home), /home folder/u)
    assert.equal(existsSync(join(home, ".ntwine", ".id")), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// A folder's mode says nothing about whether it may be a project. Such folders were refused from
// 2026-10-09 to 2026-10-11, after a stolen board session added `/private/tmp`; the refusal did not
// stop that session, which could add any other folder or dispatch into an existing project. It did
// refuse every repo on a Windows drive under WSL, where a folder shows one set of bits for user,
// group and other (Microsoft, "File Permissions for WSL").
test("projectAdd: a folder every account can write to is an ordinary project", () => {
  const home = mkdtempSync(join(tmpdir(), "ntwine-add-shared-"))
  try {
    const shared = join(home, "shared")
    mkdirSync(shared)
    chmodSync(shared, 0o777)
    const added = addProjectAtPath(shared, home)
    assert.equal(added.kind === "added" ? added.project.path : added.kind, realpathSync(shared))
    assert.ok(readProjectIdFile(shared))
    assert.equal(listProjects(home).length, 1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// ── The interrupt's collateral: background sub-agents ─────────────────────────────────────────────
// The SDK's interrupt aborts every background task the turn owned, and the runtime tells the worker
// nothing — so the worker goes on believing the child is live and parks on its id (nub thread
// `looks-like-my-github-account-was`, 2026-09-24, twice). The router snapshots the running children
// before the frame goes out and, once the tailer stops listing them, queues ONE note naming them.
test("interrupt and send queues a note naming the sub-agents the tailer then sees killed", async () => {
  let interrupted = false
  const running = { subAgents: [{ id: "toolu_child", taskId: "abc9b9b5f0da4c677", label: "Implementing four Keyward daemon changes", state: "running", startedAt: "2026-09-24T03:00:00.000Z" }] }
  const killed = { subAgents: [], retiredSubAgents: [{ id: "toolu_child", taskId: "abc9b9b5f0da4c677", label: "Implementing four Keyward daemon changes", status: "killed" }] }
  const tailer = { ...noopTailer, get: () => ({ turn: "in-flight", ...(interrupted ? killed : running) }) as never }
  const h = harness(tailer)
  const slug = "interrupt-kills"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async () => {},
    interruptTurn: () => { interrupted = true; return true },
  }
  await h.router.followUp.handler({
    input: { slug, sessionId: `sid-${slug}`, message: "it keeps focusing spontaneously", deliveryId: "d-kill", interrupt: true },
  })
  const rows = createWakeDeliveryStore(h.storage.scope).list()
  assert.equal(rows.length, 1, "one note for one interrupt")
  assert.equal(rows[0].fenceId.startsWith("interrupt-ended:"), true)
  assert.match(rows[0].message, /`abc9b9b5f0da4c677` — Implementing four Keyward daemon changes/)
  // And it is claimable NOW, not after the quiet window: the worker is mid-turn on the very send that
  // killed the child, and that turn is where it decides what to wait on.
  assert.ok(rows[0].nextAttemptAt <= Date.now())
  h.storage.close()
})

test("an ordinary follow-up beside running sub-agents queues no such note", async () => {
  const running = { subAgents: [{ id: "toolu_child", taskId: "abc9b9b5f0da4c677", label: "child", state: "running", startedAt: "2026-09-24T03:00:00.000Z" }] }
  const tailer = { ...noopTailer, get: () => ({ turn: "in-flight", ...running }) as never }
  const h = harness(tailer)
  const slug = "no-interrupt"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { followUp: async () => {}, interruptTurn: () => true }
  await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "whenever", deliveryId: "d-plain" } })
  assert.deepEqual(createWakeDeliveryStore(h.storage.scope).list(), [])
  h.storage.close()
})

// ---- THE INTERRUPT FLAG NEVER REACHES A CODEX OR ACP RUNTIME ----
// ⌘-Enter's "interrupt and send" is a Claude-broker verb. On Codex the message STEERS the running turn
// (the app-server owns steer-vs-start), on an ACP agent it QUEUES behind the turn (ACP has no steer),
// and `turn/interrupt` / `session/cancel` are reserved for ending the thread. A client that sends the
// flag anyway must get an ordinary delivery — never an interrupt that would end that turn's sub-agents
// with it (maintainer 2026-09-24: "make sure that we don't kill subagents unnecessarily for Codex
// either. Or any of the ACPs").

test("followUp with interrupt:true on an app-server Codex row steers the turn and never interrupts it", async () => {
  const h = harness()
  const slug = "codex-steer-not-interrupt"
  codexSessionRow(h.storage, slug, "app-server")
  const delivered: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: "turn-1" }),
    turnLiveness: () => ({ bridgeTurn: true, ownedSince: "2026-09-24T00:00:00.000Z" }),
    followUp: async ({ text }: { text: string }) => void delivered.push(text),
    interruptTurn: async () => { throw new Error("a Codex turn must never be interrupted for a follow-up") },
  }
  try {
    await h.router.followUp.handler({ input: { slug, sessionId: `sid-${slug}`, message: "also check the tests", interrupt: true } })
    assert.deepEqual(delivered, ["also check the tests"], "the message steers the running turn")
  } finally {
    h.storage.close()
  }
})

test("ACP follow-up supports interrupt-and-send, deliverQueuedNow, and unqueueFollowUp", async () => {
  const h = harness()
  const slug = "acp-interrupt-and-unqueue"
  const sessionId = `sid-${slug}`
  h.storage.upsertSession({ ...row(slug), exited: 0 })
  h.storage.setBackend(slug, "acp")
  h.storage.setAcpAgent(slug, "antigravity")
  const calls: string[] = []
  const queue = new Map<string, string>()
  ;(h.ctx as { acpBridge?: unknown }).acpBridge = {
    followUp: async ({ text, deliveryId }: { text: string; deliveryId?: string }) => {
      calls.push(`followUp:${text}`)
      if (deliveryId) queue.set(deliveryId, text)
      return { acpSessionId: "acp-1", state: "queued", sessionLive: true, turnActive: true, queued: queue.size, resumed: "live" }
    },
    interruptTurn: async (_slug: string, _sid: string, opts?: { onlyIfQueued?: boolean }) => {
      calls.push(`interruptTurn:${opts?.onlyIfQueued ? "queued" : "any"}`)
      if (opts?.onlyIfQueued && queue.size === 0) return { interrupted: false }
      queue.clear()
      return { interrupted: true }
    },
    cancelFollowUp: (_slug: string, _sid: string, deliveryId: string) => {
      calls.push(`cancel:${deliveryId}`)
      return queue.delete(deliveryId)
    },
  }
  try {
    // 1. Plain queued follow-up, then unqueue it.
    await h.router.followUp.handler({ input: { slug, sessionId, message: "retract me", deliveryId: "d-1" } })
    assert.equal(h.storage.getSession(slug)?.agent_session_id, "acp-1", "the bridge's session id is pinned on the row")
    assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "enqueued")
    const unq = await h.router.unqueueFollowUp.handler({ input: { slug, sessionId, deliveryId: "d-1" } })
    assert.deepEqual(unq, { unqueued: true })
    assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)[0].state, "cancelled")
    // 2. Queued follow-up, then ↑ deliverQueuedNow.
    await h.router.followUp.handler({ input: { slug, sessionId, message: "push me", deliveryId: "d-2" } })
    const pushed = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId } })
    assert.deepEqual(pushed, { interrupted: true })
    assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger).find((e) => e.id === "d-2")?.state, "delivered")
    // 3. ⌘⏎ interrupt-and-send queues then immediately interrupts and flips to delivered.
    await h.router.followUp.handler({ input: { slug, sessionId, message: "stop now", deliveryId: "d-3", interrupt: true } })
    assert.equal(parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger).find((e) => e.id === "d-3")?.state, "delivered")
    assert.deepEqual(calls, [
      "followUp:retract me",
      "cancel:d-1",
      "followUp:push me",
      "interruptTurn:queued",
      "followUp:stop now",
      "interruptTurn:queued",
    ])
  } finally {
    h.storage.close()
  }
})

// ---- MARK AS DONE ENDS AN IDLE ACP AGENT ----
// An ACP agent lives in a detached daemon (acp-host.ts) that outlives ntwine, so "live" for Mark as done
// is "an agent process exists", idle or mid-turn — the broker Claude reading. Reading only the turn
// let an idle agent outlive its archived thread (promoted-artifact run, 2026-09-24).
test("Mark as done on an idle ACP thread whose agent is alive asks first, then releases the agent", async () => {
  const h = harness()
  const slug = "acp-idle-done"
  h.storage.upsertSession({ ...row(slug), exited: 0 })
  h.storage.setBackend(slug, "acp")
  h.storage.setAcpAgent(slug, "gemini")
  const released: string[] = []
  const interrupts: string[] = []
  ;(h.ctx as { acpBridge?: unknown }).acpBridge = {
    isAgentAlive: () => released.length === 0,
    turnLiveness: () => ({ sessionLive: true, turnActive: false, queued: 0 }),
    interruptTurn: async () => { interrupts.push(slug); return { interrupted: true } },
    releaseSession: (s: string, sid: string, reason: string) => void released.push(`${s}/${sid}/${reason}`),
  }
  try {
    const asked = await h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive: false } })
    assert.equal(asked.needsConfirmation, true, "an idle agent is still a worker to end, so it asks")
    assert.deepEqual(released, [])
    const done = await h.router.completeThread.handler({ input: { slug, sessionId: `sid-${slug}`, terminateLive: true } })
    assert.equal(done.needsConfirmation, false)
    assert.deepEqual(interrupts, [], "nothing to interrupt on an idle turn")
    assert.deepEqual(released, [`${slug}/sid-${slug}/session-deleted`], "the daemon and its agent are ended")
    assert.equal(h.storage.getSession(slug)?.state, "archived")
  } finally { h.storage.close() }
})

// A page-reload replay (web lib/pendingSends.ts) re-sends a follow-up under its ORIGINAL deliveryId, and
// it can arrive while the first request is still inside `bridge.followUp` — a broker cold resume holds
// it open for seconds after the text has reached the worker. The ledger guard cannot see a send until
// it returns, so the repeat must JOIN the one in flight: two copies of one SDK input uuid made the
// daemon refuse the second, and that refusal tombstoned the delivery the agent had already read.
test("a repeat of a deliveryId still in flight joins it instead of reaching the worker twice", async () => {
  const { h, slug, calls } = restartHarness()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async (input: { text: string }) => { calls.push(input); await gate },
  }
  const input = { slug, sessionId: `sid-${slug}`, message: "ship it", deliveryId: "d-reload" }
  const first = h.router.followUp.handler({ input })
  await new Promise((resolve) => setImmediate(resolve))
  const replay = h.router.followUp.handler({ input })
  release()
  await Promise.all([first, replay])
  assert.equal(calls.length, 1, "the worker got the message once")
  await h.router.followUp.handler({ input })
  assert.equal(calls.length, 1, "and a later replay is deduped by the ledger")
  h.storage.close()
})

// …and once the first send has returned, the tailer prunes its ledger item as soon as the JSONL record
// lands, so the ledger alone would let a later replay through to the daemon a second time.
test("a repeat of a deliveryId already delivered is a no-op even after the ledger forgot it", async () => {
  const { h, slug, calls } = restartHarness()
  const input = { slug, sessionId: `sid-${slug}`, message: "ship it", deliveryId: "d-landed" }
  await h.router.followUp.handler({ input })
  h.storage.setDeliveryLedger(slug, null)
  await h.router.followUp.handler({ input })
  assert.equal(calls.length, 1, "the worker got the message once")
  h.storage.close()
})

// `spawn_thread` asks for the new thread's `@handle` (David 2026-10-06: "threads should refer to other
// threads using the standard @ syntax"), so the dispatch holds its answer until the mint has named the
// thread. The board's own dispatch does not ask and is never held; a thread nothing names gets no handle.
test("dispatch with awaitHandle answers with the minted @handle; without it, at once and with none", async () => {
  const h = harness()
  try {
    let answer!: (name: string) => void
    let asked = 0
    const namer = createThreadNamer({
      storage: h.storage,
      complete: () => { asked++; return new Promise<string>((resolve) => { answer = resolve }) },
    })
    ;(h.ctx as { threadNamer?: unknown }).threadNamer = namer
    ;(h.ctx.dispatcher as { dispatch: unknown }).dispatch = async (input: { prompt: string }) => {
      const slug = `child-${asked}`
      h.storage.upsertSession({ ...row(slug), title: input.prompt, title_auto: 1, title_locked: 0 })
      void namer.mint(slug, `sid-${slug}`, input.prompt)
      return { slug, sessionId: `sid-${slug}` }
    }

    assert.deepEqual(await h.router.dispatch.handler({ input: { prompt: "from the board", model: "opus", effort: "high" } }), { slug: "child-0", sessionId: "sid-child-0" })
    await new Promise((r) => setImmediate(r))
    answer("Board pick")

    let settled = false
    const spawned = h.router.dispatch.handler({ input: { prompt: "fix the cache keys", model: "opus", effort: "high", awaitHandle: true } })
    void spawned.then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(settled, false, "held until the thread has a name")
    answer("Cache keys")
    assert.deepEqual(await spawned, { slug: "child-1", sessionId: "sid-child-1", handle: "cache-keys" })

    // No model wired: nothing will name the thread, so there is no wait and no handle.
    ;(h.ctx as { threadNamer?: unknown }).threadNamer = createThreadNamer({ storage: h.storage })
    ;(h.ctx.dispatcher as { dispatch: unknown }).dispatch = async () => {
      h.storage.upsertSession({ ...row("unnamed"), title: "a placeholder chop…", title_auto: 1, title_locked: 0 })
      return { slug: "unnamed", sessionId: "sid-unnamed" }
    }
    assert.deepEqual(await h.router.dispatch.handler({ input: { prompt: "x", model: "opus", effort: "high", awaitHandle: true } }), { slug: "unnamed", sessionId: "sid-unnamed" })
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// A worker's MCP server lives as long as its session, so one started before 2026-10-07 still advertises
// `spawn_thread`'s `spinoff` argument. Nothing asks a worker to fulfil a spinoff any more; a stray id is
// stripped at the schema and the spawn goes through as a plain one, with nothing stamped on any edge.
test("dispatch treats a stale spawn_thread's spinoff id as a plain spawn", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("parent"))
    const calls: { prompt: string }[] = []
    ;(h.ctx.dispatcher as { dispatch: unknown }).dispatch = async (input: { prompt: string }) => {
      calls.push(input)
      return { slug: "child", sessionId: "sid-child" }
    }
    const input = { prompt: "Brief", model: "opus", effort: "high", spinoff: "spn_00000000000000aa", spinoffFrom: "parent" } as unknown as Parameters<typeof h.router.dispatch.handler>[0]["input"]
    assert.deepEqual(await h.router.dispatch.handler({ input }), { slug: "child", sessionId: "sid-child" })
    assert.equal(calls[0].prompt, "Brief", "the prompt is the worker's own")
    assert.equal(h.storage.spinoffsBySlug().size, 0)
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// The RPC the thread's menu calls never reaches the thread's own worker: a Claude parent with no
// transcript yet gets a fresh child on ntwine's own context (router.spinoff-fork.test.ts covers its prompt).
test("spinoff starts the child itself and delivers nothing to the thread's worker", async () => {
  const { h, slug, calls } = restartHarness()
  try {
    const dispatched: { prompt: string }[] = []
    ;(h.ctx.dispatcher as { dispatch: unknown }).dispatch = async (input: { prompt: string }) => {
      dispatched.push(input)
      h.storage.upsertSession(row("child"))
      return { slug: "child", sessionId: "sid-child" }
    }
    const { id } = await h.router.spinoff.handler({ input: { slug, sessionId: `sid-${slug}`, instructions: "investigate perf" } })
    assert.equal(calls.length, 0, "nothing reaches the parent's worker")
    assert.equal(dispatched.length, 1)
    assert.match(dispatched[0].prompt, /^A spinoff of [\s\S]*> investigate perf\n/)
    assert.deepEqual(h.storage.spinoffsOf(slug).map((r) => [r.id, r.child_slug]), [[id, "child"]])
  } finally {
    h.storage.close()
  }
})

// ── Compact now (the context meter's hover panel) ───────────────────────────────────────────────
// The button reaches each harness's own manual compaction. The Claude half rides the follow-up channel
// but is NOT a follow-up: the text must arrive as the bare `/compact` (Claude Code reads anything after
// it as summarization instructions, so a gap note appended there would steer the summary), and it must
// leave no delivery-ledger entry behind, because no bubble is drawn for it.
function compactHarness(turn: "idle" | "in-flight" = "idle") {
  const tailer = { ...noopTailer, get: () => ({ turn, subAgents: [], lastAssistantAt: "2026-01-01T00:00:00.000Z" }) as never }
  const h = harness(tailer)
  const slug = "compact-me"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  const calls: { text: string; deliveryId?: string }[] = []
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async (input: { text: string; deliveryId?: string }) => void calls.push(input),
  }
  return { h, slug, calls }
}

test("Compact now sends a broker Claude worker the bare /compact, with no ledger entry", async () => {
  const { h, slug, calls } = compactHarness()
  await h.router.compactThread.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, "/compact", "no gap note, even on a thread that rested long ago")
  assert.equal(calls[0].deliveryId, undefined)
  assert.equal(h.storage.getSession(slug)?.delivery_ledger ?? null, null, "no bubble to project")
  h.storage.close()
})

test("Compact now refuses a turn in flight rather than splicing /compact into it", async () => {
  const { h, slug, calls } = compactHarness("in-flight")
  await assert.rejects(h.router.compactThread.handler({ input: { slug, sessionId: `sid-${slug}` } }), /current turn to end/)
  assert.equal(calls.length, 0)
  h.storage.close()
})

test("Compact now refuses a runtime ntwine cannot compact", async () => {
  const { h, slug, calls } = compactHarness()
  h.storage.setBackend(slug, "acp")
  await assert.rejects(h.router.compactThread.handler({ input: { slug, sessionId: `sid-${slug}` } }), /can't be compacted/)
  assert.equal(calls.length, 0)
  h.storage.close()
})

test("Compact now asks an app-server codex thread for thread/compact/start", async () => {
  const { h, slug } = compactHarness()
  h.storage.setBackend(slug, "codex")
  h.storage.setCodexRuntime(slug, "app-server")
  const compacted: string[] = []
  ;(h.ctx as { codexAppServer?: unknown }).codexAppServer = {
    binding: () => ({ state: "active", currentTurnId: null }),
    resumeOwnedSession: async () => { throw new Error("an active binding needs no resume") },
    compactThread: async (threadSlug: string, sessionId: string) => void compacted.push(`${threadSlug}/${sessionId}`),
  }
  await h.router.compactThread.handler({ input: { slug, sessionId: `sid-${slug}` } })
  assert.deepEqual(compacted, [`${slug}/sid-${slug}`])
  h.storage.close()
})

// ── "Send to queue": ntwine HOLDS the message until the agent rests ───────────────────────────────
// The prompt box's Send menu has two rows (maintainer 2026-10-11): "Send as steer", which is the
// follow-up above, and "Send to queue" — "ntwine maintains that in memory until the agent comes to rest,
// and then it pushes it". Held means no transport has been handed anything, so these pin both halves:
// nothing reaches the runtime while the turn runs, and the same send — same id, same bubble — is what
// goes out when it ends.
function holdHarness() {
  let turn: "in-flight" | "idle" = "in-flight"
  const tailer = { ...noopTailer, get: () => ({ turn, subAgents: [] }) as never }
  const h = harness(tailer)
  const slug = "hold-me"
  h.storage.upsertSession(row(slug))
  h.storage.setBackend(slug, "claude")
  h.storage.setClaudeRuntime(slug, "broker")
  const sent: { text: string; deliveryId?: string }[] = []
  const order: string[] = []
  const cancelled: string[] = []
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = {
    followUp: async (input: { text: string; deliveryId?: string }) => { sent.push({ text: input.text, deliveryId: input.deliveryId }); order.push("followUp") },
    interruptTurn: () => { order.push("interruptTurn"); return true },
    cancelFollowUp: async (input: { deliveryId: string }) => { cancelled.push(input.deliveryId); return true },
  }
  const ledger = () => parseDeliveryLedger(h.storage.getSession(slug)!.delivery_ledger)
  // The tailer's in-flight → idle edge, as the router sees it: the turn-done notification on the bus.
  // The release is deferred a macrotask behind it and then awaits its delivery, so give it two.
  const rest = async () => {
    turn = "idle"
    ;(h.ctx as unknown as { bus: Bus }).bus.publish({ type: "notify", slug, kind: "turn-done", title: slug, body: "" })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const sid = `sid-${slug}`
  return { h, slug, sid, sent, order, cancelled, ledger, rest, setTurn: (next: "in-flight" | "idle") => { turn = next } }
}

test("a message sent to the queue mid-turn is held, and the rest delivers that same send", async () => {
  const { h, slug, sid, sent, ledger, rest } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "after this, rebase", deliveryId: "d-hold", hold: true } })
  assert.equal(sent.length, 0, "nothing is handed to the runtime while the turn runs")
  assert.deepEqual(ledger().map((i) => [i.id, i.state, i.text]), [["d-hold", "held", "after this, rebase"]])
  // A replayed call (the client's retry) must not deliver early, and must not hold a second copy.
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "after this, rebase", deliveryId: "d-hold", hold: true } })
  assert.equal(sent.length, 0)
  assert.equal(ledger().length, 1)
  await rest()
  assert.deepEqual(sent.map((s) => s.deliveryId), ["d-hold"], "the same id: the bubble on screen becomes the delivered message")
  assert.match(sent[0].text, /^after this, rebase/)
  assert.deepEqual(ledger().map((i) => [i.id, i.state]), [["d-hold", "delivered"]], "it opened the next turn, so it is read, not waiting")
  h.storage.close()
})

test("several held messages release in the order they were sent", async () => {
  const { h, slug, sid, sent, rest } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "first", deliveryId: "d-1", hold: true } })
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "second", deliveryId: "d-2", hold: true } })
  await rest()
  assert.deepEqual(sent.map((s) => s.deliveryId), ["d-1", "d-2"])
  h.storage.close()
})

test("at rest, sending to the queue is an ordinary send: there is nothing to wait for", async () => {
  const { h, slug, sid, sent, ledger, setTurn } = holdHarness()
  setTurn("idle")
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "go", deliveryId: "d-now", hold: true } })
  assert.deepEqual(sent.map((s) => s.deliveryId), ["d-now"])
  assert.equal(ledger()[0].state, "delivered")
  h.storage.close()
})

// A steer sent WHILE a message is held goes straight through, and the user record it produces must not
// be read as the held message's delivery — the FIFO rule that retires an outstanding send on a later
// user turn is about sends a provider queue holds, and no queue has seen this one.
test("steering past a held message leaves it held", async () => {
  const { h, slug, sid, sent, ledger } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "later", deliveryId: "d-hold", hold: true } })
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "now", deliveryId: "d-steer" } })
  assert.deepEqual(sent.map((s) => s.deliveryId), ["d-steer"])
  assert.deepEqual(ledger().map((i) => [i.id, i.state]), [["d-hold", "held"], ["d-steer", "enqueued"]])
  h.storage.close()
})

test("a held message is taken back without asking the runtime, on any backend", async () => {
  const { h, slug, sid, cancelled, ledger, sent, rest } = holdHarness()
  h.storage.setBackend(slug, "codex") // a runtime whose own queue ntwine cannot reach into
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "never mind", deliveryId: "d-hold", hold: true } })
  const result = await h.router.unqueueFollowUp.handler({ input: { slug, sessionId: sid, deliveryId: "d-hold" } })
  assert.deepEqual(result, { unqueued: true })
  assert.deepEqual(cancelled, [], "the runtime never had it")
  assert.deepEqual(ledger(), [], "dropped outright: there is no provider record to keep a tombstone for")
  await rest()
  assert.equal(sent.length, 0, "and the rest delivers nothing")
  h.storage.close()
})

test("push-it-now hands over what was held, then preempts the turn", async () => {
  const { h, slug, sid, order, sent, ledger } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "read this now after all", deliveryId: "d-hold", hold: true } })
  const result = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: sid } })
  assert.deepEqual(result, { interrupted: true, released: 1 })
  assert.deepEqual(order, ["followUp", "interruptTurn"], "queued first, preempted second — the same contract as interrupt and send")
  assert.deepEqual(sent.map((s) => s.deliveryId), ["d-hold"])
  assert.equal(ledger()[0].state, "delivered")
  h.storage.close()
})

// "Send now" under a held bubble: the operator stopped waiting, and did NOT ask for an interrupt.
test("releasing a held message on request delivers it as a steer and preempts nothing", async () => {
  const { h, slug, sid, order, ledger } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "actually, now is fine", deliveryId: "d-hold", hold: true } })
  const result = await h.router.deliverQueuedNow.handler({ input: { slug, sessionId: sid, releaseOnly: true } })
  assert.deepEqual(result, { interrupted: false, released: 1 })
  assert.deepEqual(order, ["followUp"], "no interruptTurn")
  assert.equal(ledger()[0].state, "enqueued", "in the provider's queue now, read at the agent's next step")
  h.storage.close()
})

// A release that throws must leave the operator's words as a failed send they can retry, never drop them.
test("a held message whose release fails is kept as a failed send", async () => {
  const { h, slug, sid, ledger, rest } = holdHarness()
  await h.router.followUp.handler({ input: { slug, sessionId: sid, message: "do not lose me", deliveryId: "d-hold", hold: true } })
  ;(h.ctx as { claudeBroker?: unknown }).claudeBroker = { followUp: async () => { throw new Error("boom") } }
  await rest()
  assert.deepEqual(ledger().map((i) => [i.id, i.state, i.text]), [["d-hold", "failed", "do not lose me"]])
  h.storage.close()
})

// ── Answers and the typed note leave as ONE turn ─────────────────────────────────────────────────
// "It's very annoying to me that I can't send my answers and submit an additional steer at the same
// time, so we need to unify them" (maintainer 2026-10-11). The staged answers ride the follow-up: the
// questions settle, the scheduler's own answer wake is told not to carry them as well, and the worker
// reads the answers with the note under them.
const ask = (h: ReturnType<typeof harness>, slug: string, id: string, question: string) =>
  h.storage.askThreadQuestion({ id, slug, spec: JSON.stringify({ question, kind: "question", options: [{ label: "SQLite" }, { label: "JSON file" }] }), askedAtMs: Date.now() })

test("answers sent with a follow-up settle their questions and travel in the same message as the note", async () => {
  const { h, slug, sid, sent, ledger, setTurn } = holdHarness()
  setTurn("idle")
  ask(h, slug, "qst_store", "Which store?")
  const input = {
    slug, sessionId: sid, deliveryId: "d-answers", message: "and keep the migration small",
    answers: [{ questionId: "qst_store", question: "Which store?", chosen: ["SQLite"] }],
  }
  await h.router.followUp.handler({ input })
  const wire = "Answers to earlier questions:\n1. “Which store?” → SQLite\n\nSent with these answers:\nand keep the migration small"
  assert.equal(sent.length, 1, "one turn, not an answer wake and a steer")
  assert.ok(sent[0].text.startsWith(wire), sent[0].text)
  assert.equal(ledger()[0].text, wire, "and the bubble shows the same words")
  assert.equal(h.storage.getThreadQuestion("qst_store")?.state, "answered")
  assert.deepEqual(h.storage.undeliveredSettlements(), [], "the scheduler's answer wake must not send them a second time")
  // The client's replay of the same call finds the questions already settled. It must not compose a
  // different (answerless) message, and it must not deliver twice.
  await h.router.followUp.handler({ input })
  assert.equal(sent.length, 1)
  h.storage.close()
})

test("answers alone are a message: an empty prompt box still sends them", async () => {
  const { h, slug, sid, sent, setTurn } = holdHarness()
  setTurn("idle")
  ask(h, slug, "qst_store", "Which store?")
  await h.router.followUp.handler({
    input: { slug, sessionId: sid, deliveryId: "d-bare", message: "", answers: [{ questionId: "qst_store", question: "Which store?", chosen: ["JSON file"] }] },
  })
  assert.ok(sent[0].text.startsWith("Answers to earlier questions:\n1. “Which store?” → JSON file"))
  assert.ok(!sent[0].text.includes("Sent with these answers:"), "no note header over an empty note")
  h.storage.close()
})

test("answers sent to the queue settle at once and wait with the note for the rest", async () => {
  const { h, slug, sid, sent, ledger, rest } = holdHarness()
  ask(h, slug, "qst_store", "Which store?")
  await h.router.followUp.handler({
    input: { slug, sessionId: sid, deliveryId: "d-held-answers", message: "no rush", hold: true, answers: [{ questionId: "qst_store", question: "Which store?", chosen: ["SQLite"] }] },
  })
  assert.equal(sent.length, 0)
  assert.equal(h.storage.getThreadQuestion("qst_store")?.state, "answered", "the card settles when the human sends, not when the agent rests")
  assert.deepEqual(h.storage.undeliveredSettlements(), [])
  assert.equal(ledger()[0].state, "held")
  await rest()
  assert.ok(sent[0].text.startsWith("Answers to earlier questions:\n1. “Which store?” → SQLite\n\nSent with these answers:\nno rush"))
  h.storage.close()
})

test("a follow-up carrying neither words nor answers is refused", async () => {
  const { h, slug, sid } = holdHarness()
  await assert.rejects(h.router.followUp.handler({ input: { slug, sessionId: sid, message: "  " } }), /nothing to send/i)
  h.storage.close()
})

// A send the follow-up path refuses outright must not leave the questions answered with nothing on its
// way to the worker — the refusals run before the rows are touched.
test("a stale tab's answers settle nothing", async () => {
  const { h, slug } = holdHarness()
  ask(h, slug, "qst_store", "Which store?")
  await assert.rejects(h.router.followUp.handler({
    input: { slug, sessionId: "sid-someone-else", message: "", deliveryId: "d-stale", answers: [{ questionId: "qst_store", question: "Which store?", chosen: ["SQLite"] }] },
  }))
  assert.equal(h.storage.getThreadQuestion("qst_store")?.state, "open")
  h.storage.close()
})

test("followUp serializes PeerRunningError in the RPC envelope, leaves answers unsettled, and forwards forceTakeover", async () => {
  const { h, slug, sid, sent, ledger, setTurn } = holdHarness()
  setTurn("idle")
  ask(h, slug, "qst_store", "Which store?")
  const claimCalls: Array<ClaimForRunOptions | undefined> = []
  h.ctx.peers = {
    blocked: () => undefined,
    notifyChange: () => {},
    claimForRun: async (_ctx, _row, opts) => {
      claimCalls.push(opts)
      if (!opts?.forceTakeover) throw new PeerRunningError("Davids-MacBook-Pro")
      return {}
    },
  } satisfies Partial<PeerService> as never

  try {
    const app = new Hono()
    mountRouter(app, "/_ntwine/rpc", h.router)

    const payload = {
      slug,
      sessionId: sid,
      deliveryId: "d-peer-running",
      message: "take over here",
      answers: [{ questionId: "qst_store", question: "Which store?", chosen: ["SQLite"] }],
    }
    const refused = await app.request("/_ntwine/rpc/followUp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
    assert.equal(refused.status, 500)
    const body = await refused.json() as { error: string; kept?: boolean; peerRunning?: { peerName: string } }
    assert.deepEqual(body.peerRunning, { peerName: "Davids-MacBook-Pro" })
    assert.equal(body.kept, undefined, "refused peer claim must not open a failed delivery ledger entry")
    assert.equal(h.storage.getThreadQuestion("qst_store")?.state, "open", "refused peer claim must leave answers unsettled")
    assert.equal(ledger().length, 0)
    assert.equal(sent.length, 0)

    const confirmed = await app.request("/_ntwine/rpc/followUp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, forceTakeover: true }),
    })
    assert.equal(confirmed.status, 200)
    assert.deepEqual(claimCalls, [undefined, { forceTakeover: true }])
    assert.equal(h.storage.getThreadQuestion("qst_store")?.state, "answered")
    assert.equal(sent.length, 1)
    assert.ok(sent[0].text.includes("take over here"))
  } finally {
    h.storage.close()
  }
})
