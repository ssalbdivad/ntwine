import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { threadIdentityName } from "@ntwine/shared"
import type { RequestOrigin } from "./audit.ts"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import type { AppContext } from "./context.ts"
import { HOME_WORKSPACE_ID } from "./home-workspace.ts"
import { openNtwineDatabase } from "./ntwine-db.ts"
import { createPeerService, PeerRunningError, type PeerService } from "./peer-service.ts"
import { openPeerSyncStore } from "./peer-sync-store.ts"
import { cwdSlug } from "./project.ts"
import Database from "./sqlite.ts"
import { createStorage } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
import { createTailStateCache, encodeTailState, fenceMatches, measureFence, type TailStateCache } from "./tail-cache.ts"
import { stripMovedNote } from "./thread-move.ts"

// END-TO-END PEER THREAD SYNC TESTS:
// Two isolated machines (`mac` and `desktop`), each with its own HOME, its own clone of one shared git
// repo, its own Home workspace, its own Antigravity home, its own SQLite `ui.db` and `peer-sync.db`,
// talking through the real encrypted X25519/AES-256-GCM peer channel.

const root = realpathSync(mkdtempSync(join(tmpdir(), "ntwine-peer-sync-")))
after(() => rmSync(root, { recursive: true, force: true }))

const origin: RequestOrigin = { via: "direct", remote: "127.0.0.1", session: null, device: "test" }

type TelemetryOverride = {
  turn?: "in-flight" | "idle"
  permPrompt?: boolean
  pendingQuestion?: boolean
  subAgents?: Array<{ id: string; parentId?: string; state: string }>
  bgShells?: Array<{ id: string }>
}

type TestMachine = {
  name: string
  url: string
  home: string
  agyHome: string
  repoDir: string
  repoId: string
  repoStateDir: string
  homeStateDir: string
  repoCtx: AppContext
  repoTailCache: TailStateCache
  homeCtx: AppContext
  service: PeerService
  activeSlugs: Set<string>
  warmDaemons: Set<string>
  telemetryOverrides: Map<string, TelemetryOverride>
  interruptedSlugs: string[]
  retiredDaemons: string[]
  close: () => Promise<void>
}

function makeFakeAgyDb(dbPath: string, workspaceUri: string): void {
  mkdirSync(join(dbPath, ".."), { recursive: true })
  const db = new Database(dbPath)
  db.pragma("journal_mode = WAL")
  db.exec(`
    CREATE TABLE trajectory_metadata_blob (id INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE steps (id INTEGER PRIMARY KEY, data BLOB);
  `)
  // Valid protobuf message: field 1 (wire type 2 = length-delimited) containing workspaceUri.
  const uriBytes = Buffer.from(workspaceUri, "utf8")
  const proto = Buffer.concat([Buffer.from([0x0a, uriBytes.length]), uriBytes])
  db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES (1, ?)").run(proto)
  db.prepare("INSERT INTO steps (id, data) VALUES (1, ?)").run(Buffer.from("signed-step-untouched"))
  db.close()
}

function readFakeAgyWorkspaceUri(dbPath: string): string {
  const db = new Database(dbPath)
  try {
    const row = db.prepare<[], { data: Buffer }>("SELECT data FROM trajectory_metadata_blob WHERE id = 1").get()!
    const buf = Buffer.from(row.data)
    const len = buf[1]!
    return buf.subarray(2, 2 + len).toString("utf8")
  } finally {
    db.close()
  }
}

type StubContextInput = {
  id: string
  name: string
  dir: string
  workDir: string
  stateDir: string
  db: Database
  activeSlugs: Set<string>
  warmDaemons: Set<string>
  telemetryOverrides: Map<string, TelemetryOverride>
  interruptedSlugs: string[]
  retiredDaemons: string[]
}

function makeStubContext(input: StubContextInput): AppContext {
  const storage = createStorage(input.db, input.id)
  const tailCache = createTailStateCache(storage.scope)
  const slugBySessionId = (sessionId: string): string | undefined =>
    storage.scope
      .prepare<[string], { slug: string }>("SELECT slug FROM session WHERE project_id = @project_id AND session_id = ?")
      .get(sessionId)?.slug
  const ctx = {
    project: {
      id: input.id,
      name: input.name,
      label: input.name,
      dir: input.dir,
      workDir: input.workDir,
      stateDir: input.stateDir,
      cwdSlug: cwdSlug(input.workDir),
    },
    storage,
    tailCache,
    tailer: {
      get: (slug: string) => {
        const over = input.telemetryOverrides.get(slug)
        return {
          turn: over?.turn ?? (input.activeSlugs.has(slug) ? "in-flight" : "idle"),
          lastAssistantAt: "2026-11-30T10:00:00.000Z",
          permPrompt: over?.permPrompt ?? false,
          pendingQuestion: over?.pendingQuestion ?? false,
          subAgents: over?.subAgents ?? [],
          bgShells: over?.bgShells ?? [],
        }
      },
      nudge: () => {},
    },
    board: {
      refresh: () => {},
      rebuild: async () => {},
    },
    transcriptChange: {
      emit: () => {},
    },
    claudeBroker: {
      retireDaemon: ({ threadSlug, sessionId }: { threadSlug: string; sessionId: string }) => {
        input.activeSlugs.delete(threadSlug)
        input.warmDaemons.delete(threadSlug)
        input.retiredDaemons.push(`claude:${sessionId}`)
        return true
      },
      releaseSession: (threadSlug: string, sessionId: string) => {
        input.activeSlugs.delete(threadSlug)
        input.warmDaemons.delete(threadSlug)
        input.retiredDaemons.push(`claude-release:${sessionId}`)
        return true
      },
      isDaemonAlive: (sessionId: string) => {
        const slug = slugBySessionId(sessionId)
        return slug !== undefined && (input.activeSlugs.has(slug) || input.warmDaemons.has(slug))
      },
    },
    acpBridge: {
      isAgentAlive: (slug: string) => input.activeSlugs.has(slug) || input.warmDaemons.has(slug),
      interruptTurn: async (slug: string) => {
        const wasActive = input.activeSlugs.delete(slug)
        input.interruptedSlugs.push(`acp:${slug}`)
        return { interrupted: wasActive }
      },
      releaseSession: (slug: string, sessionId: string) => {
        input.activeSlugs.delete(slug)
        input.warmDaemons.delete(slug)
        input.retiredDaemons.push(`acp:${sessionId}`)
      },
      turnLiveness: (slug: string) => {
        const active = input.activeSlugs.has(slug)
        const warm = input.warmDaemons.has(slug)
        if (!active && !warm) return undefined
        return { sessionLive: true, turnActive: active, queued: 0 }
      },
    },
  }
  return ctx as never
}

function createSharedRemote(name: string): string {
  const bare = join(root, `${name}.git`)
  execFileSync("git", ["init", "--bare", bare], { stdio: "ignore" })
  return bare
}

function createMachine(
  name: string,
  url: string,
  remoteBare: string,
  services: Map<string, PeerService>,
  opts: { extraUnsharedRepo?: boolean } = {},
): TestMachine {
  const home = join(root, name)
  const agyHome = join(home, ".gemini", "antigravity-cli")
  const codexHome = join(home, ".codex")
  const repoDir = join(home, "ntwine-proj")
  const repoId = `${name}-proj-id`
  const repoStateDir = join(home, "state", "projects", repoId)
  const homeStateDir = join(home, "state", "projects", HOME_WORKSPACE_ID)
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(repoStateDir, { recursive: true })
  mkdirSync(homeStateDir, { recursive: true })
  mkdirSync(agyHome, { recursive: true })
  mkdirSync(codexHome, { recursive: true })

  execFileSync("git", ["init", repoDir], { stdio: "ignore" })
  execFileSync("git", ["remote", "add", "origin", remoteBare], { cwd: repoDir, stdio: "ignore" })

  const unsharedDir = join(home, "private-only")
  const unsharedId = `${name}-private-id`
  if (opts.extraUnsharedRepo) {
    mkdirSync(unsharedDir, { recursive: true })
    execFileSync("git", ["init", unsharedDir], { stdio: "ignore" })
    execFileSync("git", ["remote", "add", "origin", `https://github.com/example/${name}-only.git`], { cwd: unsharedDir, stdio: "ignore" })
  }

  const ntwineDb = openNtwineDatabase({ path: join(home, "state", "ui.db") })
  const activeSlugs = new Set<string>()
  const warmDaemons = new Set<string>()
  const telemetryOverrides = new Map<string, TelemetryOverride>()
  const interruptedSlugs: string[] = []
  const retiredDaemons: string[] = []
  const repoCtx = makeStubContext({
    id: repoId,
    name: "ntwine-proj",
    dir: repoDir,
    workDir: repoDir,
    stateDir: repoStateDir,
    db: ntwineDb.db,
    activeSlugs,
    warmDaemons,
    telemetryOverrides,
    interruptedSlugs,
    retiredDaemons,
  })
  const repoTailCache = createTailStateCache(repoCtx.storage.scope)
  const homeCtx = makeStubContext({
    id: HOME_WORKSPACE_ID,
    name: "Home",
    dir: homeStateDir,
    workDir: home,
    stateDir: homeStateDir,
    db: ntwineDb.db,
    activeSlugs,
    warmDaemons,
    telemetryOverrides,
    interruptedSlugs,
    retiredDaemons,
  })

  const loopFetch: typeof fetch = async (input, init) => {
    const targetUrl = String(input)
    const target = services.get(new URL(targetUrl).origin)
    if (!target) throw new TypeError("fetch failed")
    const body = Buffer.from(init?.body as Uint8Array)
    return target.handle(new Request(targetUrl, { method: init?.method, headers: init?.headers, body: new Uint8Array(body) }), origin)
  }

  const workspaces = [
    { id: repoId, path: repoDir, name: "ntwine-proj" },
    { id: HOME_WORKSPACE_ID, path: home, name: "Home" },
    ...(opts.extraUnsharedRepo ? [{ id: unsharedId, path: unsharedDir, name: "private-only" }] : []),
  ]
  const ctxById = new Map<string, AppContext>([
    [repoId, repoCtx],
    [HOME_WORKSPACE_ID, homeCtx],
  ])

  const svc = createPeerService({
    home,
    name,
    fetch: loopFetch,
    startListener: false,
    startSync: false,
    storePath: join(home, "state", "peers.json"),
    agyHome,
    codexHome,
    workspaces: () => workspaces,
    openProject: async (id) => ctxById.get(id),
  })
  services.set(url, svc)

  return {
    name,
    url,
    home,
    agyHome,
    repoDir,
    repoId,
    repoStateDir,
    homeStateDir,
    repoCtx,
    repoTailCache,
    homeCtx,
    service: svc,
    activeSlugs,
    warmDaemons,
    telemetryOverrides,
    interruptedSlugs,
    retiredDaemons,
    close: async () => {
      await svc.close()
      ntwineDb.close()
    },
  }
}

describe("opt-in full peer thread sync", () => {
  const services = new Map<string, PeerService>()
  const remoteBare = createSharedRemote("shared-repo")
  const mac = createMachine("mac", "http://mac.sync.test", remoteBare, services, { extraUnsharedRepo: true })
  const desktop = createMachine("desktop", "http://desktop.sync.test", remoteBare, services)
  after(async () => {
    await mac.close()
    await desktop.close()
  })

  const macId = mac.service.state().self.id
  const desktopId = desktop.service.state().self.id

  it("requires mutual opt-in before syncing any threads", async () => {
    const { code } = mac.service.mintPairCode()
    await desktop.service.join(mac.url, code)
    mac.service.setAddress(desktopId, desktop.url)

    // Seed one Claude thread on Mac before opting in.
    const sid = "11111111-1111-4111-8111-111111111111"
    mac.repoCtx.storage.upsertSession({
      slug: "claude-sync-1",
      session_id: sid,
      thread_name: threadIdentityName("claude-sync-1"),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 1,
      exited: 0,
      archived: 0,
      rested_at: "2026-11-30T10:05:00.000Z",
      title_auto: 0,
      title: "Build full peer sync",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend("claude-sync-1", "claude")
    mac.repoCtx.storage.setClaudeRuntime("claude-sync-1", "broker")
    const macBucket = join(mac.home, ".claude", "projects", cwdSlug(mac.repoDir))
    mkdirSync(join(macBucket, sid, "tool-results"), { recursive: true })
    const attachDir = join(mac.repoStateDir, "attachments")
    mkdirSync(attachDir, { recursive: true })
    writeFileSync(join(attachDir, "shot.png"), Buffer.from("fake-png-bytes"))
    const scratchDir = join(mac.repoDir, ".ntwine", "threads", sid)
    mkdirSync(scratchDir, { recursive: true })
    writeFileSync(join(scratchDir, "notes.md"), "Sync design notes\n")
    writeFileSync(join(macBucket, sid, "tool-results", "out-1.txt"), "big tool output\n")

    const transcriptPath = join(macBucket, `${sid}.jsonl`)
    const padding = "x".repeat(4000)
    const lines = [
      JSON.stringify({ type: "user", cwd: mac.repoDir, message: { content: `Look at ${join(attachDir, "shot.png")} and ${join(macBucket, sid, "tool-results", "out-1.txt")}` } }),
      JSON.stringify({ type: "assistant", cwd: mac.repoDir, message: { content: [{ type: "thinking", thinking: `Keep ${mac.home} untouched`, signature: "sig-1" }, { type: "text", text: `Done ${padding}` }] } }),
    ].join("\n") + "\n"
    writeFileSync(transcriptPath, lines)

    // Seed warm tail_state cache at EOF on Mac.
    const fence = measureFence(transcriptPath, statSync(transcriptPath).size)!
    mac.repoTailCache.put([{
      slug: "claude-sync-1",
      sessionId: sid,
      nativeSessionId: sid,
      runtimeGeneration: 0,
      path: transcriptPath,
      ...fence,
      state: encodeTailState({ offset: fence.offset, cwd: mac.repoDir, turn: "idle", lastAssistant: "Done" }),
    }])

    // Add a thread_link with a local file path to verify path relocation + canonical rowHash.
    mac.repoCtx.storage.upsertThreadLink({
      id: "lnk_design",
      slug: "claude-sync-1",
      label: "Design",
      kind: "file",
      target: join(mac.repoDir, "README.md"),
      createdAtMs: Date.now(),
    })

    // Only Mac enables sync; Desktop has NOT opted in yet.
    mac.service.setSync(desktopId, true)
    const waiting = await mac.service.syncNow(desktopId)
    assert.equal(waiting.state, "waiting-for-peer")
    assert.equal(waiting.peerEnabled, false)
    assert.equal(desktop.repoCtx.storage.getSession("claude-sync-1"), undefined)
  })

  it("syncs Claude, Antigravity, Home, and held threads bidirectionally with warm tail_state seeding and zero ping-pong", async () => {
    // Seed an Antigravity thread on Desktop (WAL SQLite DB + brain + ACP JSONL).
    const agySid = "22222222-2222-4222-8222-222222222222"
    const agyConvId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    desktop.repoCtx.storage.upsertSession({
      slug: "agy-sync-1",
      session_id: agySid,
      thread_name: threadIdentityName("agy-sync-1"),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: "2026-11-30T10:05:00.000Z",
      title_auto: 0,
      title: "Antigravity sync test",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    desktop.repoCtx.storage.setBackend("agy-sync-1", "acp")
    desktop.repoCtx.storage.setAcpAgent("agy-sync-1", "antigravity")
    desktop.repoCtx.storage.setAgentSession("agy-sync-1", agyConvId)
    mkdirSync(join(desktop.repoStateDir, "acp"), { recursive: true })
    writeFileSync(
      join(desktop.repoStateDir, "acp", `${agySid}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: desktop.repoDir, text: "hello from desktop" })}\n`,
    )
    makeFakeAgyDb(join(desktop.agyHome, "conversations", `${agyConvId}.db`), `file://${desktop.repoDir}`)
    mkdirSync(join(desktop.agyHome, "annotations"), { recursive: true })
    writeFileSync(join(desktop.agyHome, "annotations", `${agyConvId}.pbtxt`), "note: ok\n")
    mkdirSync(join(desktop.agyHome, "brain", agyConvId), { recursive: true })
    writeFileSync(join(desktop.agyHome, "brain", agyConvId, "plan.md"), "# Plan\n")

    // Seed a Home workspace held/to-do thread on Mac.
    const homeSid = "33333333-3333-4333-8333-333333333333"
    mac.homeCtx.storage.upsertSession({
      slug: "home-todo-1",
      session_id: homeSid,
      thread_name: threadIdentityName("home-todo-1"),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: null,
      title_auto: 0,
      title: "Home to-do item",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
      lazy_prompt: "Check desk speakers",
      held_by: "lazy",
    })
    mac.homeCtx.storage.setBackend("home-todo-1", "claude")
    mac.homeCtx.storage.setClaudeRuntime("home-todo-1", "broker")

    // Desktop opts in now too!
    desktop.service.setSync(macId, true)
    const first = await mac.service.syncNow(desktopId)
    assert.equal(first.state, "synced", `unexpected error: ${first.lastError}`)
    assert.equal(first.peerEnabled, true)
    assert.ok((first.transferredBytes ?? 0) > 0)

    // 1. Mac's Claude thread arrived on Desktop with relocated paths, attachments, scratch, and warm tail_state!
    const deskClaude = desktop.repoCtx.storage.getSession("claude-sync-1")
    assert.ok(deskClaude)
    assert.equal(deskClaude.title, "Build full peer sync")
    const deskBucket = join(desktop.home, ".claude", "projects", cwdSlug(desktop.repoDir))
    const deskTranscript = join(deskBucket, "11111111-1111-4111-8111-111111111111.jsonl")
    const deskText = readFileSync(deskTranscript, "utf8")
    assert.ok(deskText.includes(`"cwd":"${desktop.repoDir}"`))
    assert.ok(deskText.includes(join(desktop.repoStateDir, "attachments", "shot.png")))
    assert.ok(deskText.includes(join(deskBucket, "11111111-1111-4111-8111-111111111111", "tool-results", "out-1.txt")))
    // Thinking block must stay byte-identical (signature preservation).
    assert.ok(deskText.includes(`Keep ${mac.home} untouched`))
    assert.equal(readFileSync(join(desktop.repoDir, ".ntwine", "threads", "11111111-1111-4111-8111-111111111111", "notes.md"), "utf8"), "Sync design notes\n")
    assert.equal(readFileSync(join(desktop.repoStateDir, "attachments", "shot.png"), "utf8"), "fake-png-bytes")
    const deskLinks = desktop.repoCtx.storage.listThreadLinks("claude-sync-1")
    assert.equal(deskLinks[0]?.target, join(desktop.repoDir, "README.md"))

    // Verify warm tail_state cache was seeded and validates against Desktop's relocated file fence!
    const seededTail = desktop.repoTailCache.load().get("claude-sync-1")
    assert.ok(seededTail, "tail_state should be seeded on destination")
    assert.equal(seededTail.path, deskTranscript)
    const liveFence = measureFence(deskTranscript, seededTail.offset)!
    assert.ok(fenceMatches(seededTail, liveFence), "seeded tail_state fence must match destination file")
    assert.ok(seededTail.state.includes(desktop.repoDir))

    // 2. Desktop's Antigravity thread arrived on Mac with relocated protobuf workspace URI & brain!
    const macAgy = mac.repoCtx.storage.getSession("agy-sync-1")
    assert.ok(macAgy)
    assert.equal(macAgy.agent_session_id, agyConvId)
    const macAgyDb = join(mac.agyHome, "conversations", `${agyConvId}.db`)
    assert.equal(readFakeAgyWorkspaceUri(macAgyDb), `file://${mac.repoDir}`)
    assert.equal(readFileSync(join(mac.agyHome, "brain", agyConvId, "plan.md"), "utf8"), "# Plan\n")

    // 3. Mac's Home held/to-do thread arrived on Desktop!
    const deskHomeTodo = desktop.homeCtx.storage.getSession("home-todo-1")
    assert.ok(deskHomeTodo)
    assert.equal(deskHomeTodo.lazy_prompt, "Check desk speakers")
    assert.equal(deskHomeTodo.held_by, "lazy")

    // 4. Zero ping-pong: immediate second sync transfers ZERO bytes!
    const second = await mac.service.syncNow(desktopId)
    assert.equal(second.state, "synced")
    assert.equal(second.transferredBytes, 0)
  })

  it("transfers only appended JSONL bytes when a transcript grows, and 0 file bytes for metadata-only edits", async () => {
    const sid = "11111111-1111-4111-8111-111111111111"
    const macTranscript = join(mac.home, ".claude", "projects", cwdSlug(mac.repoDir), `${sid}.jsonl`)
    const deskTranscript = join(desktop.home, ".claude", "projects", cwdSlug(desktop.repoDir), `${sid}.jsonl`)
    const inoBefore = statSync(deskTranscript).ino

    // Append one new turn line on Mac (a small delta vs the existing 4 KB transcript + attachments).
    const appendedLine = `${JSON.stringify({ type: "assistant", cwd: mac.repoDir, message: { content: [{ type: "text", text: "incremental-append-check" }] } })}\n`
    writeFileSync(macTranscript, readFileSync(macTranscript, "utf8") + appendedLine)

    const deltaSync = await mac.service.syncNow(desktopId)
    assert.equal(deltaSync.state, "synced")
    // Delta bundle (gzipped manifest + ~120B line) is tiny compared to the 4KB+ full transcript!
    assert.ok((deltaSync.transferredBytes ?? 0) > 0 && (deltaSync.transferredBytes ?? 999999) < 2500, `expected small delta, got ${deltaSync.transferredBytes}`)
    assert.equal(statSync(deskTranscript).ino, inoBefore, "append should preserve destination inode for incremental tailer reads")
    assert.ok(readFileSync(deskTranscript, "utf8").includes("incremental-append-check"))
    assert.ok(readFileSync(deskTranscript, "utf8").includes(`"cwd":"${desktop.repoDir}"`))

    // Converges immediately to 0 bytes again.
    const quiet = await mac.service.syncNow(desktopId)
    assert.equal(quiet.transferredBytes, 0)

    // Metadata-only update on Desktop (pin + mark read): syncs back to Mac with 0 file bytes!
    const futurePin = new Date(Date.now() + 60_000).toISOString()
    desktop.repoCtx.storage.setPinnedAt("claude-sync-1", futurePin)
    desktop.repoCtx.storage.setInteractedAt("claude-sync-1", futurePin)
    const metaSync = await mac.service.syncNow(desktopId)
    assert.equal(metaSync.state, "synced")
    assert.ok((metaSync.transferredBytes ?? 0) > 0 && (metaSync.transferredBytes ?? 999999) < 1500)
    assert.equal(mac.repoCtx.storage.getSession("claude-sync-1")?.pinned_at, futurePin)

    // Converges to 0 bytes again.
    assert.equal((await mac.service.syncNow(desktopId)).transferredBytes, 0)
  })

  it("refuses claimForRun with PeerRunningError while actively running, and claims with a path note once resting", async () => {
    const macRow = mac.repoCtx.storage.getSession("agy-sync-1")!
    // Mark agy-sync-1 actively running on Desktop (its owner).
    desktop.activeSlugs.add("agy-sync-1")
    await assert.rejects(
      mac.service.claimForRun(mac.repoCtx, macRow),
      (err: unknown) => err instanceof PeerRunningError && err.peerRunning.peerName === "desktop",
    )

    // Once Desktop rests, Mac claims ownership cleanly and gets a one-time stripped path note.
    desktop.activeSlugs.delete("agy-sync-1")
    const claim = await mac.service.claimForRun(mac.repoCtx, macRow)
    assert.ok(claim.note, "switching machines should produce a one-time path-mapping note")
    assert.ok(claim.note.includes(desktop.repoDir) && claim.note.includes(mac.repoDir))
    assert.equal(stripMovedNote(`${claim.note}\n\nContinue`), "Continue")

    // Second claim on Mac is a zero-note local no-op.
    const secondClaim = await mac.service.claimForRun(mac.repoCtx, macRow)
    assert.equal(secondClaim.note, undefined)
  })

  it("propagates deletions via tombstones while protecting locally active threads", async () => {
    // Delete home-todo-1 on Mac and sync → Desktop forgets it too.
    mac.homeCtx.storage.forgetSession("home-todo-1")
    const afterDelete = await mac.service.syncNow(desktopId)
    assert.equal(afterDelete.state, "synced")
    assert.equal(desktop.homeCtx.storage.getSession("home-todo-1"), undefined)
    assert.ok(desktop.homeCtx.storage.forgottenIds().has("33333333-3333-4333-8333-333333333333"))

    // An active thread on Desktop is protected from remote tombstones.
    desktop.activeSlugs.add("claude-sync-1")
    mac.repoCtx.storage.forgetSession("claude-sync-1")
    await mac.service.syncNow(desktopId)
    assert.ok(desktop.repoCtx.storage.getSession("claude-sync-1"), "active thread on desktop must not be deleted by tombstone")
    desktop.activeSlugs.delete("claude-sync-1")
  })

  it("syncs Codex rollouts with relocated cwd and detached app-server binding, and self-heals append mismatch", async () => {
    const codexSid = "44444444-4444-4444-8444-444444444444"
    const codexNative = "55555555-5555-4555-8555-555555555555"
    mac.repoCtx.storage.upsertSession({
      slug: "codex-sync-1",
      session_id: codexSid,
      thread_name: threadIdentityName("codex-sync-1"),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: "2026-11-30T10:05:00.000Z",
      title_auto: 0,
      title: "Codex sync test",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend("codex-sync-1", "codex")
    mac.repoCtx.storage.setCodexRuntime("codex-sync-1", "app-server")
    mac.repoCtx.storage.setAgentSession("codex-sync-1", codexNative)

    const rolloutRel = `2026/11/30/rollout-2026-11-30T10-00-00-${codexNative}.jsonl`
    const macRollout = join(mac.home, ".codex", "sessions", rolloutRel)
    mkdirSync(join(macRollout, ".."), { recursive: true })
    writeFileSync(
      macRollout,
      `${JSON.stringify({ type: "session_meta", payload: { id: codexNative, cwd: mac.repoDir } })}\n`,
    )

    const synced = await mac.service.syncNow(desktopId)
    assert.equal(synced.state, "synced")
    const deskCodex = desktop.repoCtx.storage.getSession("codex-sync-1")
    assert.ok(deskCodex)
    const deskRollout = join(desktop.home, ".codex", "sessions", rolloutRel)
    assert.ok(existsSync(deskRollout))
    assert.ok(readFileSync(deskRollout, "utf8").includes(`"cwd":"${desktop.repoDir}"`))

    // Verify detached app-server binding exists on Desktop at Desktop's checkout.
    const binding = desktop.repoCtx.storage.db
      .prepare<[string, string], { cwd: string; state: string }>(
        "SELECT cwd, state FROM codex_app_server_session WHERE project_id = ? AND thread_slug = ?",
      )
      .get(desktop.repoId, "codex-sync-1")
    assert.deepEqual(binding, { cwd: desktop.repoDir, state: "detached" })

    // Self-healing append fallback: delete Desktop's rollout out-of-band, append on Mac, sync heals cleanly!
    rmSync(deskRollout, { force: true })
    writeFileSync(
      macRollout,
      readFileSync(macRollout, "utf8") +
        `${JSON.stringify({ type: "turn_context", payload: { cwd: mac.repoDir } })}\n`,
    )
    const healed = await mac.service.syncNow(desktopId)
    assert.equal(healed.state, "synced")
    assert.ok(existsSync(deskRollout))
    const healedText = readFileSync(deskRollout, "utf8")
    assert.ok(healedText.includes("session_meta") && healedText.includes("turn_context"))
  })

  it("allows offline claimForRun when the previous owner machine is unreachable", async () => {
    const deskRow = desktop.repoCtx.storage.getSession("codex-sync-1")!
    // Take Mac offline in loopFetch map.
    services.delete(mac.url)
    try {
      const claim = await desktop.service.claimForRun(desktop.repoCtx, deskRow)
      assert.ok(claim.note, "offline claim should still carry the one-time path-mapping note")
      assert.ok(claim.note.includes(mac.repoDir) && claim.note.includes(desktop.repoDir))
    } finally {
      services.set(mac.url, mac.service)
    }
  })

  it("never rolls back or deletes an Antigravity conversation DB after an active mid-turn sync", async () => {
    const sid = "66666666-6666-4666-8666-666666666666"
    const agyId = "77777777-7777-4777-8777-777777777777"
    const slug = "agy-active-midturn"

    mac.repoCtx.storage.upsertSession({
      slug,
      session_id: sid,
      thread_name: threadIdentityName(slug),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: null,
      title_auto: 0,
      title: "Active agy mid-turn sync",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend(slug, "acp")
    mac.repoCtx.storage.setAcpAgent(slug, "antigravity")
    mac.repoCtx.storage.setAgentSession(slug, agyId)

    const macAcpPath = join(mac.repoStateDir, "acp", `${sid}.jsonl`)
    mkdirSync(join(macAcpPath, ".."), { recursive: true })
    writeFileSync(
      macAcpPath,
      `${JSON.stringify({ kind: "acp-session", at: "2026-11-30T10:00:00.000Z", acpSessionId: agyId, cwd: mac.repoDir })}\n` +
        `${JSON.stringify({ kind: "turn-start", at: "2026-11-30T10:00:01.000Z" })}\n`,
    )
    const macAgyDb = join(mac.agyHome, "conversations", `${agyId}.db`)
    makeFakeAgyDb(macAgyDb, `file://${mac.repoDir}`)

    // 1. Thread is active on Mac: sync pushes a partialActive snapshot (omitting the live .db) to Desktop.
    mac.activeSlugs.add(slug)
    const midTurn = await mac.service.syncNow(desktopId)
    assert.equal(midTurn.state, "synced")
    const deskAgyDb = join(desktop.agyHome, "conversations", `${agyId}.db`)
    assert.ok(!existsSync(deskAgyDb), "active mid-turn sync must omit the live conversation DB")

    // 2. Turn finishes on Mac (append assistant response to transcript and set rested_at).
    mac.activeSlugs.delete(slug)
    writeFileSync(
      macAcpPath,
      readFileSync(macAcpPath, "utf8") +
        `${JSON.stringify({ kind: "assistant-text", at: "2026-11-30T10:00:05.000Z", text: "Completed answer", final: true })}\n`,
    )
    mac.repoCtx.storage.setRestedAt(slug, "2026-11-30T10:00:05.000Z")

    // 3. Even if Desktop's replica files had a newer mtime than Mac's, Mac owns the thread and must
    //    push its complete copy (including conversations/<id>.db) rather than pulling Desktop's partial copy.
    const retiredBefore = mac.retiredDaemons.length
    const afterRest = await mac.service.syncNow(desktopId)
    assert.equal(afterRest.state, "synced")
    assert.ok(existsSync(macAgyDb), "owner conversation DB must never be deleted by sync")
    assert.ok(existsSync(deskAgyDb), "replica must receive the full conversation DB once owner rests")
    assert.equal(readFakeAgyWorkspaceUri(deskAgyDb), `file://${desktop.repoDir}`)
    assert.ok(readFileSync(macAcpPath, "utf8").includes("Completed answer"), "owner transcript must not be rolled back")
    assert.equal(mac.retiredDaemons.length, retiredBefore, "owner daemon must not be retired by a sync rollback")

    // 4. Desktop initiating sync immediately afterward must also converge with 0 bytes transferred.
    const fromDesk = await desktop.service.syncNow(macId)
    assert.equal(fromDesk.state, "synced")
    assert.equal(fromDesk.transferredBytes, 0)
    assert.ok(existsSync(macAgyDb), "owner conversation DB must stay intact when replica initiates sync")
  })

  it("converges monotonic read state and cross-OS brain attachment citations without looping", async () => {
    const sid = "88888888-8888-4888-8888-888888888888"
    const agyId = "99999999-9999-4999-8999-999999999999"
    const slug = "agy-attach-read-converge"
    const attachName = "1795892323834-0d87aee3-image.png"

    mac.repoCtx.storage.upsertSession({
      slug,
      session_id: sid,
      thread_name: threadIdentityName(slug),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: "2026-11-30T10:02:00.000Z",
      unread: 0,
      exited: 1,
      archived: 0,
      rested_at: "2026-11-30T10:01:00.000Z",
      title_auto: 0,
      title: "Attachment and read convergence",
      state: "open",
      meta: null,
      seen_at: "2026-11-30T10:02:00.000Z",
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend(slug, "acp")
    mac.repoCtx.storage.setAcpAgent(slug, "antigravity")
    mac.repoCtx.storage.setAgentSession(slug, agyId)

    const macAcpPath = join(mac.repoStateDir, "acp", `${sid}.jsonl`)
    mkdirSync(join(macAcpPath, ".."), { recursive: true })
    writeFileSync(
      macAcpPath,
      `${JSON.stringify({ kind: "acp-session", at: "2026-11-30T10:00:00.000Z", acpSessionId: agyId, cwd: mac.repoDir })}\n`,
    )
    const macAgyDb = join(mac.agyHome, "conversations", `${agyId}.db`)
    makeFakeAgyDb(macAgyDb, `file://${mac.repoDir}`)
    const macBrainLog = join(mac.agyHome, "brain", agyId, ".system_generated", "logs", "transcript.jsonl")
    mkdirSync(join(macBrainLog, ".."), { recursive: true })
    writeFileSync(
      macBrainLog,
      `${JSON.stringify({ content: `See ${join(mac.repoStateDir, "attachments", attachName)}` })}\n`,
    )
    const macAttach = join(mac.repoStateDir, "attachments", attachName)
    mkdirSync(join(macAttach, ".."), { recursive: true })
    writeFileSync(macAttach, Buffer.from("fake-png-bytes"))

    const first = await mac.service.syncNow(desktopId)
    assert.equal(first.state, "synced")
    assert.ok(existsSync(join(desktop.repoStateDir, "attachments", attachName)))

    // Simulate divergent read progress (Desktop has seen_at null and unread 1 while interacted_at is newer
    // so both tie on metaUpdatedMs): one sync must propagate the merged read state so the next transfers 0 bytes.
    desktop.repoCtx.storage.db
      .prepare("UPDATE session SET seen_at = NULL, last_read_at = NULL, unread = 1, interacted_at = ? WHERE project_id = ? AND slug = ?")
      .run("2026-11-30T10:05:00.000Z", desktop.repoId, slug)
    mac.repoCtx.storage.db
      .prepare("UPDATE session SET interacted_at = ? WHERE project_id = ? AND slug = ?")
      .run("2026-11-30T10:05:00.000Z", mac.repoId, slug)

    const reconcile = await mac.service.syncNow(desktopId)
    assert.equal(reconcile.state, "synced")
    const deskAfter = desktop.repoCtx.storage.getSession(slug)!
    assert.equal(deskAfter.seen_at, "2026-11-30T10:02:00.000Z")
    assert.equal(deskAfter.unread, 0)

    const steadyMac = await mac.service.syncNow(desktopId)
    assert.equal(steadyMac.state, "synced")
    assert.equal(steadyMac.transferredBytes, 0, "second sync after convergence must transfer 0 bytes")
    const steadyDesk = await desktop.service.syncNow(macId)
    assert.equal(steadyDesk.state, "synced")
    assert.equal(steadyDesk.transferredBytes, 0, "peer-initiated sync after convergence must transfer 0 bytes")
  })

  it("preserves parent's remote spinoff row and watch when the remote child syncs back in the same project", async () => {
    const parentSlug = "handoff-parent"
    const parentSid = "aaaaaaaa-1111-4111-8111-111111111111"
    const childSlug = "handoff-remote-child"
    const childSid = "bbbbbbbb-2222-4222-8222-222222222222"
    const spinoffId = "spn_remote_sync_01"
    const createdAtMs = Date.parse("2026-11-30T11:00:00.000Z")

    // 1. Mac owns the parent thread and records a remote spinoff dispatched to Desktop in the same project.
    mac.repoCtx.storage.upsertSession({
      slug: parentSlug,
      session_id: parentSid,
      thread_name: threadIdentityName(parentSlug),
      spawned_at: "2026-11-30T10:50:00.000Z",
      last_read_at: "2026-11-30T10:55:00.000Z",
      unread: 0,
      exited: 1,
      archived: 0,
      rested_at: "2026-11-30T10:55:00.000Z",
      title_auto: 0,
      title: "Handoff parent",
      state: "open",
      meta: null,
      seen_at: "2026-11-30T10:55:00.000Z",
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend(parentSlug, "claude")
    mac.repoCtx.storage.setClaudeRuntime(parentSlug, "broker")
    const macBucket = join(mac.home, ".claude", "projects", cwdSlug(mac.repoDir))
    mkdirSync(macBucket, { recursive: true })
    writeFileSync(
      join(macBucket, `${parentSid}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: mac.repoDir, timestamp: "2026-11-30T10:50:00.000Z", message: { role: "user", content: "Parent task" } })}\n`,
    )
    mac.repoCtx.storage.insertRemoteSpinoff({
      id: spinoffId,
      parentSlug,
      instructions: "Run Linux build on desktop",
      createdAtMs,
      childSlug,
      peerId: desktopId,
      peerName: "desktop",
      remoteProject: "ntwine-proj",
      remoteHandle: childSlug,
      waiting: true,
    })

    // 2. Desktop has the spawned remote child in the same project, with no thread_spinoff rows of its own.
    desktop.repoCtx.storage.upsertSession({
      slug: childSlug,
      session_id: childSid,
      thread_name: threadIdentityName(childSlug),
      spawned_at: "2026-11-30T11:00:01.000Z",
      last_read_at: null,
      unread: 0,
      exited: 1,
      archived: 0,
      rested_at: "2026-11-30T11:00:05.000Z",
      title_auto: 0,
      title: "Remote child build",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    desktop.repoCtx.storage.setBackend(childSlug, "claude")
    desktop.repoCtx.storage.setClaudeRuntime(childSlug, "broker")
    const deskBucket = join(desktop.home, ".claude", "projects", cwdSlug(desktop.repoDir))
    mkdirSync(deskBucket, { recursive: true })
    writeFileSync(
      join(deskBucket, `${childSid}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: desktop.repoDir, timestamp: "2026-11-30T11:00:01.000Z", message: { role: "user", content: "Remote child task" } })}\n`,
    )

    // 3. Peer sync pulls `handoff-remote-child` onto Mac and pushes `handoff-parent` onto Desktop.
    const first = await mac.service.syncNow(desktopId)
    assert.equal(first.state, "synced")
    assert.ok(mac.repoCtx.storage.getSession(childSlug), "remote child synced onto Mac")

    const macSpinoff = mac.repoCtx.storage.getSpinoff(spinoffId)
    assert.ok(macSpinoff, "parent's remote spinoff row must survive when the remote child syncs back")
    assert.equal(macSpinoff.parent_slug, parentSlug)
    assert.equal(macSpinoff.child_slug, childSlug)
    assert.equal(macSpinoff.peer_id, desktopId)
    assert.equal(macSpinoff.remote_waiting, 1, "owner machine keeps remote_waiting armed")

    const deskSpinoff = desktop.repoCtx.storage.getSpinoff(spinoffId)
    assert.ok(deskSpinoff, "parent's remote spinoff row synced onto Desktop")
    assert.equal(deskSpinoff.remote_waiting, 0, "replica never arms remote_waiting")

    // 4. Subsequent syncs from both directions must converge to 0 bytes (remote child's rowHash must not
    //    include the parent's remote spinoff row, and local remote_checked_at polling must not churn rowHash).
    mac.repoCtx.storage.updateRemoteSpinoff(spinoffId, { remoteCheckedAt: createdAtMs + 30_000 })
    const steadyMac = await mac.service.syncNow(desktopId)
    assert.equal(steadyMac.state, "synced")
    assert.equal(steadyMac.transferredBytes, 0, "Mac sync must converge to 0 bytes")
    const steadyDesk = await desktop.service.syncNow(macId)
    assert.equal(steadyDesk.state, "synced")
    assert.equal(steadyDesk.transferredBytes, 0, "Desktop sync must converge to 0 bytes")

    // 5. Reading the parent thread on Desktop triggers a metadata-only sync back to Mac; Mac must adopt the
    //    newer read timestamp without disarming `remote_waiting` or dropping its remote spinoff row.
    const readLater = "2026-11-30T11:05:00.000Z"
    desktop.repoCtx.storage.db
      .prepare("UPDATE session SET seen_at = ?, last_read_at = ? WHERE project_id = ? AND slug = ?")
      .run(readLater, readLater, desktop.repoId, parentSlug)
    const metaSync = await mac.service.syncNow(desktopId)
    assert.equal(metaSync.state, "synced")
    assert.equal(mac.repoCtx.storage.getSession(parentSlug)?.seen_at, readLater)
    assert.equal(mac.repoCtx.storage.getSpinoff(spinoffId)?.remote_waiting, 1, "metadata sync from replica must not disarm remote_waiting")
    assert.equal((await mac.service.syncNow(desktopId)).transferredBytes, 0)

    // 6. Reverse push direction: Mac dispatches a second remote spinoff while Desktop records a newer
    //    read timestamp, then Desktop initiates sync and pushes metadata to Mac. Mac preserves the new
    //    spinoff (`mergedAhead`), Desktop pulls the merged metadata back in the same cycle, and both
    //    sides immediately converge to 0 bytes.
    const secondSpinoffId = "spn_remote_sync_02"
    mac.repoCtx.storage.insertRemoteSpinoff({
      id: secondSpinoffId,
      parentSlug,
      instructions: "Second handoff on desktop",
      createdAtMs: Date.parse("2026-11-30T11:06:00.000Z"),
      childSlug: "handoff-remote-child-2",
      peerId: desktopId,
      peerName: "desktop",
      remoteProject: "ntwine-proj",
      remoteHandle: "handoff-remote-child-2",
      waiting: true,
    })
    const readEvenLater = "2026-11-30T11:07:00.000Z"
    desktop.repoCtx.storage.db
      .prepare("UPDATE session SET seen_at = ?, last_read_at = ? WHERE project_id = ? AND slug = ?")
      .run(readEvenLater, readEvenLater, desktop.repoId, parentSlug)
    const deskPushSync = await desktop.service.syncNow(macId)
    assert.equal(deskPushSync.state, "synced")
    assert.equal(mac.repoCtx.storage.getSession(parentSlug)?.seen_at, readEvenLater)
    assert.equal(mac.repoCtx.storage.getSpinoff(secondSpinoffId)?.remote_waiting, 1, "push from replica must preserve newly dispatched remote spinoff")
    assert.ok(desktop.repoCtx.storage.getSpinoff(secondSpinoffId), "pushing replica must receive merged remote spinoff back in the same cycle")
    assert.equal((await desktop.service.syncNow(macId)).transferredBytes, 0, "follow-up desktop sync must converge to 0 bytes")
    assert.equal((await mac.service.syncNow(desktopId)).transferredBytes, 0, "follow-up mac sync must converge to 0 bytes")
  })

  it("takes over immediately when the peer thread is stalled, idle-open, or waiting on human input, and interrupts on forceTakeover", async () => {
    const slug = "agy-takeover-cases"
    const sid = "dfdfdfdf-dfdf-4dfd-8dfd-dfdfdfdfdfdf"
    const agyId = "efefefef-efef-4efe-8efe-efefefefefef"

    desktop.repoCtx.storage.upsertSession({
      slug,
      session_id: sid,
      thread_name: threadIdentityName(slug),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: "2026-11-30T10:05:00.000Z",
      title_auto: 0,
      title: "Takeover cases",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    desktop.repoCtx.storage.setBackend(slug, "acp")
    desktop.repoCtx.storage.setAcpAgent(slug, "antigravity")
    desktop.repoCtx.storage.setAgentSession(slug, agyId)
    const deskAcpPath = join(desktop.repoStateDir, "acp", `${sid}.jsonl`)
    mkdirSync(join(deskAcpPath, ".."), { recursive: true })
    writeFileSync(
      deskAcpPath,
      `${JSON.stringify({ kind: "acp-session", at: "2026-11-30T10:00:00.000Z", acpSessionId: agyId, cwd: desktop.repoDir })}\n`,
    )
    makeFakeAgyDb(join(desktop.agyHome, "conversations", `${agyId}.db`), `file://${desktop.repoDir}`)

    assert.equal((await mac.service.syncNow(desktopId)).state, "synced")
    const macRow = mac.repoCtx.storage.getSession(slug)!
    const deskRow = desktop.repoCtx.storage.getSession(slug)!

    // 1. Stalled on Desktop (transcript ended mid-turn, daemon is dead): Mac takes over immediately!
    desktop.telemetryOverrides.set(slug, { turn: "in-flight" })
    await mac.service.claimForRun(mac.repoCtx, macRow)
    desktop.telemetryOverrides.delete(slug)

    // Hand ownership back to Desktop.
    await desktop.service.claimForRun(desktop.repoCtx, deskRow)

    // 2. Idle warm daemon open on Desktop (daemon alive, no active turn): Mac takes over immediately and retires it.
    desktop.warmDaemons.add(slug)
    const retiredBeforeWarm = desktop.retiredDaemons.length
    await mac.service.claimForRun(mac.repoCtx, macRow)
    assert.ok(desktop.retiredDaemons.length > retiredBeforeWarm, "idle warm daemon on peer should be retired on takeover")
    assert.equal(desktop.warmDaemons.has(slug), false)

    // Hand ownership back to Desktop.
    await desktop.service.claimForRun(desktop.repoCtx, deskRow)

    // 3. Waiting on human permission prompt (daemon alive, turn paused for human): Mac takes over immediately
    //    and releases the ACP session directly without waiting on interruptTurn.
    desktop.activeSlugs.add(slug)
    desktop.telemetryOverrides.set(slug, { turn: "in-flight", permPrompt: true })
    const interruptsBeforeWaiting = desktop.interruptedSlugs.length
    await mac.service.claimForRun(mac.repoCtx, macRow)
    assert.equal(desktop.interruptedSlugs.length, interruptsBeforeWaiting, "waiting-on-permission ACP takeover must skip interruptTurn and release directly")
    assert.equal(desktop.activeSlugs.has(slug), false, "parked daemon waiting on approval should be released on takeover")
    desktop.telemetryOverrides.delete(slug)

    // Hand ownership back to Desktop.
    await desktop.service.claimForRun(desktop.repoCtx, deskRow)

    // 4. Actively running on Desktop: plain claimForRun refuses with PeerRunningError, and forceTakeover
    //    interrupts the running turn, releases the daemon, and pulls newly appended transcript bytes.
    desktop.activeSlugs.add(slug)
    writeFileSync(
      deskAcpPath,
      readFileSync(deskAcpPath, "utf8") +
        `${JSON.stringify({ kind: "assistant-text", at: "2026-11-30T10:10:00.000Z", text: "partial-before-interrupt", final: false })}\n`,
    )
    await assert.rejects(
      mac.service.claimForRun(mac.repoCtx, macRow),
      (err: unknown) => err instanceof PeerRunningError && err.peerRunning.peerName === "desktop",
    )
    assert.equal(desktop.activeSlugs.has(slug), true, "refused claim must not disturb the running agent")

    const interruptsBefore = desktop.interruptedSlugs.length
    await mac.service.claimForRun(mac.repoCtx, macRow, { forceTakeover: true })
    assert.equal(desktop.interruptedSlugs.length, interruptsBefore + 1, "forceTakeover must interrupt the active ACP turn")
    assert.equal(desktop.activeSlugs.has(slug), false, "forceTakeover must stop the peer daemon")
    const macAcpPath = join(mac.repoStateDir, "acp", `${sid}.jsonl`)
    assert.ok(readFileSync(macAcpPath, "utf8").includes("partial-before-interrupt"), "forceTakeover must pull latest transcript bytes from peer")

    // 5. Claude broker thread with dead daemon (stalled) takes over immediately; live daemon with
    //    active sub-agent still requires forceTakeover even when waiting on a question.
    const claudeSlug = "claude-takeover-cases"
    const claudeSid = "12121212-1212-4212-8212-121212121212"
    desktop.repoCtx.storage.upsertSession({
      slug: claudeSlug,
      session_id: claudeSid,
      thread_name: threadIdentityName(claudeSlug),
      spawned_at: "2026-11-30T10:00:00.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: "2026-11-30T10:05:00.000Z",
      title_auto: 0,
      title: "Claude takeover cases",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    desktop.repoCtx.storage.setBackend(claudeSlug, "claude")
    desktop.repoCtx.storage.setClaudeRuntime(claudeSlug, "broker")
    const deskClaudeDir = join(desktop.home, ".claude", "projects", cwdSlug(desktop.repoDir))
    mkdirSync(deskClaudeDir, { recursive: true })
    writeFileSync(
      join(deskClaudeDir, `${claudeSid}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: desktop.repoDir, message: { content: "hi" } })}\n`,
    )
    assert.equal((await mac.service.syncNow(desktopId)).state, "synced")
    const macClaudeRow = mac.repoCtx.storage.getSession(claudeSlug)!
    const deskClaudeRow = desktop.repoCtx.storage.getSession(claudeSlug)!

    // Stalled Claude daemon (in-flight transcript, daemon dead): immediate takeover.
    desktop.telemetryOverrides.set(claudeSlug, { turn: "in-flight" })
    await mac.service.claimForRun(mac.repoCtx, macClaudeRow)
    desktop.telemetryOverrides.delete(claudeSlug)
    await desktop.service.claimForRun(desktop.repoCtx, deskClaudeRow)

    // Live Claude daemon with only a stale sub-agent (no active agent running): takes over immediately.
    desktop.warmDaemons.add(claudeSlug)
    desktop.telemetryOverrides.set(claudeSlug, {
      turn: "idle",
      subAgents: [{ id: "child-stale", state: "stale" }],
    })
    await mac.service.claimForRun(mac.repoCtx, macClaudeRow)
    assert.equal(desktop.warmDaemons.has(claudeSlug), false, "stale sub-agent must not block immediate takeover")
    desktop.telemetryOverrides.delete(claudeSlug)
    await desktop.service.claimForRun(desktop.repoCtx, deskClaudeRow)

    // Live Claude daemon paused on a permission prompt while a direct sub-agent is actively running:
    // restingBlock short-circuits on `turn !== "idle"`, so telemetry must still detect the running child.
    desktop.warmDaemons.add(claudeSlug)
    desktop.telemetryOverrides.set(claudeSlug, {
      turn: "in-flight",
      permPrompt: true,
      subAgents: [{ id: "child-live", state: "running" }],
    })
    await assert.rejects(
      mac.service.claimForRun(mac.repoCtx, macClaudeRow),
      (err: unknown) => err instanceof PeerRunningError && err.peerRunning.peerName === "desktop",
    )
    await mac.service.claimForRun(mac.repoCtx, macClaudeRow, { forceTakeover: true })
    assert.equal(desktop.warmDaemons.has(claudeSlug), false, "forceTakeover must release live Claude broker daemon")
    desktop.telemetryOverrides.delete(claudeSlug)

    // Subsequent sync after takeover must converge cleanly (ownerEpoch never regresses behind peer).
    assert.equal((await mac.service.syncNow(desktopId)).state, "synced")
    assert.equal((await mac.service.syncNow(desktopId)).transferredBytes, 0)
  })

  it("tracks remoteActive across mid-turn sync, restart, silent peer crash, and sync disable so board.ts never falsely stalls", async () => {
    const sid = "12121212-1212-4121-8121-121212121212"
    const agyId = "34343434-3434-4343-8343-343434343434"
    const slug = "remote-active-board-stall"

    mac.repoCtx.storage.upsertSession({
      slug,
      session_id: sid,
      thread_name: threadIdentityName(slug),
      spawned_at: "2026-12-01T09:50:53.000Z",
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: null,
      title_auto: 0,
      title: "Remote access",
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
    })
    mac.repoCtx.storage.setBackend(slug, "acp")
    mac.repoCtx.storage.setAcpAgent(slug, "antigravity")
    mac.repoCtx.storage.setAgentSession(slug, agyId)

    const macAcpPath = join(mac.repoStateDir, "acp", `${sid}.jsonl`)
    mkdirSync(join(macAcpPath, ".."), { recursive: true })
    writeFileSync(
      macAcpPath,
      `${JSON.stringify({ kind: "acp-session", at: "2026-12-01T09:50:53.000Z", acpSessionId: agyId, cwd: mac.repoDir })}\n` +
        `${JSON.stringify({ kind: "turn-start", at: "2026-12-01T09:50:53.000Z" })}\n`,
    )

    // Wire a real Desktop board with no local ACP daemon alive, reading live peer remote-active state.
    const inFlightTele: SessionTelemetry = {
      primed: true,
      turn: "in-flight",
      permPrompt: false,
      pendingQuestion: false,
      subAgents: [],
      bgShells: [],
      lastActivityAt: "2026-12-01T09:51:07.000Z",
    }
    const deskTailer = {
      get: (s: string) => (s === slug ? inFlightTele : undefined),
      foreignIds: () => [],
      subAgent: () => undefined,
      forget: () => {},
      start: () => {},
      stop: () => {},
      tick: () => {},
    } satisfies Tailer
    const deskBoard = createBoard(desktop.repoCtx.project, desktop.repoCtx.storage, new Bus(), deskTailer, "desk-rem", {
      acpDaemonAlive: () => false,
      remoteThreadActive: (s, id) => desktop.service.isRemoteThreadActive(s, id),
    })

    // 1. Thread is actively running on Mac: syncing to Desktop marks it remoteActive and keeps board `running`.
    mac.activeSlugs.add(slug)
    assert.equal((await mac.service.syncNow(desktopId)).state, "synced")
    assert.equal(desktop.service.isRemoteThreadActive(slug, sid), true)
    const activeView = deskBoard.refresh().threads.find((t) => t.id === slug)!
    assert.equal(activeView.runtime, "running", "active remote thread must not show as exited on Desktop")
    assert.equal(activeView.crashed, false, "active remote thread must not show as Stalled on Desktop")
    assert.equal(activeView.needsYou, false)

    // 2. Persisted in peer-sync.db: reopening the store (server restart) still reports remoteActive immediately.
    const reopened = openPeerSyncStore(join(desktop.home, "state", "peer-sync.db"))
    try {
      assert.equal(reopened.isRemoteActive(slug, sid), true, "remote_active survives restart in peer-sync.db")
    } finally {
      reopened.close()
    }

    // 3. Mac's daemon dies silently mid-turn (no transcript bytes written, identical rowHash/filesDigest):
    //    catalog reconciliation on Desktop clears remoteActive so the real crash surfaces as Stalled.
    mac.activeSlugs.delete(slug)
    assert.equal((await desktop.service.syncNow(macId)).state, "synced")
    assert.equal(desktop.service.isRemoteThreadActive(slug, sid), false)
    const stalledView = deskBoard.refresh().threads.find((t) => t.id === slug)!
    assert.equal(stalledView.runtime, "exited", "silently dead remote daemon must surface as exited")
    assert.equal(stalledView.crashed, true, "silently dead remote daemon must surface as Stalled")
    assert.equal(stalledView.needsYou, true)

    // 4. Disabling sync for Mac clears remoteActive immediately.
    mac.activeSlugs.add(slug)
    assert.equal((await desktop.service.syncNow(macId)).state, "synced")
    assert.equal(desktop.service.isRemoteThreadActive(slug, sid), true)
    desktop.service.setSync(macId, false)
    assert.equal(desktop.service.isRemoteThreadActive(slug, sid), false)
    desktop.service.setSync(macId, true)
    mac.activeSlugs.delete(slug)
  })
})
