import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, relative, sep } from "node:path"
import { randomUUID } from "node:crypto"
import { appendMoveLog, movedAwayRefusal, ThreadSlug, threadIdentityName, type ThreadMoveStamp } from "@ntwine/shared"
import { snapshotSqliteFile, stageAgyConversationDb, type StagedAgyConversationDb } from "./agy-relocate.ts"
import { defaultAgyHome } from "./agy-swarm.ts"
import { acpTranscriptPath, ACP_TRANSCRIPT_DIR } from "./backend/acp-transcript.ts"
import { defaultCodexHome, findRolloutById } from "./backend/codex.ts"
import type { ProjectScope } from "./project-scope.ts"
import type Database from "./sqlite.ts"
import { isBrokerClaudeRow, type SessionRow } from "./storage.ts"
import { BUNDLE_MAX_BYTES, packBundle, safeRelativePath, type BundleFile, type BundleRoot } from "./thread-bundle.ts"
import { mapPrefix, relocateJsonl, relocateRecord, type PrefixMap, type RelocationRules } from "./transcript-relocate.ts"
import { symlinkedComponent } from "./thread-wip.ts"

// A THREAD'S STATE, OUT OF ONE MACHINE AND INTO ANOTHER (plans/thread-handoff.md §§ 1, 2, 5).
//
// No network and no crypto here — this is the data half: which rows and files make up a thread, how
// they are packed, and how the destination checks and places them. peer-service.ts carries the result
// between machines; thread-wip.ts does the git half. Every table and file below was read off the code
// on 2026-11-12, and the plan's tables say why each one moves or stays.

/** The tables a move carries, and the column that names the thread in each. */
const MOVED_TABLES: readonly { table: string; slugColumns: readonly string[] }[] = [
  { table: "session", slugColumns: ["slug"] },
  { table: "thread_question", slugColumns: ["thread_slug"] },
  { table: "thread_done", slugColumns: ["thread_slug"] },
  { table: "thread_link", slugColumns: ["thread_slug"] },
  { table: "thread_reaction", slugColumns: ["thread_slug"] },
  { table: "subagent_steer", slugColumns: ["thread_slug"] },
  { table: "retired_op", slugColumns: ["slug"] },
  { table: "thread_timer", slugColumns: ["thread_slug"] },
  { table: "pr_watch", slugColumns: ["thread_slug"] },
  { table: "command_watch", slugColumns: ["thread_slug"] },
  { table: "thread_spinoff", slugColumns: ["parent_slug", "child_slug"] },
]

/** Live-only directories in a Claude session dir: a mailbox and deadline marks for running sub-agents. */
const SESSION_DIR_SKIP = new Set(["ntwine-inbox", "ntwine-deadlines"])
/** The scratch directory is the worker's notes, not a dumping ground; a move refuses past this. */
export const SCRATCH_MAX_BYTES = 200 * 1024 * 1024
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const ATTACHMENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/

export interface MoveGit {
  /** "." for the main checkout, ".ntwine/worktrees/<name>" for a worktree. */
  rel: string
  branch: string | null
  head: string
  wip: string
  paths: string[]
}

export type MovableBackend = "claude" | "codex" | "antigravity"

export const UNSUPPORTED_MOVE_BACKEND_REFUSAL = "Only Claude, Codex and Antigravity threads can move to another machine for now"

/** Which movable backend a session row runs on, or undefined when this backend cannot move yet. */
export function movableBackendOf(row: Pick<SessionRow, "backend" | "claude_runtime" | "acp_agent">): MovableBackend | undefined {
  if (isBrokerClaudeRow(row)) return "claude"
  if (row.backend === "codex") return "codex"
  if (row.backend === "acp" && row.acp_agent === "antigravity") return "antigravity"
  return undefined
}

/** Which movable backend a received manifest describes, or undefined if unsupported. */
export function manifestMovableBackend(thread: Pick<MoveManifest["thread"], "backend" | "acpAgent">): MovableBackend | undefined {
  if (thread.backend === "claude") return "claude"
  if (thread.backend === "codex") return "codex"
  if (thread.backend === "acp" && thread.acpAgent === "antigravity") return "antigravity"
  return undefined
}

function resolveAgyHome(home: string, override?: string): string {
  if (override) return override
  return home === homedir() ? defaultAgyHome() : join(home, ".gemini", "antigravity-cli")
}

function resolveCodexHome(home: string, override?: string): string {
  if (override) return override
  return home === homedir() ? defaultCodexHome() : join(home, ".codex")
}

function realpathOr(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function tableExists(db: Database, table: string): boolean {
  return Boolean(db.prepare<[string], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
}

export interface MoveManifest {
  v: 1
  moveId: string
  createdAt: string
  from: {
    home: string
    platform: string
    realWorkDir?: string
    agyHome?: string
    realAgyHome?: string
    codexHome?: string
  }
  project: { name: string; workDir: string; stateDir: string; bucket: string }
  thread: {
    slug: string
    sessionId: string
    transcriptIds: string[]
    backend: string
    acpAgent?: string
    agentSessionId?: string
  }
  rows: Record<string, Record<string, unknown>[]>
  git: MoveGit | null
  files: BundleFile[]
}

export interface ExportInput {
  db: Database
  project: { id: string; name: string; dir: string; workDir: string; stateDir: string }
  /** The Claude bucket the transcript lives in: `cwdSlug(workDir)`, or the sibling it drifted to. */
  bucket: string
  slug: string
  home: string
  moveId: string
  git?: (MoveGit & { bundle: Buffer }) | null
  /** Overrides for tests / sandboxed homes. */
  agyHome?: string
  codexHome?: string
}

export interface ExportedThread {
  manifest: MoveManifest
  blob: Buffer
  /** Uncompressed size, for the preview. */
  bytes: number
}

export class MoveRefusal extends Error {}

function movedTableWhere(table: string, slugColumns: readonly string[]): string {
  if (table === "thread_spinoff") {
    // A remote spinoff (`peer_id IS NOT NULL`) belongs solely to its parent thread, never to a moved
    // copy of its remote child sharing the same project.
    return "parent_slug = @slug OR (peer_id IS NULL AND child_slug = @slug)"
  }
  return slugColumns.map((column) => `${column} = @slug`).join(" OR ")
}

function rowsOf(db: Database, projectId: string, slug: string): Record<string, Record<string, unknown>[]> {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const { table, slugColumns } of MOVED_TABLES) {
    const where = movedTableWhere(table, slugColumns)
    const rows = db.prepare<Record<string, string>, Record<string, unknown>>(`SELECT * FROM ${table} WHERE project_id = @project AND (${where})`).all({ project: projectId, slug })
    out[table] = rows
      // A spinoff to ANOTHER project names a project the destination may not have; it would dangle.
      .filter((row) => table !== "thread_spinoff" || row.child_project_id == null || row.child_project_id === projectId)
      .map(({ project_id: _project, ...rest }) => {
        if (table !== "thread_spinoff") return rest
        const next: Record<string, unknown> = rest.child_project_id === projectId ? { ...rest, child_project_id: null } : { ...rest }
        // Remote waiting does not re-arm on move (same rule as timers and command watches).
        if (next.remote_waiting) next.remote_waiting = 0
        return next
      })
  }
  return out
}

/** Every file under `dir`, as `/`-separated paths relative to it. Symlinks are not followed or carried. */
function walkFiles(dir: string, skipTop: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = []
  const visit = (current: string, top: boolean) => {
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (top && skipTop.has(entry.name)) continue
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path, false)
      else if (entry.isFile()) out.push(relative(dir, path).split(sep).join("/"))
    }
  }
  visit(dir, true)
  return out.sort()
}

/** The session ids whose transcript files belong to this thread: the pinned one and a drifted one. */
export function transcriptIdsOf(row: { session_id: string; transcript_id?: string | null }): string[] {
  return [...new Set([row.session_id, row.transcript_id].filter((id): id is string => !!id && SESSION_ID.test(id)))]
}

export function exportThread(input: ExportInput): ExportedThread {
  const rows = rowsOf(input.db, input.project.id, input.slug)
  const session = rows.session?.[0]
  if (!session) throw new MoveRefusal("This thread has no record to move")
  const sessionId = String(session.session_id)
  const backend = String(session.backend ?? "claude")
  const acpAgent = typeof session.acp_agent === "string" && session.acp_agent ? session.acp_agent : undefined
  const agentSessionId = typeof session.agent_session_id === "string" && session.agent_session_id ? session.agent_session_id : undefined
  const movable = manifestMovableBackend({ backend, acpAgent })
  if (!movable) throw new MoveRefusal(UNSUPPORTED_MOVE_BACKEND_REFUSAL)
  const transcriptIds = transcriptIdsOf({ session_id: sessionId, transcript_id: session.transcript_id as string | null })
  const files: BundleFile[] = []
  const contents: Buffer[] = []
  const addBuffer = (root: BundleRoot, rel: string, data: Buffer, mode: number) => {
    files.push({ root, rel, size: data.length, mode })
    contents.push(data)
  }
  const add = (root: BundleRoot, rel: string, path: string) => {
    const data = readFileSync(path)
    const mode = statSync(path).mode & 0o777
    addBuffer(root, rel, data, mode)
  }

  let transcriptText = ""
  const fromExtra: Partial<MoveManifest["from"]> = {}
  const realWorkDir = realpathOr(input.project.workDir)
  if (realWorkDir !== input.project.workDir) fromExtra.realWorkDir = realWorkDir

  if (movable === "claude") {
    // The transcript and its session directory, under the Claude bucket.
    const bucketDir = join(input.home, ".claude", "projects", input.bucket)
    for (const id of transcriptIds) {
      const transcript = join(bucketDir, `${id}.jsonl`)
      if (existsSync(transcript)) {
        add("claude", `${id}.jsonl`, transcript)
        transcriptText += contents[contents.length - 1]!.toString("utf8")
      }
      const sessionDir = join(bucketDir, id)
      for (const rel of walkFiles(sessionDir, SESSION_DIR_SKIP)) add("claude", `${id}/${rel}`, join(sessionDir, rel))
    }
    if (!transcriptIds.some((id) => files.some((file) => file.root === "claude" && file.rel === `${id}.jsonl`))) {
      throw new MoveRefusal("This thread's transcript was not found on this machine")
    }
  } else if (movable === "antigravity") {
    if (!agentSessionId || !SESSION_ID.test(agentSessionId)) {
      throw new MoveRefusal("This thread has no Antigravity conversation to move yet")
    }
    const acpPath = acpTranscriptPath(input.project.stateDir, sessionId)
    if (!existsSync(acpPath)) throw new MoveRefusal("This thread's transcript was not found on this machine")
    add("acp", `${sessionId}.jsonl`, acpPath)
    transcriptText += contents[contents.length - 1]!.toString("utf8")

    const agyHome = resolveAgyHome(input.home, input.agyHome)
    fromExtra.agyHome = agyHome
    const realAgyHome = realpathOr(agyHome)
    if (realAgyHome !== agyHome) fromExtra.realAgyHome = realAgyHome

    const convDb = join(agyHome, "conversations", `${agentSessionId}.db`)
    if (!existsSync(convDb)) {
      throw new MoveRefusal("This thread's Antigravity conversation was not found on this machine")
    }
    addBuffer("agy", `conversations/${agentSessionId}.db`, snapshotSqliteFile(convDb), 0o600)
    const annotation = join(agyHome, "annotations", `${agentSessionId}.pbtxt`)
    if (existsSync(annotation)) add("agy", `annotations/${agentSessionId}.pbtxt`, annotation)
    const brainDir = join(agyHome, "brain", agentSessionId)
    for (const rel of walkFiles(brainDir)) {
      const full = join(brainDir, rel)
      add("agy", `brain/${agentSessionId}/${rel}`, full)
      if (rel === ".system_generated/logs/transcript.jsonl") {
        transcriptText += contents[contents.length - 1]!.toString("utf8")
      }
    }
  } else if (movable === "codex") {
    if (!agentSessionId || !SESSION_ID.test(agentSessionId)) {
      throw new MoveRefusal("This thread has no Codex rollout to move yet")
    }
    const codexHome = resolveCodexHome(input.home, input.codexHome)
    fromExtra.codexHome = codexHome
    const rolloutPath = findRolloutById(agentSessionId, codexHome)
    if (!rolloutPath || !existsSync(rolloutPath)) {
      throw new MoveRefusal("This thread's Codex rollout was not found on this machine")
    }
    const rel = relative(join(codexHome, "sessions"), rolloutPath).split(sep).join("/")
    if (!safeRelativePath(rel) || !basename(rel).endsWith(`-${agentSessionId}.jsonl`)) {
      throw new MoveRefusal("This thread's Codex rollout could not be packed safely")
    }
    add("codex", rel, rolloutPath)
    transcriptText += contents[contents.length - 1]!.toString("utf8")
  }

  // The worker's scratch notes.
  const scratchDir = join(input.project.dir, ".ntwine", "threads", sessionId)
  let scratchBytes = 0
  for (const rel of walkFiles(scratchDir)) {
    scratchBytes += statSync(join(scratchDir, rel)).size
    if (scratchBytes > SCRATCH_MAX_BYTES) throw new MoveRefusal(`This thread's notes folder (.ntwine/threads/${sessionId}) is over ${SCRATCH_MAX_BYTES / 1024 / 1024} MB; clear it out first`)
    add("scratch", rel, join(scratchDir, rel))
  }

  // Attachments the transcript cites. They live per project and are cited by absolute path.
  const attachmentsDir = join(input.project.stateDir, "attachments")
  const cited = new Set<string>()
  const prefix = `${attachmentsDir}/`
  for (let at = transcriptText.indexOf(prefix); at >= 0; at = transcriptText.indexOf(prefix, at + prefix.length)) {
    const name = /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(transcriptText.slice(at + prefix.length))?.[0]
    if (name && ATTACHMENT_NAME.test(name)) cited.add(name)
  }
  for (const name of [...cited].sort()) {
    const path = join(attachmentsDir, name)
    if (existsSync(path)) add("attachments", name, path)
  }

  let git: MoveGit | null = null
  if (input.git) {
    const { bundle, ...meta } = input.git
    git = meta
    files.push({ root: "git", rel: "wip.bundle", size: bundle.length, mode: 0o644 })
    contents.push(bundle)
  }

  const manifest: MoveManifest = {
    v: 1,
    moveId: input.moveId,
    createdAt: new Date().toISOString(),
    from: { home: input.home, platform: process.platform, ...fromExtra },
    project: { name: input.project.name, workDir: input.project.workDir, stateDir: input.project.stateDir, bucket: input.bucket },
    thread: {
      slug: input.slug,
      sessionId,
      transcriptIds,
      backend,
      ...(acpAgent ? { acpAgent } : {}),
      ...(agentSessionId ? { agentSessionId } : {}),
    },
    rows,
    git,
    files,
  }
  const bytes = contents.reduce((sum, data) => sum + data.length, 0)
  if (bytes > BUNDLE_MAX_BYTES) throw new MoveRefusal("This thread is too large to move")
  return { manifest, blob: packBundle(manifest, contents), bytes }
}

// ---- the destination ----

export interface ImportTarget {
  /** The destination project's OWN scope (`storage.scope`), never a fresh one: storage memoises its session
   *  rows and re-reads them only when a write through this scope changed one, so a row written any other
   *  way stays invisible to the board and to every guard reading `getSession` (project-scope.ts). */
  scope: ProjectScope
  /** The destination's project: `dir` holds the board (and the scratch notes), `workDir` is the checkout. */
  project: { dir: string; workDir: string; stateDir: string }
  home: string
  /** `cwdSlug(project.workDir)` on this machine. */
  bucket: string
  /** Overrides for tests / sandboxed homes. */
  agyHome?: string
  codexHome?: string
}

export interface ImportPeer {
  id: string
  name: string
}

/** The git half, injected so this module stays free of git (thread-wip.ts restoreWip). */
export type RestoreGit = (input: MoveGit & { bundleFile: string; slug: string }) => { ok: true } | { refused: string }

export type ImportResult =
  | { ok: true; slug: string; duplicate: boolean; notes: string[] }
  | { refused: string }

/** Shape-check a `MoveGit` payload carried by a move manifest or a synced handover. */
export function isValidMoveGit(value: unknown): value is MoveGit {
  if (!value || typeof value !== "object") return false
  const g = value as Partial<MoveGit>
  const str = (v: unknown): v is string => typeof v === "string"
  if (!str(g.rel) || !(g.rel === "." || /^\.ntwine\/worktrees\/[^/]+$/.test(g.rel))) return false
  if (!(g.branch === null || str(g.branch))) return false
  if (!str(g.head) || !/^[0-9a-f]{40,64}$/.test(g.head) || !str(g.wip) || !/^[0-9a-f]{40,64}$/.test(g.wip)) return false
  if (!Array.isArray(g.paths) || !g.paths.every((path) => str(path) && safeRelativePath(path))) return false
  return true
}

/** Shape-check a manifest that arrived from another machine. Undefined means it is unusable. */
export function parseManifest(value: Record<string, unknown>): MoveManifest | undefined {
  const m = value as Partial<MoveManifest>
  const str = (v: unknown): v is string => typeof v === "string"
  const optStr = (v: unknown): boolean => v === undefined || typeof v === "string"
  if (m.v !== 1 || !str(m.moveId) || !/^[A-Za-z0-9-]{8,64}$/.test(m.moveId) || !str(m.createdAt)) return undefined
  if (!m.from || !str(m.from.home) || !str(m.from.platform) || !optStr(m.from.realWorkDir) || !optStr(m.from.agyHome) || !optStr(m.from.realAgyHome) || !optStr(m.from.codexHome)) return undefined
  if (!m.project || !str(m.project.name) || !str(m.project.workDir) || !str(m.project.stateDir) || !str(m.project.bucket)) return undefined
  if (!m.thread || !ThreadSlug.safeParse(m.thread.slug).success || !str(m.thread.sessionId) || !SESSION_ID.test(m.thread.sessionId)) return undefined
  if (!Array.isArray(m.thread.transcriptIds) || !m.thread.transcriptIds.every((id) => str(id) && SESSION_ID.test(id))) return undefined
  if (!m.thread.transcriptIds.includes(m.thread.sessionId) || !str(m.thread.backend)) return undefined
  if (!optStr(m.thread.acpAgent)) return undefined
  if (m.thread.agentSessionId !== undefined && (!str(m.thread.agentSessionId) || !SESSION_ID.test(m.thread.agentSessionId))) return undefined
  if (!m.rows || typeof m.rows !== "object" || !Array.isArray(m.rows.session) || m.rows.session.length !== 1) return undefined
  const session = m.rows.session[0]!
  if (session.slug !== m.thread.slug || session.session_id !== m.thread.sessionId) return undefined
  if (m.thread.backend === "acp" && (!m.thread.acpAgent || !m.thread.agentSessionId || session.acp_agent !== m.thread.acpAgent || session.agent_session_id !== m.thread.agentSessionId)) return undefined
  if (m.thread.backend === "codex" && (!m.thread.agentSessionId || session.agent_session_id !== m.thread.agentSessionId)) return undefined
  if (m.git !== null && !isValidMoveGit(m.git)) return undefined
  return m as MoveManifest
}

function columnsOf(db: Database, table: string): Set<string> {
  return new Set(db.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map((column) => column.name))
}

function readStamp(raw: unknown): (ThreadMoveStamp & Record<string, unknown>) | undefined {
  if (typeof raw !== "string" || !raw) return undefined
  try {
    const parsed = JSON.parse(raw) as ThreadMoveStamp & Record<string, unknown>
    return typeof parsed.moveId === "string" ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Is the slug free on this machine for this thread? A moved-away stub of the same session is a thread
 * coming home, and a row this exact move already wrote is a retry.
 */
export function slugStanding(db: Database, projectId: string, slug: string, sessionId: string, moveId?: string): "free" | "home" | "duplicate" | "taken" {
  const row = db.prepare<[string, string], Record<string, unknown>>("SELECT * FROM session WHERE project_id = ? AND slug = ?").get(projectId, slug)
  if (!row) return "free"
  if (moveId && readStamp(row.moved_from)?.moveId === moveId) return "duplicate"
  if (readStamp(row.moved_to) && row.session_id === sessionId) return "home"
  return "taken"
}

function writeFile(path: string, data: Buffer | string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data, { mode })
}

/** The one-time note the worker reads in its first message on this machine. */
export function movedNote(fromName: string, toName: string, maps: readonly PrefixMap[], notRearmed: readonly string[] = []): string {
  const moved = maps.filter((map) => map.from !== map.to).map((map) => `\`${map.from}\` is now \`${map.to}\``)
  return [
    `⟦ntwine⟧ This thread moved from ${fromName} to ${toName}.`,
    moved.length ? `Paths in the conversation above are ${fromName}'s: ${moved.join("; ")}.` : "",
    "Nothing it had running came along: background shells, sub-agents, dev servers and timers that were not registered with ntwine are gone. Its uncommitted work and notes are here.",
    notRearmed.length ? `Not re-armed here: ${notRearmed.join(", ")}. Set again whatever still matters.` : "",
  ].filter(Boolean).join(" ")
}

// PRODUCER AND STRIPPER TOGETHER, as with the wake riders in @ntwine/shared: the note above is written for
// the WORKER, and the router prepends it to the human's first message on this machine (`messageForWorker`),
// so the stored user turn opens with it and the chat would show it in the human's own bubble. The move
// itself is already drawn as its own line in the conversation. Anchored to the note's fixed head and to one
// of its two fixed tails, so a message that merely quotes part of one keeps it.
const MOVED_NOTE_HEAD = "⟦ntwine⟧ This thread moved from "
const MOVED_NOTE_TAILS = [" Its uncommitted work and notes are here.", " Set again whatever still matters."]

/** Display projection: a user turn without the arrival note ntwine prepended for the worker. */
export function stripMovedNote(text: string): string {
  if (!text.startsWith(MOVED_NOTE_HEAD)) return text
  const end = text.indexOf("\n\n")
  if (end < 0) return text
  if (!MOVED_NOTE_TAILS.some((tail) => text.slice(0, end).endsWith(tail))) return text
  return text.slice(end).replace(/^\n+/, "")
}

// ---- THE ARRIVAL TURN ----------------------------------------------------------------------------------
// A thread that lands here gets one turn of its own before anyone writes to it (peer-service takeIn →
// scheduler enqueueMoveArrivalWake). The move is usually the answer to the worker's own `machine:` fence,
// whose contract promises "you continue on arrival" — yet until 2026-11-24 the thread sat silent until
// the human typed "go" on the new machine, which was the one thing the fence had already said. The
// worker reads its own conversation and decides: a clear reason to be here means it starts, anything
// else means it re-rests as it stood. It never runs here on its own beyond that one turn.
//
// The message is the arrival note (movedNote, so the worker still learns the path map exactly once)
// followed by the instruction. The chat already draws the move as its own divider, so the whole wake is
// dropped from the transcript (isMoveArrivalWake → user-projection pushUserRecord).
export const MOVE_ARRIVAL_FENCE_PREFIX = "move-arrival"
const MOVE_ARRIVAL_LEAD = "⟦ntwine⟧ This turn is the thread's first on "

export function moveArrivalMessage(note: string, selfName: string): string {
  return [
    note,
    `${MOVE_ARRIVAL_LEAD}${selfName}, before anyone has written to it here. Read back over the conversation. ` +
      `If it already makes clear what this thread came to ${selfName} to do — you rested on a \`machine: ${selfName}\` fence ` +
      "with work left, or the user said what should happen once it got here — start on that now, exactly as if they had just " +
      "said go, and carry it through to a normal rest.",
    "If it does not, start nothing: end this turn signed off the way the thread stood before the move (the same done, " +
      "the same open question, the same wait), without a write-up about the move.",
  ].join("\n\n")
}

/** Is this delivered user turn the arrival wake above? Anchored to the note's head and the lead's
 *  position right after it, so a message that merely quotes the lead keeps rendering. */
export function isMoveArrivalWake(text: string): boolean {
  if (!text.startsWith(MOVED_NOTE_HEAD)) return false
  const end = text.indexOf("\n\n")
  return end >= 0 && text.startsWith(MOVE_ARRIVAL_LEAD, end + 2)
}

/**
 * The human wrote before the arrival turn went out: their message is the direction, so the queued wake is
 * withdrawn and its note handed back to ride their message instead (router deliverFollowUp). Only a
 * PENDING row — one already leased may be on the wire, and then the human's message joins its turn.
 */
export function takePendingMoveArrivalNote(scope: ProjectScope, slug: string): string | undefined {
  if (!tableExists(scope.db, "wake_delivery")) return undefined
  const row = scope.prepare<[string, string], { id: string; message: string }>(
    "SELECT id, message FROM wake_delivery WHERE project_id = @project_id AND thread_slug = ? AND state = 'pending' AND fence_id LIKE ? ORDER BY created_at LIMIT 1",
  ).get(slug, `${MOVE_ARRIVAL_FENCE_PREFIX}:%`)
  if (!row) return undefined
  const now = Date.now()
  scope.prepare("UPDATE wake_delivery SET state = 'superseded', last_error = 'the human wrote first', terminal_at = ?, updated_at = ? WHERE project_id = @project_id AND id = ? AND state = 'pending'").run(now, now, row.id)
  const end = row.message.indexOf("\n\n")
  return end < 0 ? undefined : row.message.slice(0, end)
}

/**
 * Session fields that would run the thread, or decide what it may do, without the human on THIS machine:
 * a recurring prompt, a snooze's follow-up, a held prompt, a time limit's check-ins, and its own
 * permission mode. A paired machine wrote them, so they arrive at this machine's defaults; the human or the
 * worker sets them again here (security review, finding 3).
 */
const SESSION_RESET: Record<string, unknown> = {
  permission_mode: null, permission_pending: null, permission_set_at: null,
  recurring_prompt: null, recurring_on_rest: 0, recurring_on_schedule: 0, recurring_on_compact: 0, recurring_armed_at: null,
  snoozed_until: null, snooze_prompt: null, snooze_set_at: null,
  lazy_prompt: null, held_by: null,
  deadline_at: null, deadline_set_at: null, deadline_set_by: null, deadline_stage: null,
}

/** What a move would have armed here, which the import leaves settled instead (for the notes). */
function notRearmedOf(manifest: MoveManifest): string[] {
  const armed = (table: string) => (manifest.rows[table] ?? []).filter((row) => row.state === "armed").length
  const session = manifest.rows.session[0]!
  const out: string[] = []
  const count = (n: number, one: string, many: string) => (n ? out.push(`${n} ${n === 1 ? one : many}`) : 0)
  count(armed("thread_timer"), "timer", "timers")
  count(armed("command_watch"), "command watch", "command watches")
  if (session.recurring_on_rest || session.recurring_on_schedule || session.recurring_on_compact) out.push("its recurring prompt")
  if (session.deadline_at) out.push("its time limit")
  return out
}

type ForeignCheckPaths = {
  bucketDir: string
  stateDir: string
  agyHome: string
  codexHome: string
}

/**
 * Everything in a manifest must be the moved thread's own and nothing else's here: a paired machine could
 * otherwise arm a timer on another thread, replace another thread's done card, take over another
 * project's row by its global id, or overwrite another thread's conversation by naming its session
 * (security review, findings 3 and 4). Read-only; runs before anything is written.
 */
function foreignContent(
  scope: ProjectScope,
  manifest: MoveManifest,
  standing: "free" | "home",
  movable: MovableBackend,
  paths: ForeignCheckPaths,
): string | undefined {
  const { slug, sessionId, transcriptIds, agentSessionId } = manifest.thread
  const session = manifest.rows.session[0]!
  const own = new Set([session.session_id, session.transcript_id].filter((id): id is string => typeof id === "string" && id !== ""))
  if (!transcriptIds.every((id) => own.has(id))) return "The thread's bundle names a conversation that is not its own"
  const holders = scope.db.prepare<[string, string, string], { project_id: string; slug: string }>(
    "SELECT project_id, slug FROM session WHERE session_id = ? OR transcript_id = ? OR agent_session_id = ?",
  )
  const checkIds = new Set([...transcriptIds, ...(agentSessionId ? [agentSessionId] : [])])
  for (const id of checkIds) {
    if (holders.all(id, id, id).some((row) => row.project_id !== scope.projectId || row.slug !== slug)) {
      return "The thread's conversation belongs to another thread on this machine"
    }
  }
  if (movable === "claude" && standing === "free") {
    for (const id of transcriptIds) {
      // With no stub of it here, a transcript already on disk under its id is some other session's.
      if (existsSync(join(paths.bucketDir, `${id}.jsonl`)) || existsSync(join(paths.bucketDir, id))) {
        return "This machine already has a conversation with this thread's id"
      }
    }
  }
  if (movable === "antigravity" && standing === "free" && agentSessionId) {
    if (
      existsSync(acpTranscriptPath(paths.stateDir, sessionId)) ||
      existsSync(join(paths.agyHome, "conversations", `${agentSessionId}.db`)) ||
      existsSync(join(paths.agyHome, "brain", agentSessionId))
    ) {
      return "This machine already has a conversation with this thread's id"
    }
  }
  if (movable === "codex" && agentSessionId) {
    if (tableExists(scope.db, "codex_app_server_session")) {
      const bound = scope.db.prepare<[string, string], { project_id: string; thread_slug: string }>(
        "SELECT project_id, thread_slug FROM codex_app_server_session WHERE codex_thread_id = ? OR ntwine_session_id = ?",
      ).all(agentSessionId, sessionId)
      if (bound.some((row) => row.project_id !== scope.projectId || row.thread_slug !== slug)) {
        return "The thread's conversation belongs to another thread on this machine"
      }
    }
    if (standing === "free" && findRolloutById(agentSessionId, paths.codexHome)) {
      return "This machine already has a conversation with this thread's id"
    }
  }
  for (const { table, slugColumns } of MOVED_TABLES) {
    const rows = manifest.rows[table] ?? []
    if (!Array.isArray(rows)) return "The thread's bundle is malformed"
    const byId = columnsOf(scope.db, table).has("id") ? scope.db.prepare<[string], Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ?`) : undefined
    for (const row of rows) {
      if (!row || typeof row !== "object") return "The thread's bundle is malformed"
      // A spinoff joins two threads, and only one end has to be this one.
      const mine = table === "thread_spinoff" ? slugColumns.some((column) => row[column] === slug) : slugColumns.every((column) => row[column] === slug)
      if (!mine) return "The thread's bundle carries a record of another thread"
      if (byId) {
        if (typeof row.id !== "string" || !row.id) return "The thread's bundle is malformed"
        const existing = byId.get(row.id)
        if (existing && !(existing.project_id === scope.projectId && slugColumns.some((column) => existing[column] === slug))) {
          return "The thread's bundle carries a record that belongs to another thread on this machine"
        }
      }
    }
  }
  return undefined
}

export function importThread(target: ImportTarget, manifest: MoveManifest, files: readonly { file: BundleFile; data: Buffer }[], peer: ImportPeer, self: { name: string }, restoreGit: RestoreGit | undefined): ImportResult {
  const { slug, sessionId, transcriptIds, agentSessionId } = manifest.thread
  const movable = manifestMovableBackend(manifest.thread)
  if (!movable) return { refused: UNSUPPORTED_MOVE_BACKEND_REFUSAL }
  const { scope } = target
  const standing = slugStanding(scope.db, scope.projectId, slug, sessionId, manifest.moveId)
  if (standing === "duplicate") return { ok: true, slug, duplicate: true, notes: [] }
  if (standing === "taken") return { refused: `This machine already has a different thread named @${slug} in this project` }

  const bucketDir = join(target.home, ".claude", "projects", target.bucket)
  const agyHome = resolveAgyHome(target.home, target.agyHome)
  const codexHome = resolveCodexHome(target.home, target.codexHome)
  const foreign = foreignContent(scope, manifest, standing, movable, { bucketDir, stateDir: target.project.stateDir, agyHome, codexHome })
  if (foreign) return { refused: foreign }
  // The notes folder must be a real folder down from the checkout: a symlink there (one committed into the
  // project, say) would send the delete and the writes below wherever it points.
  const linkedNotes = symlinkedComponent(target.project.dir, `.ntwine/threads/${sessionId}`)
  if (linkedNotes) return { refused: `${linkedNotes} is a symlink, so the thread's notes cannot be placed` }

  // Every file must land inside the root it names and belong to this thread's backend and session.
  for (const { file } of files) {
    if (file.root === "claude") {
      if (movable !== "claude" || !transcriptIds.some((id) => file.rel === `${id}.jsonl` || file.rel.startsWith(`${id}/`))) {
        return { refused: "The thread's bundle carries a transcript file that is not its own" }
      }
    } else if (file.root === "acp") {
      if (movable !== "antigravity" || file.rel !== `${sessionId}.jsonl`) {
        return { refused: "The thread's bundle carries a transcript file that is not its own" }
      }
    } else if (file.root === "agy") {
      const allowed = movable === "antigravity" && agentSessionId !== undefined && (
        file.rel === `conversations/${agentSessionId}.db` ||
        file.rel === `annotations/${agentSessionId}.pbtxt` ||
        file.rel.startsWith(`brain/${agentSessionId}/`)
      )
      if (!allowed) return { refused: "The thread's bundle carries a conversation file that is not its own" }
    } else if (file.root === "codex") {
      const name = basename(file.rel)
      const allowed = movable === "codex" && agentSessionId !== undefined && name.startsWith("rollout-") && name.endsWith(`-${agentSessionId}.jsonl`)
      if (!allowed) return { refused: "The thread's bundle carries a rollout file that is not its own" }
    } else if (file.root === "attachments" && !ATTACHMENT_NAME.test(file.rel)) {
      return { refused: "The thread's bundle carries an attachment it cannot place" }
    } else if (file.root === "git" && file.rel !== "wip.bundle") {
      return { refused: "The thread's bundle carries an unexpected git file" }
    }
  }
  if (movable === "antigravity") {
    if (!files.some(({ file }) => file.root === "acp" && file.rel === `${sessionId}.jsonl`)) {
      return { refused: "The thread's bundle is missing its transcript" }
    }
    if (!files.some(({ file }) => file.root === "agy" && file.rel === `conversations/${agentSessionId}.db`)) {
      return { refused: "The thread's bundle is missing its Antigravity conversation" }
    }
    for (const rel of [`conversations/${agentSessionId}.db`, `annotations/${agentSessionId}.pbtxt`, `brain/${agentSessionId}`]) {
      const linked = symlinkedComponent(agyHome, rel)
      if (linked) return { refused: `${linked} is a symlink, so the thread's conversation cannot be placed` }
    }
  }
  if (movable === "codex") {
    const codexFiles = files.filter(({ file }) => file.root === "codex")
    if (codexFiles.length !== 1) return { refused: "The thread's bundle must carry one Codex rollout" }
    const linked = symlinkedComponent(join(codexHome, "sessions"), codexFiles[0]!.file.rel)
    if (linked) return { refused: `${linked} is a symlink, so the thread's rollout cannot be placed` }
  }
  const gitFile = files.find(({ file }) => file.root === "git")
  if (!!manifest.git !== !!gitFile) return { refused: "The thread's bundle and its git record disagree" }

  const cwdMaps: PrefixMap[] = [
    { from: manifest.project.workDir, to: target.project.workDir },
    { from: manifest.from.home, to: target.home },
  ]
  const destRealWorkDir = realpathOr(target.project.workDir)
  const agyMaps: PrefixMap[] = [
    { from: manifest.project.workDir, to: destRealWorkDir },
    ...(manifest.from.realWorkDir ? [{ from: manifest.from.realWorkDir, to: destRealWorkDir }] : []),
    ...(manifest.from.agyHome ? [{ from: manifest.from.agyHome, to: agyHome }] : []),
    ...(manifest.from.realAgyHome ? [{ from: manifest.from.realAgyHome, to: agyHome }] : []),
    { from: manifest.from.home, to: target.home },
  ]
  const rules: RelocationRules = {
    cwd: cwdMaps,
    refs: [
      ...(movable === "claude"
        ? transcriptIds.map((id) => ({
            from: join(manifest.from.home, ".claude", "projects", manifest.project.bucket, id),
            to: join(target.home, ".claude", "projects", target.bucket, id),
          }))
        : []),
      ...(movable === "antigravity" && agentSessionId && manifest.from.agyHome
        ? [{ from: join(manifest.from.agyHome, "brain", agentSessionId), to: join(agyHome, "brain", agentSessionId) }]
        : []),
      { from: `${manifest.project.stateDir}/attachments/`, to: `${join(target.project.stateDir, "attachments")}/` },
    ],
  }

  // GIT FIRST: it is the one step that can refuse on what this machine holds, and it writes nothing
  // until all of its own checks pass. Nothing below runs unless it did.
  const notes: string[] = []
  if (manifest.git && gitFile) {
    if (!restoreGit) return { refused: "This machine cannot restore the thread's checkout" }
    const scratch = join(tmpdir(), `ntwine-move-${randomUUID()}.bundle`)
    try {
      writeFileSync(scratch, gitFile.data, { mode: 0o600 })
      const restored = restoreGit({ ...manifest.git, bundleFile: scratch, slug })
      if ("refused" in restored) return restored
    } finally {
      rmSync(scratch, { force: true })
    }
  }

  // Stage, integrity-check, and relocate any incoming Antigravity SQLite DB before removing or
  // overwriting existing files so a corrupt database is refused without damaging local state.
  let stagedAgyDb: StagedAgyConversationDb | undefined
  if (movable === "antigravity" && agentSessionId) {
    const convEntry = files.find(({ file }) => file.root === "agy" && file.rel === `conversations/${agentSessionId}.db`)
    if (convEntry) {
      try {
        stagedAgyDb = stageAgyConversationDb({
          destPath: join(agyHome, convEntry.file.rel),
          data: convEntry.data,
          maps: agyMaps,
          mode: convEntry.file.mode | 0o600,
        })
      } catch (error) {
        return { refused: `The thread's Antigravity conversation could not be relocated (${error instanceof Error ? error.message : String(error)})` }
      }
    }
  }

  // Files. The thread's own session dir and scratch dir are replaced whole: on a thread coming home they
  // hold the copy it left with, which the bundle supersedes.
  const scratchDir = join(target.project.dir, ".ntwine", "threads", sessionId)
  let writtenCodexRollout: string | undefined
  try {
    if (movable === "claude") {
      for (const id of transcriptIds) rmSync(join(bucketDir, id), { recursive: true, force: true })
    } else if (movable === "antigravity" && agentSessionId) {
      rmSync(join(agyHome, "brain", agentSessionId), { recursive: true, force: true })
      // Remove stale WAL/SHM sidecars before replacing the conversation db so SQLite never replays old frames.
      rmSync(join(agyHome, "conversations", `${agentSessionId}.db-wal`), { force: true })
      rmSync(join(agyHome, "conversations", `${agentSessionId}.db-shm`), { force: true })
    } else if (movable === "codex" && agentSessionId) {
      const existing = findRolloutById(agentSessionId, codexHome)
      if (existing) rmSync(existing, { force: true })
    }
    rmSync(scratchDir, { recursive: true, force: true })

    for (const { file, data } of files) {
      if (file.root === "claude") {
        const text = file.rel.endsWith(".jsonl") ? relocateJsonl(data.toString("utf8"), rules)
          : file.rel.endsWith(".json") ? relocateRecord(data.toString("utf8"), rules)
            : undefined
        writeFile(join(bucketDir, file.rel), text ?? data, file.mode | 0o600)
      } else if (file.root === "acp") {
        const text = relocateJsonl(data.toString("utf8"), rules)
        writeFile(join(target.project.stateDir, ACP_TRANSCRIPT_DIR, file.rel), text, file.mode | 0o600)
      } else if (file.root === "agy") {
        if (stagedAgyDb && file.rel === `conversations/${agentSessionId}.db`) {
          stagedAgyDb.commit()
        } else {
          const dest = join(agyHome, file.rel)
          writeFile(dest, data, file.mode | 0o600)
        }
      } else if (file.root === "codex") {
        const dest = join(codexHome, "sessions", file.rel)
        writeFile(dest, relocateJsonl(data.toString("utf8"), rules), file.mode | 0o600)
        writtenCodexRollout = dest
      } else if (file.root === "scratch") {
        writeFile(join(scratchDir, file.rel), data, file.mode | 0o600)
      } else if (file.root === "attachments") {
        const path = join(target.project.stateDir, "attachments", file.rel)
        if (!existsSync(path)) writeFile(path, data, 0o600)
      }
    }
  } finally {
    stagedAgyDb?.cleanup()
  }

  const cleanupFreshFiles = () => {
    if (standing !== "free") return
    if (movable === "claude") {
      for (const id of transcriptIds) {
        rmSync(join(bucketDir, `${id}.jsonl`), { force: true })
        rmSync(join(bucketDir, id), { recursive: true, force: true })
      }
    } else if (movable === "antigravity" && agentSessionId) {
      rmSync(acpTranscriptPath(target.project.stateDir, sessionId), { force: true })
      rmSync(join(agyHome, "conversations", `${agentSessionId}.db`), { force: true })
      rmSync(join(agyHome, "conversations", `${agentSessionId}.db-wal`), { force: true })
      rmSync(join(agyHome, "conversations", `${agentSessionId}.db-shm`), { force: true })
      rmSync(join(agyHome, "annotations", `${agentSessionId}.pbtxt`), { force: true })
      rmSync(join(agyHome, "brain", agentSessionId), { recursive: true, force: true })
    } else if (movable === "codex" && writtenCodexRollout) {
      rmSync(writtenCodexRollout, { force: true })
    }
    rmSync(scratchDir, { recursive: true, force: true })
  }

  // Rows, in one transaction: the stub (if this is a thread coming home) goes, the moved rows come in.
  const notRearmed = notRearmedOf(manifest)
  const stamp: ThreadMoveStamp & { note: string } = {
    peerId: peer.id,
    peerName: peer.name,
    at: new Date().toISOString(),
    moveId: manifest.moveId,
    note: movedNote(peer.name, self.name, cwdMaps, notRearmed),
  }
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const hasCodexBindingTable = movable === "codex" && tableExists(scope.db, "codex_app_server_session")
  const insert = scope.db.transaction(() => {
    for (const { table, slugColumns } of MOVED_TABLES) {
      const where = movedTableWhere(table, slugColumns)
      scope.prepare(`DELETE FROM ${table} WHERE project_id = @project_id AND (${where})`).run({ slug })
    }
    if (hasCodexBindingTable) {
      scope.prepare("DELETE FROM codex_app_server_session WHERE project_id = @project_id AND (thread_slug = ? OR ntwine_session_id = ?)").run(slug, sessionId)
    }
    // A cache keyed by the old path, and wakes queued for the stub: neither is this thread's any more.
    scope.prepare("DELETE FROM tail_state WHERE project_id = @project_id AND slug = ?").run(slug)
    scope.prepare("UPDATE wake_delivery SET state = 'superseded', lease_owner = NULL, lease_until = NULL WHERE project_id = @project_id AND thread_slug = ? AND state IN ('pending', 'leased')").run(slug)
    for (const { table } of MOVED_TABLES) {
      const columns = columnsOf(scope.db, table)
      for (const source of manifest.rows[table] ?? []) {
        const row: Record<string, unknown> = { ...source }
        if (table === "session") {
          Object.assign(row, SESSION_RESET)
          row.thread_name = threadIdentityName(slug)
          row.moved_to = null
          row.moved_from = JSON.stringify(stamp)
          // The history it carries, plus this move, timed by the machine it left (see MoveLogEntry).
          row.move_log = appendMoveLog(row.move_log, { from: peer.name, to: self.name, at: manifest.createdAt, moveId: manifest.moveId })
          // The schedule stays on the machine that has it; a run that moved is just a thread here.
          row.schedule_id = null
        }
        // A timer delivers its own prompt and a command watch runs its own command: from another machine,
        // neither is armed here. They arrive settled, as the record of what the thread had.
        if ((table === "thread_timer" || table === "command_watch") && row.state === "armed") {
          row.state = "cancelled"
          row.settled_at = now
        }
        // Both ends of a moved spinoff are in this project; ignore any remote spinoff carried under child_slug.
        if (table === "thread_spinoff") {
          if (row.peer_id != null && row.parent_slug !== slug) continue
          row.child_project_id = null
          if (row.remote_waiting) row.remote_waiting = 0
        }
        if (table === "thread_link" && row.kind === "file" && typeof row.target === "string") row.target = mapPrefix(row.target, cwdMaps)
        // Columns this machine's schema does not have (a newer origin) are dropped; columns it has that the
        // origin did not send take their defaults.
        // `project_id` is the scope's own binding, so every row lands in this machine's project.
        const names = Object.keys(row).filter((name) => columns.has(name) && name !== "project_id")
        const values: Record<string, unknown> = {}
        names.forEach((name, i) => { values[`v${i}`] = row[name] === undefined ? null : row[name] })
        // A plain INSERT: the stub's rows went above, so a conflict here is some other row's, and fails the move.
        scope.prepare(`INSERT INTO ${table} (project_id, ${names.join(", ")}) VALUES (@project_id, ${names.map((_, i) => `@v${i}`).join(", ")})`).run(values)
      }
    }
    // A Codex app-server thread arrives as a detached binding at the destination checkout so the next
    // follow-up cold-resumes the moved rollout through `thread/resume` at this machine's sandbox defaults.
    if (hasCodexBindingTable && agentSessionId && manifest.rows.session[0]?.codex_runtime === "app-server") {
      scope.prepare(`
        INSERT INTO codex_app_server_session (
          project_id, ntwine_session_id, thread_slug, codex_thread_id, codex_session_id,
          session_epoch, capability_revision, connection_epoch, current_turn_id,
          cwd, ephemeral, state, created_at, updated_at, sandbox, intended_sandbox
        ) VALUES (@project_id, ?, ?, ?, ?, 1, 1, 1, NULL, ?, 0, 'detached', ?, ?, NULL, NULL)
      `).run(sessionId, slug, agentSessionId, agentSessionId, target.project.workDir, nowIso, nowIso)
    }
  })
  try {
    insert.immediate()
  } catch (error) {
    // Rolled back, so the thread is not here. A thread arriving fresh takes back the files it just wrote,
    // or a retry would find a conversation on disk with no thread and refuse it. (One coming home has
    // already replaced its stub's files; the stub's rows are intact and it stays read-only.)
    cleanupFreshFiles()
    return { refused: `The thread's records could not be written here (${error instanceof Error ? error.message : String(error)})` }
  }
  if (!manifest.git) notes.push("Its checkout did not move: it had no uncommitted work in this project's repository")
  if (notRearmed.length) notes.push(`Not re-armed on ${self.name}: ${notRearmed.join(", ")}`)
  return { ok: true, slug, duplicate: false, notes }
}

// ---- the origin, once the destination has it ----

/**
 * Turn the thread into a read-only stub that names where it went, and settle every wait it had armed
 * here, so a timer or a PR watch fires on exactly one machine. One transaction.
 */
export function markMovedAway(scope: ProjectScope, slug: string, stamp: ThreadMoveStamp, departure: { from: string; at: string }): void {
  const now = Date.now()
  const hasCodexBindingTable = tableExists(scope.db, "codex_app_server_session")
  scope.db.transaction(() => {
    const current = scope.prepare<[string], { move_log: string | null }>("SELECT move_log FROM session WHERE project_id = @project_id AND slug = ?").get(slug)
    const moveLog = appendMoveLog(current?.move_log, { from: departure.from, to: stamp.peerName, at: departure.at, moveId: stamp.moveId })
    scope.prepare(`UPDATE session SET moved_to = @stamp, move_log = @moveLog, state = 'archived', snoozed_until = NULL, snooze_prompt = NULL,
      recurring_on_rest = 0, recurring_on_schedule = 0, recurring_on_compact = 0
      WHERE project_id = @project_id AND slug = @slug`).run({ stamp: JSON.stringify(stamp), moveLog, slug })
    for (const [table, settled] of [["thread_timer", "cancelled"], ["pr_watch", "dropped"], ["command_watch", "cancelled"], ["thread_watch", "dropped"]] as const) {
      scope.prepare(`UPDATE ${table} SET state = '${settled}', settled_at = @now WHERE project_id = @project_id AND thread_slug = @slug AND state = 'armed'`).run({ now, slug })
    }
    scope.prepare("UPDATE wake_delivery SET state = 'superseded', lease_owner = NULL, lease_until = NULL WHERE project_id = @project_id AND thread_slug = ? AND state IN ('pending', 'leased')").run(slug)
    if (hasCodexBindingTable) {
      scope.prepare("DELETE FROM codex_app_server_session WHERE project_id = @project_id AND thread_slug = ?").run(slug)
    }
  }).immediate()
}

export type SyncedHandoverOriginInput = {
  from: string
  to: string
  at: string
  moveId: string
}

export type SyncedHandoverAcceptInput = {
  peer: ImportPeer
  selfName: string
  moveId: string
  createdAt: string
  cwdMaps: readonly PrefixMap[]
  notRearmed: readonly string[]
}

/** Local automations currently armed on a thread that do not re-arm on the receiving machine. */
export function armedAutomationsOf(db: Database, projectId: string, slug: string): string[] {
  const armed = (table: string) =>
    tableExists(db, table)
      ? (db.prepare<[string, string], { n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND thread_slug = ? AND state = 'armed'`).get(projectId, slug)?.n ?? 0)
      : 0
  const session = db
    .prepare<[string, string], Pick<SessionRow, "recurring_on_rest" | "recurring_on_schedule" | "recurring_on_compact" | "deadline_at">>(
      "SELECT recurring_on_rest, recurring_on_schedule, recurring_on_compact, deadline_at FROM session WHERE project_id = ? AND slug = ?",
    )
    .get(projectId, slug)
  const out: string[] = []
  const count = (n: number, one: string, many: string) => (n ? out.push(`${n} ${n === 1 ? one : many}`) : 0)
  count(armed("thread_timer"), "timer", "timers")
  count(armed("command_watch"), "command watch", "command watches")
  if (session && (session.recurring_on_rest || session.recurring_on_schedule || session.recurring_on_compact)) out.push("its recurring prompt")
  if (session?.deadline_at) out.push("its time limit")
  return out
}

/**
 * Hand control of a synced thread to the peer without turning this copy into a read-only stub:
 * records the move divider and settles local automations so nothing double-fires here, while
 * leaving `moved_to` clear and the thread live so bidirectional sync keeps flowing.
 */
export function settleOriginForSyncedHandover(scope: ProjectScope, slug: string, departure: SyncedHandoverOriginInput): void {
  const now = Date.now()
  scope.db.transaction(() => {
    const current = scope.prepare<[string], { move_log: string | null }>("SELECT move_log FROM session WHERE project_id = @project_id AND slug = ?").get(slug)
    const moveLog = appendMoveLog(current?.move_log, { from: departure.from, to: departure.to, at: departure.at, moveId: departure.moveId })
    scope.prepare(`UPDATE session SET move_log = @moveLog, snoozed_until = NULL, snooze_prompt = NULL,
      recurring_on_rest = 0, recurring_on_schedule = 0, recurring_on_compact = 0,
      deadline_at = NULL, deadline_set_at = NULL, deadline_set_by = NULL, deadline_stage = NULL
      WHERE project_id = @project_id AND slug = @slug`).run({ moveLog, slug })
    for (const [table, settled] of [["thread_timer", "cancelled"], ["pr_watch", "dropped"], ["command_watch", "cancelled"], ["thread_watch", "dropped"]] as const) {
      if (tableExists(scope.db, table)) {
        scope.prepare(`UPDATE ${table} SET state = '${settled}', settled_at = @now WHERE project_id = @project_id AND thread_slug = @slug AND state = 'armed'`).run({ now, slug })
      }
    }
    if (tableExists(scope.db, "wake_delivery")) {
      scope.prepare("UPDATE wake_delivery SET state = 'superseded', lease_owner = NULL, lease_until = NULL WHERE project_id = @project_id AND thread_slug = ? AND state IN ('pending', 'leased')").run(slug)
    }
  }).immediate()
}

/**
 * Take control of a synced thread on the destination machine: clears any pre-sync `moved_to` stub,
 * records the move divider and one-time arrival note (`moved_from`), and clears stale wakes so the
 * arrival turn can run cleanly.
 */
export function acceptSyncedHandover(scope: ProjectScope, slug: string, input: SyncedHandoverAcceptInput): void {
  const stamp: ThreadMoveStamp & { note: string } = {
    peerId: input.peer.id,
    peerName: input.peer.name,
    at: new Date().toISOString(),
    moveId: input.moveId,
    note: movedNote(input.peer.name, input.selfName, input.cwdMaps, input.notRearmed),
  }
  scope.db.transaction(() => {
    const current = scope.prepare<[string], { move_log: string | null }>("SELECT move_log FROM session WHERE project_id = @project_id AND slug = ?").get(slug)
    const moveLog = appendMoveLog(current?.move_log, { from: input.peer.name, to: input.selfName, at: input.createdAt, moveId: input.moveId })
    scope.prepare(`UPDATE session SET moved_to = NULL, moved_from = @movedFrom, move_log = @moveLog,
      snoozed_until = NULL, snooze_prompt = NULL
      WHERE project_id = @project_id AND slug = @slug`).run({ movedFrom: JSON.stringify(stamp), moveLog, slug })
    if (tableExists(scope.db, "wake_delivery")) {
      scope.prepare("UPDATE wake_delivery SET state = 'superseded', lease_owner = NULL, lease_until = NULL WHERE project_id = @project_id AND thread_slug = ? AND state IN ('pending', 'leased')").run(slug)
    }
  }).immediate()
}

/** Set or clear a thread's `moved_to` stamp, through the scope so the session memo sees it. */
export function setMovedTo(scope: ProjectScope, slug: string, stamp: ThreadMoveStamp | null): void {
  scope.prepare("UPDATE session SET moved_to = @stamp WHERE project_id = @project_id AND slug = @slug").run({ stamp: stamp ? JSON.stringify(stamp) : null, slug })
}

/** Wakes still on their way to this thread's worker. A move would drop them, so it waits instead — except
 *  a still-queued arrival turn, which a move onward makes moot (and markMovedAway supersedes), and a wake
 *  already SENT that the worker has since answered (`answeredAtMs`, its newest assistant record): a
 *  Claude-run wake confirms only after a grace (scheduler confirmGraceMs), and that window refused a move
 *  back made right after an arrival turn came to rest. */
export function pendingWakes(db: Database, projectId: string, slug: string, answeredAtMs?: number): number {
  return db.prepare<[string, string, number, string], { n: number }>(
    `SELECT COUNT(*) AS n FROM wake_delivery WHERE project_id = ? AND thread_slug = ? AND (
      (state = 'leased' AND (sent_at IS NULL OR sent_at >= ?)) OR (state = 'pending' AND fence_id NOT LIKE ?))`,
  ).get(projectId, slug, answeredAtMs ?? Number.MAX_SAFE_INTEGER, `${MOVE_ARRIVAL_FENCE_PREFIX}:%`)?.n ?? 0
}

export function movedStamp(raw: unknown): ThreadMoveStamp | undefined {
  const stamp = readStamp(raw)
  if (!stamp || typeof stamp.peerId !== "string" || typeof stamp.peerName !== "string" || typeof stamp.at !== "string") return undefined
  return { peerId: stamp.peerId, peerName: stamp.peerName, at: stamp.at, moveId: stamp.moveId, ...(stamp.pending === true ? { pending: true } : {}) }
}

/** Why a row stamped `moved_to` may not run here — the refusal every path that would run it gives. */
export function movedAwayBlock(raw: unknown): string | undefined {
  const stamp = movedStamp(raw)
  if (!stamp) return undefined
  return stamp.pending
    ? `This thread's move to ${stamp.peerName} did not finish. Retry the move, or keep it on this machine`
    : movedAwayRefusal(stamp.peerName)
}

/** The arrival note, if the worker has not been told yet. */
export function untoldMoveNote(raw: unknown): string | undefined {
  const stamp = readStamp(raw)
  return stamp && typeof stamp.note === "string" && !stamp.noteToldAt ? stamp.note : undefined
}

export function markMoveNoteTold(scope: ProjectScope, slug: string): void {
  const row = scope.prepare<[string], { moved_from: string | null }>("SELECT moved_from FROM session WHERE project_id = @project_id AND slug = ?").get(slug)
  const stamp = readStamp(row?.moved_from)
  if (!stamp) return
  scope.prepare("UPDATE session SET moved_from = @stamp WHERE project_id = @project_id AND slug = @slug").run({ stamp: JSON.stringify({ ...stamp, noteToldAt: new Date().toISOString() }), slug })
}
