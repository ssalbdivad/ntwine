import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, sep } from "node:path"
import { ThreadSlug, threadIdentityName } from "@ntwine/shared"
import { snapshotSqliteFile, stageAgyConversationDb, type StagedAgyConversationDb } from "./agy-relocate.ts"
import { defaultAgyHome } from "./agy-swarm.ts"
import { acpTranscriptPath, ACP_TRANSCRIPT_DIR } from "./backend/acp-transcript.ts"
import { defaultCodexHome, findRolloutById } from "./backend/codex.ts"
import {
  decodeTailState,
  encodeTailState,
  foldSchemaDigest,
  measureFence,
} from "./tail-cache.ts"
import {
  sha256Hex,
  sqliteStatSample,
  type CachedFileDigest,
  type PeerSyncStore,
} from "./peer-sync-store.ts"
import type { ProjectScope } from "./project-scope.ts"
import type Database from "./sqlite.ts"
import { isHeldRow, type SessionRow } from "./storage.ts"
import { BUNDLE_MAX_BYTES, packBundle, safeRelativePath, type BundleFile, type BundleRoot } from "./thread-bundle.ts"
import {
  manifestMovableBackend,
  movableBackendOf,
  movedStamp,
  SCRATCH_MAX_BYTES,
  transcriptIdsOf,
  type MovableBackend,
} from "./thread-move.ts"
import { symlinkedComponent } from "./thread-wip.ts"
import { mapPrefix, relocateJsonl, relocateRecord, type PrefixMap, type RelocationRules } from "./transcript-relocate.ts"

// INCREMENTAL FULL THREAD SYNC ENGINE (pure data half — no network, no crypto).
//
// Builds on the same relocation & safety primitives as `thread-move.ts` while solving the four
// problems continuous multi-machine sync adds:
//   1. Incremental delta transfer — file-level SHA-256 deduplication plus byte-offset append deltas
//      for append-only `.jsonl` transcripts, so an update to a 50 MB thread sends a few KB.
//   2. Warm `tail_state` cache seeding — carries folded `tail_state` at EOF, rewrites paths and
//      re-measures the destination file fence so syncing 100 threads never triggers a cold-fold boot.
//   3. Zero ping-pong convergence — canonicalizes relocated paths for `rowHash` and records
//      pre-relocation `origin_sha256` alongside post-relocation `local_sha256` in `peer-sync.db`.
//   4. Safe coexistence — machine-local runtime columns, permission modes, and active automations
//      (timers, command watches, recurring prompts, deadlines) never leak or double-fire across peers.

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const ATTACHMENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/
const SESSION_DIR_SKIP = new Set(["ntwine-inbox", "ntwine-deadlines"])
const MAX_TAIL_STATE_BYTES = 256 * 1024

/** Tables synchronized per thread (excluding owner-local timers, command watches, and PR watches). */
export const SYNCED_TABLES: readonly { table: string; slugColumns: readonly string[] }[] = [
  { table: "session", slugColumns: ["slug"] },
  { table: "thread_question", slugColumns: ["thread_slug"] },
  { table: "thread_done", slugColumns: ["thread_slug"] },
  { table: "thread_link", slugColumns: ["thread_slug"] },
  { table: "thread_reaction", slugColumns: ["thread_slug"] },
  { table: "subagent_steer", slugColumns: ["thread_slug"] },
  { table: "retired_op", slugColumns: ["slug"] },
  { table: "thread_spinoff", slugColumns: ["parent_slug", "child_slug"] },
]

/**
 * `session` columns that are strictly machine-local runtime state or owner-only automation.
 * Excluded from `rowHash`, stripped on export, preserved on existing local rows, and defaulted on new rows.
 */
export const LOCAL_ONLY_SESSION_COLUMNS = new Set([
  "project_id",
  "runtime_generation",
  "runtime_control",
  "runtime_control_revision",
  "profile_pending_model",
  "profile_pending_effort",
  "profile_revision",
  "profile_handoff",
  "permission_mode",
  "permission_pending",
  "permission_set_at",
  "control_error",
  "delivery_ledger",
  "recurring_prompt",
  "recurring_on_rest",
  "recurring_on_schedule",
  "recurring_on_compact",
  "recurring_interval_ms",
  "recurring_armed_at",
  "recurring_rest_fired_at",
  "recurring_schedule_fired_at",
  "recurring_compact_fired_at",
  "recurring_max_runs",
  "recurring_for_ms",
  "recurring_until_at",
  "recurring_runs",
  "recurring_run_anchor",
  "recurring_stop_reason",
  "recurring_stopped_at",
  "deadline_at",
  "deadline_set_at",
  "deadline_set_by",
  "deadline_stage",
  "snooze_prompt",
  "signoff_nudges",
  "signoff_nudge_anchor",
  "park_bumps",
  "park_bump_anchor",
  "schedule_id",
  "peers_told",
  "moved_to",
  "moved_from",
])

export type SyncProjectInfo = {
  id: string
  key: string
  name: string
  dir: string
  workDir: string
  stateDir: string
  home: boolean
}

export type SyncFileEntry = {
  root: BundleRoot
  rel: string
  size: number
  sha256: string
  mode: number
  appendable?: boolean
}

export type SyncHaveFile = {
  size: number
  sha256: string
}

export type SyncCatalogThread = {
  slug: string
  sessionId: string
  backend: string
  acpAgent?: string
  agentSessionId?: string
  held: boolean
  active: boolean
  movedAway?: boolean
  partialActive?: boolean
  ownerId: string
  ownerName: string
  ownerEpoch: number
  transcriptActivityMs: number
  metaUpdatedMs: number
  rowHash: string
  filesDigest: string
  totalBytes: number
}

export type SyncCatalogTombstone = {
  transcriptId: string
  slug: string
  forgottenAt: string
}

export type SyncProjectCatalog = {
  key: string
  identities: string[]
  home: boolean
  threads: SyncCatalogThread[]
  tombstones: SyncCatalogTombstone[]
}

export type SyncDiffAction = {
  slug: string
  metadataOnly: boolean
}

export type SyncProjectDiff = {
  pull: SyncDiffAction[]
  push: SyncDiffAction[]
  applyLocalTombstones: SyncCatalogTombstone[]
  pushTombstones: SyncCatalogTombstone[]
}

export type SyncFileTransfer = {
  root: BundleRoot
  rel: string
  mode: number
  originSize: number
  originSha256: string
  transfer: "full" | "append"
  baseSize?: number
  baseSha256?: string
  payloadSize: number
  mtimeMs?: number
}

export type SyncTailStatePayload = {
  foldSchema: string
  offsetBytes: number
  originFileSize: number
  transcriptRoot: BundleRoot
  transcriptRel: string
  state: string
}

export type SyncThreadManifest = {
  v: 1
  kind: "thread-sync"
  createdAt: string
  from: {
    peerId: string
    peerName: string
    home: string
    platform: string
    realWorkDir?: string
    agyHome?: string
    realAgyHome?: string
    codexHome?: string
  }
  project: {
    name: string
    workDir: string
    stateDir: string
    bucket: string
    home: boolean
  }
  thread: {
    slug: string
    sessionId: string
    transcriptIds: string[]
    backend: string
    acpAgent?: string
    agentSessionId?: string
    held: boolean
    active: boolean
    ownerId: string
    ownerName: string
    ownerEpoch: number
    transcriptActivityMs: number
    metaUpdatedMs: number
  }
  rows: Record<string, Record<string, unknown>[]>
  allFiles: SyncFileEntry[]
  transfers: SyncFileTransfer[]
  files: BundleFile[]
  tailState?: SyncTailStatePayload
  metadataOnly?: boolean
  /** True when the sender omitted heavy live SQLite DBs because the thread is mid-turn. */
  partialActive?: boolean
}

export type BuildProjectCatalogInput = {
  db: Database
  project: SyncProjectInfo
  bucketOf: (sessionId: string) => string
  home: string
  selfId: string
  selfName: string
  syncStore: PeerSyncStore
  isThreadActive: (row: SessionRow) => boolean
  identities: string[]
  agyHome?: string
  codexHome?: string
}

export type PackThreadSyncInput = {
  db: Database
  project: SyncProjectInfo
  bucket: string
  slug: string
  home: string
  selfId: string
  selfName: string
  syncStore: PeerSyncStore
  isThreadActive: (row: SessionRow) => boolean
  haveFiles?: Record<string, SyncHaveFile>
  metadataOnly?: boolean
  agyHome?: string
  codexHome?: string
}

export type PackedThreadSync = {
  manifest: SyncThreadManifest
  blob: Buffer
  transferredBytes: number
  skippedFiles: number
  appendedFiles: number
}

export type ApplyThreadSyncInput = {
  scope: ProjectScope
  project: SyncProjectInfo
  bucket: string
  home: string
  selfId: string
  selfName: string
  peer: { id: string; name: string }
  syncStore: PeerSyncStore
  isLocalActive: (row: SessionRow) => boolean
  /** Called before overwriting files of an existing resting thread so idle daemons release file handles. */
  beforeReplaceFiles?: (row: SessionRow) => Promise<void>
  manifest: SyncThreadManifest
  files: readonly { file: BundleFile; data: Buffer }[]
  agyHome?: string
  codexHome?: string
}

export type ApplyThreadSyncSkipCode = "different-session" | "local-active" | "peer-ahead"

export type ApplyThreadSyncResult =
  | { ok: true; slug: string; changedFiles: number; appendedFiles: number; tailCacheSeeded: boolean; mergedAhead?: boolean }
  | { needFullFiles: true; reason: string }
  | { skipped: true; reason: string; skipCode?: ApplyThreadSyncSkipCode }
  | { refused: string }

export type ApplyTombstonesInput = {
  scope: ProjectScope
  projectKey: string
  syncStore: PeerSyncStore
  tombstones: readonly SyncCatalogTombstone[]
  isLocalActive: (row: SessionRow) => boolean
  forgetSession: (slug: string) => SessionRow | undefined
}

export type PlanSyncDiffInput = {
  local: SyncProjectCatalog
  remote: SyncProjectCatalog
  selfId: string
  peerId: string
}

type CollectedFile = {
  root: BundleRoot
  rel: string
  absPath: string
  mode: number
  appendable: boolean
  sqliteSnapshot?: boolean
  digest: CachedFileDigest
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

function columnsOf(db: Database, table: string): Set<string> {
  return new Set(db.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map((column) => column.name))
}

function parseIsoMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string" || !value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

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

export function isSyncableRow(row: SessionRow): boolean {
  if (isHeldRow(row)) return true
  return movableBackendOf(row) !== undefined
}

function syncableBackendOf(row: SessionRow): MovableBackend | "held" | undefined {
  if (isHeldRow(row)) return "held"
  return movableBackendOf(row)
}

function stripLocalSessionColumns(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (!LOCAL_ONLY_SESSION_COLUMNS.has(key)) out[key] = value
  }
  return out
}

function syncedTableWhere(table: string, slugColumns: readonly string[]): string {
  if (table === "thread_spinoff") {
    // A remote spinoff (`peer_id IS NOT NULL`) belongs solely to its parent thread on the machine that
    // dispatched it — never to a synced copy of its remote child sharing the same project.
    return "parent_slug = @slug OR (peer_id IS NULL AND child_slug = @slug)"
  }
  return slugColumns.map((column) => `${column} = @slug`).join(" OR ")
}

function syncableRowsOf(db: Database, projectId: string, slug: string): Record<string, Record<string, unknown>[]> {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const { table, slugColumns } of SYNCED_TABLES) {
    if (!tableExists(db, table)) {
      out[table] = []
      continue
    }
    const where = syncedTableWhere(table, slugColumns)
    const rows = db
      .prepare<Record<string, string>, Record<string, unknown>>(`SELECT * FROM ${table} WHERE project_id = @project AND (${where})`)
      .all({ project: projectId, slug })
    out[table] = rows
      .filter((row) => table !== "thread_spinoff" || row.child_project_id == null || row.child_project_id === projectId)
      .map(({ project_id: _project, ...rest }) => {
        if (table === "session") return stripLocalSessionColumns(rest)
        if (table === "thread_spinoff") {
          const next: Record<string, unknown> = rest.child_project_id === projectId ? { ...rest, child_project_id: null } : { ...rest }
          // Remote waiting and local poll timestamps stay on the owner machine so only one machine polls a
          // remote spinoff and routine polls never churn `rowHash`.
          if (next.remote_waiting) next.remote_waiting = 0
          if (next.remote_checked_at != null) next.remote_checked_at = null
          return next
        }
        return rest
      })
  }
  return out
}

function canonicalizeForHash(
  rows: Record<string, Record<string, unknown>[]>,
  workDir: string,
  home: string,
): string {
  const canonicalMaps: PrefixMap[] = [
    { from: workDir, to: "$WORK" },
    { from: home, to: "$HOME" },
  ]
  const normalized: Record<string, unknown[]> = {}
  for (const { table } of SYNCED_TABLES) {
    const entries = (rows[table] ?? []).map((row) => {
      const next: Record<string, unknown> = {}
      for (const key of Object.keys(row).sort()) {
        let value = row[key]
        if (table === "thread_link" && key === "target" && row.kind === "file" && typeof value === "string") {
          value = mapPrefix(value, canonicalMaps)
        }
        next[key] = value ?? null
      }
      return next
    })
    entries.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    normalized[table] = entries
  }
  return JSON.stringify(normalized)
}

function computeRowHash(
  rows: Record<string, Record<string, unknown>[]>,
  workDir: string,
  home: string,
): string {
  return sha256Hex(canonicalizeForHash(rows, workDir, home)).slice(0, 32)
}

function computeFilesDigest(files: readonly { root: BundleRoot; rel: string; size: number; sha256: string }[]): string {
  const canonical = [...files]
    .sort((a, b) => `${a.root}:${a.rel}`.localeCompare(`${b.root}:${b.rel}`))
    .map((f) => `${f.root}\0${f.rel}\0${f.size}\0${f.sha256}`)
    .join("\n")
  return sha256Hex(canonical).slice(0, 32)
}

function computeMetaUpdatedMs(
  session: SessionRow,
  rows: Record<string, Record<string, unknown>[]>,
): number {
  let maxMs = Math.max(
    parseIsoMs(session.spawned_at),
    parseIsoMs(session.rested_at),
    parseIsoMs(session.last_read_at),
    parseIsoMs(session.seen_at),
    parseIsoMs(session.interacted_at),
    parseIsoMs(session.pinned_at),
    parseIsoMs(session.snooze_set_at),
    parseIsoMs(session.status_at),
    parseIsoMs(session.queued_at),
    parseIsoMs(session.profile_set_at),
    parseIsoMs(session.bg_snooze_rested_at),
    parseIsoMs(session.unparked_rested_at),
  )
  for (const table of ["thread_question", "thread_done", "thread_link", "thread_reaction", "subagent_steer", "retired_op", "thread_spinoff"]) {
    for (const row of rows[table] ?? []) {
      for (const col of ["created_at", "updated_at", "answered_at", "settled_at", "retired_at", "at", "told_at", "remote_settled_at"]) {
        const ms = parseIsoMs(row[col])
        if (ms > maxMs) maxMs = ms
      }
    }
  }
  return maxMs
}

type CollectFilesInput = {
  project: SyncProjectInfo
  bucket: string
  row: SessionRow
  home: string
  syncStore: PeerSyncStore
  active: boolean
  agyHome?: string
  codexHome?: string
}

function collectThreadFiles(input: CollectFilesInput): { files: CollectedFile[]; partialActive: boolean } {
  const { project, bucket, row, home, syncStore, active } = input
  const backend = syncableBackendOf(row)
  if (!backend) return { files: [], partialActive: false }

  const files: CollectedFile[] = []
  const seenKeys = new Set<string>()
  const transcriptPathsForAttachments: string[] = []
  let partialActive = false

  const addFile = (
    root: BundleRoot,
    rel: string,
    absPath: string,
    opts: { appendable?: boolean; sqliteSnapshot?: boolean } = {},
  ) => {
    const key = `${root}:${rel}`
    if (seenKeys.has(key) || !safeRelativePath(rel)) return
    let mode = 0o600
    try {
      mode = statSync(absPath).mode & 0o777
    } catch {
      return
    }
    const digest = syncStore.hashLocalFile({
      projectKey: project.key,
      slug: row.slug,
      root,
      rel,
      absPath,
      ...(opts.sqliteSnapshot
        ? {
            statSample: () => sqliteStatSample(absPath),
            readBytes: () => snapshotSqliteFile(absPath),
          }
        : {}),
    })
    if (!digest) return
    seenKeys.add(key)
    files.push({
      root,
      rel,
      absPath,
      mode,
      appendable: opts.appendable === true,
      ...(opts.sqliteSnapshot ? { sqliteSnapshot: true } : {}),
      digest,
    })
  }

  if (backend === "claude") {
    const transcriptIds = transcriptIdsOf(row)
    const bucketDir = join(home, ".claude", "projects", bucket)
    for (const id of transcriptIds) {
      const transcript = join(bucketDir, `${id}.jsonl`)
      if (existsSync(transcript)) {
        addFile("claude", `${id}.jsonl`, transcript, { appendable: true })
        transcriptPathsForAttachments.push(transcript)
      }
      const sessionDir = join(bucketDir, id)
      for (const rel of walkFiles(sessionDir, SESSION_DIR_SKIP)) {
        addFile("claude", `${id}/${rel}`, join(sessionDir, rel), { appendable: rel.endsWith(".jsonl") })
      }
    }
  } else if (backend === "antigravity" && row.agent_session_id && SESSION_ID.test(row.agent_session_id)) {
    const acpPath = acpTranscriptPath(project.stateDir, row.session_id)
    if (existsSync(acpPath)) {
      addFile("acp", `${row.session_id}.jsonl`, acpPath, { appendable: true })
      transcriptPathsForAttachments.push(acpPath)
    }
    const agyHome = resolveAgyHome(home, input.agyHome)
    const convDb = join(agyHome, "conversations", `${row.agent_session_id}.db`)
    if (existsSync(convDb)) {
      if (active) {
        // Avoid heavy WAL-checkpoint copies of a 30–100 MB conversation DB mid-turn; sync once at rest.
        partialActive = true
      } else {
        const beforeCount = files.length
        addFile("agy", `conversations/${row.agent_session_id}.db`, convDb, { sqliteSnapshot: true })
        if (files.length === beforeCount) {
          // Local DB could not be snapshotted (e.g. corrupt): mark partial so this copy never
          // advertises a complete file set over a healthy peer copy.
          partialActive = true
        }
      }
    }
    const annotation = join(agyHome, "annotations", `${row.agent_session_id}.pbtxt`)
    if (existsSync(annotation)) addFile("agy", `annotations/${row.agent_session_id}.pbtxt`, annotation)
    const brainDir = join(agyHome, "brain", row.agent_session_id)
    for (const rel of walkFiles(brainDir)) {
      const full = join(brainDir, rel)
      addFile("agy", `brain/${row.agent_session_id}/${rel}`, full, { appendable: rel.endsWith(".jsonl") })
      if (rel === ".system_generated/logs/transcript.jsonl") transcriptPathsForAttachments.push(full)
    }
  } else if (backend === "codex" && row.agent_session_id && SESSION_ID.test(row.agent_session_id)) {
    const codexHome = resolveCodexHome(home, input.codexHome)
    const rolloutPath = findRolloutById(row.agent_session_id, codexHome)
    if (rolloutPath && existsSync(rolloutPath)) {
      const rel = relative(join(codexHome, "sessions"), rolloutPath).split(sep).join("/")
      if (safeRelativePath(rel) && basename(rel).endsWith(`-${row.agent_session_id}.jsonl`)) {
        addFile("codex", rel, rolloutPath, { appendable: true })
        transcriptPathsForAttachments.push(rolloutPath)
      }
    }
  }

  // Worker scratch notes (bounded so a single giant temp dump never blocks the rest of the board).
  const scratchDir = join(project.dir, ".ntwine", "threads", row.session_id)
  let scratchBytes = 0
  for (const rel of walkFiles(scratchDir)) {
    const full = join(scratchDir, rel)
    let size = 0
    try {
      size = statSync(full).size
    } catch {
      continue
    }
    if (scratchBytes + size > SCRATCH_MAX_BYTES) continue
    scratchBytes += size
    addFile("scratch", rel, full)
  }

  // Prompt attachments cited in this thread's transcript(s). Match `/attachments/<name>` regardless of
  // which machine's stateDir prefix appeared in the transcript (e.g. unrelocated Antigravity brain logs).
  const attachmentsDir = join(project.stateDir, "attachments")
  if (existsSync(attachmentsDir)) {
    const cited = new Set<string>()
    const marker = "/attachments/"
    for (const tPath of transcriptPathsForAttachments) {
      let text: string
      try {
        text = readFileSync(tPath, "utf8")
      } catch {
        continue
      }
      for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + marker.length)) {
        const name = /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(text.slice(at + marker.length))?.[0]
        if (name && ATTACHMENT_NAME.test(name)) cited.add(name)
      }
    }
    for (const name of [...cited].sort()) {
      const full = join(attachmentsDir, name)
      if (existsSync(full)) addFile("attachments", name, full)
    }
  }

  if (!partialActive) {
    syncStore.pruneMissingFiles(project.key, row.slug, seenKeys)
  }
  return { files, partialActive }
}

/** Build the lightweight catalog of all syncable threads and tombstones in one project. */
export function buildProjectCatalog(input: BuildProjectCatalogInput): SyncProjectCatalog {
  const { db, project, bucketOf, home, selfId, selfName, syncStore, isThreadActive, identities } = input
  const sessions = db
    .prepare<[string], SessionRow>("SELECT * FROM session WHERE project_id = ?")
    .all(project.id)

  const threads: SyncCatalogThread[] = []
  for (const row of sessions) {
    if (!isSyncableRow(row)) continue
    const active = isThreadActive(row)
    const held = isHeldRow(row)
    const movedAway = movedStamp(row.moved_to) !== undefined
    const bucket = bucketOf(row.session_id)
    const rows = syncableRowsOf(db, project.id, row.slug)
    const collected = collectThreadFiles({
      project,
      bucket,
      row,
      home,
      syncStore,
      active,
      ...(input.agyHome ? { agyHome: input.agyHome } : {}),
      ...(input.codexHome ? { codexHome: input.codexHome } : {}),
    })
    const { files } = collected
    const syncRec = syncStore.getThreadSync(project.key, row.slug)
    const matchedSyncRec = syncRec && syncRec.sessionId === row.session_id ? syncRec : undefined
    const ownerId = matchedSyncRec ? matchedSyncRec.ownerPeerId : selfId
    const ownerName = matchedSyncRec ? matchedSyncRec.ownerPeerName : selfName
    const ownerEpoch = matchedSyncRec ? matchedSyncRec.ownerEpoch : 1
    const partialActive = collected.partialActive || matchedSyncRec?.partialActive === true

    const maxFileMtimeMs = files.reduce((acc, file) => Math.max(acc, file.digest.localMtimeMs), 0)
    const transcriptActivityMs = Math.max(parseIsoMs(row.spawned_at), parseIsoMs(row.rested_at), maxFileMtimeMs)
    const metaUpdatedMs = computeMetaUpdatedMs(row, rows)
    const rowHash = computeRowHash(rows, project.workDir, home)
    const filesDigest = computeFilesDigest(
      files.map((f) => ({ root: f.root, rel: f.rel, size: f.digest.originSize, sha256: f.digest.originSha256 })),
    )
    const totalBytes = files.reduce((sum, f) => sum + f.digest.originSize, 0)

    threads.push({
      slug: row.slug,
      sessionId: row.session_id,
      backend: row.backend ?? "claude",
      ...(row.acp_agent ? { acpAgent: row.acp_agent } : {}),
      ...(row.agent_session_id ? { agentSessionId: row.agent_session_id } : {}),
      held,
      active,
      ...(movedAway ? { movedAway: true } : {}),
      ...(partialActive ? { partialActive: true } : {}),
      ownerId,
      ownerName,
      ownerEpoch,
      transcriptActivityMs,
      metaUpdatedMs,
      rowHash,
      filesDigest,
      totalBytes,
    })
  }

  const tombstones: SyncCatalogTombstone[] = tableExists(db, "tombstone")
    ? db
        .prepare<[string], { transcript_id: string; slug: string; forgotten_at: string }>(
          "SELECT transcript_id, slug, forgotten_at FROM tombstone WHERE project_id = ?",
        )
        .all(project.id)
        .map((row) => ({ transcriptId: row.transcript_id, slug: row.slug, forgottenAt: row.forgotten_at }))
    : []

  return {
    key: project.key,
    identities,
    home: project.home,
    threads,
    tombstones,
  }
}

/** Deterministic bidirectional diff between local and remote project catalogs. */
export function planSyncDiff(input: PlanSyncDiffInput): SyncProjectDiff {
  const { local, remote, selfId, peerId } = input
  const localBySlug = new Map(local.threads.map((t) => [t.slug, t]))
  const remoteBySlug = new Map(remote.threads.map((t) => [t.slug, t]))
  const localTombByTid = new Map(local.tombstones.map((t) => [t.transcriptId, t]))
  const remoteTombByTid = new Map(remote.tombstones.map((t) => [t.transcriptId, t]))

  const pull: SyncDiffAction[] = []
  const push: SyncDiffAction[] = []
  const applyLocalTombstones: SyncCatalogTombstone[] = []
  const pushTombstones: SyncCatalogTombstone[] = []

  const tombFor = (t: SyncCatalogThread, map: Map<string, SyncCatalogTombstone>): SyncCatalogTombstone | undefined =>
    map.get(t.sessionId) ?? (t.agentSessionId ? map.get(t.agentSessionId) : undefined)

  const slugs = new Set([...localBySlug.keys(), ...remoteBySlug.keys()])
  for (const slug of [...slugs].sort()) {
    const l = localBySlug.get(slug)
    const r = remoteBySlug.get(slug)

    if (l && !r) {
      const rt = tombFor(l, remoteTombByTid)
      if (rt && !l.active && parseIsoMs(rt.forgottenAt) >= l.transcriptActivityMs) {
        applyLocalTombstones.push(rt)
      } else if (!l.movedAway) {
        push.push({ slug, metadataOnly: false })
      }
      continue
    }

    if (!l && r) {
      const lt = tombFor(r, localTombByTid)
      if (lt && !r.active && parseIsoMs(lt.forgottenAt) >= r.transcriptActivityMs) {
        pushTombstones.push(lt)
      } else if (!r.movedAway) {
        pull.push({ slug, metadataOnly: false })
      }
      continue
    }

    if (!l || !r) continue

    // Different session_ids sharing one slug: refuse to clobber an unrelated conversation.
    if (l.sessionId !== r.sessionId) continue

    // An explicit moved-away stub never overwrites a live copy on the other machine.
    if (l.movedAway && !r.movedAway) continue
    if (r.movedAway && !l.movedAway) continue

    // Identical rows, files, and ownership: nothing to do.
    if (l.rowHash === r.rowHash && l.filesDigest === r.filesDigest && l.ownerEpoch === r.ownerEpoch && l.ownerId === r.ownerId) continue

    // Active thread always wins over a resting copy; never overwrite an active thread.
    if (l.active && !r.active) {
      push.push({ slug, metadataOnly: l.filesDigest === r.filesDigest })
      continue
    }
    if (r.active && !l.active) {
      pull.push({ slug, metadataOnly: l.filesDigest === r.filesDigest })
      continue
    }
    if (l.active && r.active) continue

    // Both resting. If files match, only metadata differs — sync rows only (0 file bytes).
    if (l.filesDigest === r.filesDigest) {
      if (l.metaUpdatedMs !== r.metaUpdatedMs) {
        if (l.metaUpdatedMs > r.metaUpdatedMs) push.push({ slug, metadataOnly: true })
        else pull.push({ slug, metadataOnly: true })
      } else if (l.ownerEpoch !== r.ownerEpoch) {
        if (l.ownerEpoch > r.ownerEpoch) push.push({ slug, metadataOnly: true })
        else pull.push({ slug, metadataOnly: true })
      } else if (selfId > peerId) {
        push.push({ slug, metadataOnly: true })
      } else {
        pull.push({ slug, metadataOnly: true })
      }
      continue
    }

    // Files differ (new turns or edits): higher ownerEpoch wins; at the same epoch, an agreed owner
    // beats its replica (so a replica that received a partial active snapshot or a newer writeFileSync
    // mtime never rolls back its owner), then complete beats partialActive, then newer transcriptActivityMs.
    if (l.ownerEpoch !== r.ownerEpoch) {
      if (l.ownerEpoch > r.ownerEpoch) push.push({ slug, metadataOnly: false })
      else pull.push({ slug, metadataOnly: false })
    } else if (l.ownerId === selfId && r.ownerId === selfId) {
      push.push({ slug, metadataOnly: false })
    } else if (l.ownerId === peerId && r.ownerId === peerId) {
      pull.push({ slug, metadataOnly: false })
    } else if (Boolean(l.partialActive) !== Boolean(r.partialActive)) {
      if (!l.partialActive) push.push({ slug, metadataOnly: false })
      else pull.push({ slug, metadataOnly: false })
    } else if (l.transcriptActivityMs !== r.transcriptActivityMs) {
      if (l.transcriptActivityMs > r.transcriptActivityMs) push.push({ slug, metadataOnly: false })
      else pull.push({ slug, metadataOnly: false })
    } else if (l.totalBytes !== r.totalBytes) {
      if (l.totalBytes > r.totalBytes) push.push({ slug, metadataOnly: false })
      else pull.push({ slug, metadataOnly: false })
    } else if (selfId > peerId) {
      push.push({ slug, metadataOnly: false })
    } else {
      pull.push({ slug, metadataOnly: false })
    }
  }

  return { pull, push, applyLocalTombstones, pushTombstones }
}

function readTailStateForSync(
  db: Database,
  projectId: string,
  slug: string,
  transcriptFile: CollectedFile | undefined,
): SyncTailStatePayload | undefined {
  if (!transcriptFile || !tableExists(db, "tail_state")) return undefined
  const row = db
    .prepare<[string, string], { offset_bytes: number; size_bytes: number; fold_schema: string; state: string }>(
      "SELECT offset_bytes, size_bytes, fold_schema, state FROM tail_state WHERE project_id = ? AND slug = ?",
    )
    .get(projectId, slug)
  if (!row || !row.state || row.state.length > MAX_TAIL_STATE_BYTES) return undefined
  // Only carry tail_state when folded cleanly to EOF of the transcript on disk.
  if (row.offset_bytes <= 0 || row.offset_bytes !== row.size_bytes) return undefined
  if (row.size_bytes !== transcriptFile.digest.localSize) return undefined
  return {
    foldSchema: row.fold_schema,
    offsetBytes: row.offset_bytes,
    originFileSize: row.size_bytes,
    transcriptRoot: transcriptFile.root,
    transcriptRel: transcriptFile.rel,
    state: row.state,
  }
}

/** Return the local `haveFiles` map (origin sizes/hashes) for incremental sync negotiation. */
export function haveFilesForThread(syncStore: PeerSyncStore, projectKey: string, slug: string): Record<string, SyncHaveFile> {
  const out: Record<string, SyncHaveFile> = {}
  for (const cached of syncStore.listCachedFiles(projectKey, slug)) {
    out[`${cached.root}:${cached.rel}`] = { size: cached.originSize, sha256: cached.originSha256 }
  }
  return out
}

/** Pack an incremental delta bundle for ONE thread against the peer's `haveFiles`. */
export function packThreadSync(input: PackThreadSyncInput): PackedThreadSync {
  const { db, project, bucket, slug, home, selfId, selfName, syncStore, isThreadActive } = input
  const session = db
    .prepare<[string, string], SessionRow>("SELECT * FROM session WHERE project_id = ? AND slug = ?")
    .get(project.id, slug)
  if (!session) throw new Error(`Thread @${slug} was not found`)
  if (!isSyncableRow(session)) throw new Error(`Thread @${slug} uses a backend that cannot be synced`)

  const active = isThreadActive(session)
  const held = isHeldRow(session)
  const rows = syncableRowsOf(db, project.id, slug)
  const transcriptIds = transcriptIdsOf(session)
  const metadataOnly = input.metadataOnly === true

  const collected = metadataOnly
    ? { files: [] as CollectedFile[], partialActive: false }
    : collectThreadFiles({
        project,
        bucket,
        row: session,
        home,
        syncStore,
        active,
        ...(input.agyHome ? { agyHome: input.agyHome } : {}),
        ...(input.codexHome ? { codexHome: input.codexHome } : {}),
      })

  const have = input.haveFiles ?? {}
  const allFiles: SyncFileEntry[] = []
  const transfers: SyncFileTransfer[] = []
  const bundleFiles: BundleFile[] = []
  const contents: Buffer[] = []
  let skippedFiles = 0
  let appendedFiles = 0
  let totalPayloadBytes = 0

  for (const file of collected.files) {
    const key = `${file.root}:${file.rel}`
    allFiles.push({
      root: file.root,
      rel: file.rel,
      size: file.digest.originSize,
      sha256: file.digest.originSha256,
      mode: file.mode,
      ...(file.appendable ? { appendable: true } : {}),
    })

    const peerHas = have[key]
    if (peerHas && peerHas.size === file.digest.originSize && peerHas.sha256 === file.digest.originSha256) {
      skippedFiles++
      continue
    }

    const fullData = file.sqliteSnapshot ? snapshotSqliteFile(file.absPath) : readFileSync(file.absPath)
    // Check if an append-only JSONL file grew strictly by appending complete lines after the peer's exact prefix.
    if (
      file.appendable &&
      peerHas &&
      peerHas.size > 0 &&
      peerHas.size < fullData.length &&
      fullData[peerHas.size - 1] === 0x0a &&
      sha256Hex(fullData.subarray(0, peerHas.size)) === peerHas.sha256
    ) {
      const delta = fullData.subarray(peerHas.size)
      if (totalPayloadBytes + delta.length > BUNDLE_MAX_BYTES) {
        throw new Error(`Thread @${slug} delta exceeds sync size limit`)
      }
      totalPayloadBytes += delta.length
      transfers.push({
        root: file.root,
        rel: file.rel,
        mode: file.mode,
        originSize: fullData.length,
        originSha256: sha256Hex(fullData),
        transfer: "append",
        baseSize: peerHas.size,
        baseSha256: peerHas.sha256,
        payloadSize: delta.length,
        mtimeMs: file.digest.localMtimeMs,
      })
      bundleFiles.push({ root: file.root, rel: file.rel, size: delta.length, mode: file.mode })
      contents.push(delta)
      appendedFiles++
      continue
    }

    if (totalPayloadBytes + fullData.length > BUNDLE_MAX_BYTES) {
      throw new Error(`Thread @${slug} exceeds sync size limit`)
    }
    totalPayloadBytes += fullData.length
    const fullSha = sha256Hex(fullData)
    const unchangedRelocated = fullSha === file.digest.localSha256
    transfers.push({
      root: file.root,
      rel: file.rel,
      mode: file.mode,
      originSize: unchangedRelocated ? file.digest.originSize : fullData.length,
      originSha256: unchangedRelocated ? file.digest.originSha256 : fullSha,
      transfer: "full",
      payloadSize: fullData.length,
      mtimeMs: file.digest.localMtimeMs,
    })
    bundleFiles.push({ root: file.root, rel: file.rel, size: fullData.length, mode: file.mode })
    contents.push(fullData)
  }

  const syncRec = syncStore.getThreadSync(project.key, slug)
  const matchedSyncRec = syncRec && syncRec.sessionId === session.session_id ? syncRec : undefined
  if (!matchedSyncRec) {
    syncStore.upsertThreadSync({
      projectKey: project.key,
      slug,
      sessionId: session.session_id,
      ownerPeerId: selfId,
      ownerPeerName: selfName,
      ownerEpoch: 1,
      pathNotePending: false,
      partialActive: false,
    })
  }
  const ownerId = matchedSyncRec ? matchedSyncRec.ownerPeerId : selfId
  const ownerName = matchedSyncRec ? matchedSyncRec.ownerPeerName : selfName
  const ownerEpoch = matchedSyncRec ? matchedSyncRec.ownerEpoch : 1
  const partialActive = collected.partialActive || matchedSyncRec?.partialActive === true
  const maxFileMtimeMs = collected.files.reduce((acc, f) => Math.max(acc, f.digest.localMtimeMs), 0)
  const transcriptActivityMs = Math.max(parseIsoMs(session.spawned_at), parseIsoMs(session.rested_at), maxFileMtimeMs)
  const metaUpdatedMs = computeMetaUpdatedMs(session, rows)

  const primaryTranscript = collected.files.find(
    (f) =>
      (f.root === "claude" && f.rel === `${session.transcript_id ?? session.session_id}.jsonl`) ||
      (f.root === "acp" && f.rel === `${session.session_id}.jsonl`) ||
      f.root === "codex",
  )
  const tailState = metadataOnly || active
    ? undefined
    : readTailStateForSync(db, project.id, slug, primaryTranscript)

  const fromExtra: Partial<SyncThreadManifest["from"]> = {}
  const realWorkDir = realpathOr(project.workDir)
  if (realWorkDir !== project.workDir) fromExtra.realWorkDir = realWorkDir
  const movable = movableBackendOf(session)
  if (movable === "antigravity") {
    const agyHome = resolveAgyHome(home, input.agyHome)
    fromExtra.agyHome = agyHome
    const realAgyHome = realpathOr(agyHome)
    if (realAgyHome !== agyHome) fromExtra.realAgyHome = realAgyHome
  } else if (movable === "codex") {
    fromExtra.codexHome = resolveCodexHome(home, input.codexHome)
  }

  const manifest: SyncThreadManifest = {
    v: 1,
    kind: "thread-sync",
    createdAt: new Date().toISOString(),
    from: { peerId: selfId, peerName: selfName, home, platform: process.platform, ...fromExtra },
    project: { name: project.name, workDir: project.workDir, stateDir: project.stateDir, bucket, home: project.home },
    thread: {
      slug,
      sessionId: session.session_id,
      transcriptIds,
      backend: session.backend ?? "claude",
      ...(session.acp_agent ? { acpAgent: session.acp_agent } : {}),
      ...(session.agent_session_id ? { agentSessionId: session.agent_session_id } : {}),
      held,
      active,
      ownerId,
      ownerName,
      ownerEpoch,
      transcriptActivityMs,
      metaUpdatedMs,
    },
    rows,
    allFiles,
    transfers,
    files: bundleFiles,
    ...(tailState ? { tailState } : {}),
    ...(metadataOnly ? { metadataOnly: true } : {}),
    ...(partialActive ? { partialActive: true } : {}),
  }

  const blob = packBundle(manifest, contents)
  return { manifest, blob, transferredBytes: blob.length, skippedFiles, appendedFiles }
}

/** Validate a received sync manifest before acting on it. */
export function parseSyncManifest(value: Record<string, unknown>): SyncThreadManifest | undefined {
  const m = value as Partial<SyncThreadManifest>
  const str = (v: unknown): v is string => typeof v === "string"
  const optStr = (v: unknown): boolean => v === undefined || typeof v === "string"
  if (m.v !== 1 || m.kind !== "thread-sync" || !str(m.createdAt)) return undefined
  if (!m.from || !str(m.from.peerId) || !str(m.from.peerName) || !str(m.from.home) || !str(m.from.platform)) return undefined
  if (!optStr(m.from.realWorkDir) || !optStr(m.from.agyHome) || !optStr(m.from.realAgyHome) || !optStr(m.from.codexHome)) return undefined
  if (!m.project || !str(m.project.name) || !str(m.project.workDir) || !str(m.project.stateDir) || !str(m.project.bucket) || typeof m.project.home !== "boolean") return undefined
  if (!m.thread || !ThreadSlug.safeParse(m.thread.slug).success || !str(m.thread.sessionId) || !SESSION_ID.test(m.thread.sessionId)) return undefined
  if (!Array.isArray(m.thread.transcriptIds) || !m.thread.transcriptIds.every((id) => str(id) && SESSION_ID.test(id))) return undefined
  if (!str(m.thread.backend) || !optStr(m.thread.acpAgent)) return undefined
  if (m.thread.agentSessionId !== undefined && (!str(m.thread.agentSessionId) || !SESSION_ID.test(m.thread.agentSessionId))) return undefined
  if (typeof m.thread.held !== "boolean" || typeof m.thread.active !== "boolean") return undefined
  if (!str(m.thread.ownerId) || !str(m.thread.ownerName) || typeof m.thread.ownerEpoch !== "number") return undefined
  if (!m.rows || typeof m.rows !== "object" || !Array.isArray(m.rows.session) || m.rows.session.length !== 1) return undefined
  const session = m.rows.session[0]!
  if (session.slug !== m.thread.slug || session.session_id !== m.thread.sessionId) return undefined
  if (!Array.isArray(m.allFiles) || !Array.isArray(m.transfers) || !Array.isArray(m.files)) return undefined
  if (m.transfers.length !== m.files.length) return undefined
  return m as SyncThreadManifest
}

function destPathFor(
  root: BundleRoot,
  rel: string,
  paths: { bucketDir: string; stateDir: string; agyHome: string; codexHome: string; scratchDir: string },
): string | undefined {
  switch (root) {
    case "claude": return join(paths.bucketDir, rel)
    case "acp": return join(paths.stateDir, ACP_TRANSCRIPT_DIR, rel)
    case "agy": return join(paths.agyHome, rel)
    case "codex": return join(paths.codexHome, "sessions", rel)
    case "scratch": return join(paths.scratchDir, rel)
    case "attachments": return join(paths.stateDir, "attachments", rel)
    default: return undefined
  }
}

function relocateTailStateJson(
  rawState: string,
  destOffset: number,
  rules: RelocationRules,
): string | undefined {
  const decoded = decodeTailState(rawState)
  if (!decoded) return undefined
  const walkValue = (val: unknown): unknown => {
    if (typeof val === "string") {
      let out = mapPrefix(val, rules.cwd)
      for (const { from, to } of rules.refs) {
        if (from && from !== to && out.includes(from)) out = out.split(from).join(to)
      }
      return out
    }
    if (Array.isArray(val)) return val.map(walkValue)
    if (val instanceof Map) {
      const next = new Map<unknown, unknown>()
      for (const [k, v] of val.entries()) next.set(k, walkValue(v))
      return next
    }
    if (val instanceof Set) {
      const next = new Set<unknown>()
      for (const item of val.values()) next.add(walkValue(item))
      return next
    }
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = k === "offset" ? destOffset : walkValue(v)
      }
      return out
    }
    return val
  }
  const relocated = walkValue(decoded) as Record<string, unknown>
  relocated.offset = destOffset
  const encoded = encodeTailState(relocated)
  return encoded.length <= MAX_TAIL_STATE_BYTES ? encoded : undefined
}

function maxIso(a: unknown, b: unknown): string | null {
  const sa = typeof a === "string" && a ? a : null
  const sb = typeof b === "string" && b ? b : null
  if (!sa) return sb
  if (!sb) return sa
  return parseIsoMs(sa) >= parseIsoMs(sb) ? sa : sb
}

function normalizeIso(value: unknown): string | null {
  return typeof value === "string" && value ? value : null
}

function preserveFileMtime(dest: string, targetMs: number | undefined): void {
  if (!targetMs || !Number.isFinite(targetMs) || targetMs <= 0) return
  const sec = Math.min(targetMs, Date.now()) / 1000
  try {
    utimesSync(dest, sec, sec)
  } catch {
    // Non-fatal on filesystems that disallow utimes.
  }
}

/** Primary backend state files are never deleted by incremental file pruning; only an explicit thread
 *  tombstone deletes them. Prevents a partial or older peer snapshot from wiping a conversation DB. */
function isProtectedSyncFile(root: BundleRoot, rel: string): boolean {
  if (root === "attachments" || root === "acp" || root === "codex") return true
  if (root === "claude" && rel.endsWith(".jsonl") && !rel.includes("/")) return true
  if (root === "agy" && (rel.startsWith("conversations/") || rel.startsWith("annotations/"))) return true
  return false
}

/** Apply an incoming incremental thread sync bundle onto this machine. */
export async function applyThreadSync(input: ApplyThreadSyncInput): Promise<ApplyThreadSyncResult> {
  const { scope, project, bucket, home, selfId, peer, syncStore, isLocalActive, manifest, files } = input
  const { slug, sessionId, transcriptIds, agentSessionId, held } = manifest.thread
  const movable = held ? undefined : manifestMovableBackend(manifest.thread)
  if (!held && !movable) return { refused: `Unsupported backend for sync: ${manifest.thread.backend}` }

  const existing = scope
    .prepare<[string], SessionRow>("SELECT * FROM session WHERE project_id = @project_id AND slug = ?")
    .get(slug)

  // Collision check: never overwrite a different conversation sharing the same slug.
  if (existing && existing.session_id !== sessionId) {
    return { skipped: true, reason: `Slug @${slug} belongs to a different local session`, skipCode: "different-session" }
  }
  if (existing && isLocalActive(existing)) {
    return { skipped: true, reason: `Thread @${slug} is currently active on this machine`, skipCode: "local-active" }
  }
  const prevSync = syncStore.getThreadSync(project.key, slug)
  const matchedPrevSync = prevSync && prevSync.sessionId === sessionId ? prevSync : undefined
  if (!manifest.metadataOnly && existing && !movedStamp(existing.moved_to)) {
    if (matchedPrevSync && manifest.thread.ownerEpoch < matchedPrevSync.ownerEpoch) {
      return { skipped: true, reason: `Incoming thread @${slug} has stale ownerEpoch`, skipCode: "peer-ahead" }
    }
    const locallyOwned = matchedPrevSync ? matchedPrevSync.ownerPeerId === selfId : manifest.thread.ownerId === selfId
    const sameEpoch = !matchedPrevSync || manifest.thread.ownerEpoch === matchedPrevSync.ownerEpoch
    if (sameEpoch && locallyOwned && manifest.thread.ownerId === selfId && manifest.from.peerId !== selfId) {
      return { skipped: true, reason: `Refusing replica file overwrite for locally owned thread @${slug}`, skipCode: "peer-ahead" }
    }
  }
  // Never overwrite an unrelated thread that already owns one of these session ids.
  const checkIds = new Set([...transcriptIds, ...(agentSessionId ? [agentSessionId] : [])])
  const holders = scope.db.prepare<[string, string, string], { project_id: string; slug: string }>(
    "SELECT project_id, slug FROM session WHERE session_id = ? OR transcript_id = ? OR agent_session_id = ?",
  )
  for (const id of checkIds) {
    if (holders.all(id, id, id).some((row) => row.project_id !== scope.projectId || row.slug !== slug)) {
      return { refused: "Synced thread conversation belongs to another thread on this machine" }
    }
  }

  // Row ownership check: every row must belong to this thread slug.
  for (const { table, slugColumns } of SYNCED_TABLES) {
    const rows = manifest.rows[table] ?? []
    if (!Array.isArray(rows)) return { refused: "Malformed sync rows" }
    const hasId = tableExists(scope.db, table) && columnsOf(scope.db, table).has("id")
    const byId = hasId ? scope.db.prepare<[string], Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ?`) : undefined
    for (const row of rows) {
      if (!row || typeof row !== "object") return { refused: "Malformed sync row" }
      const mine = table === "thread_spinoff"
        ? slugColumns.some((col) => row[col] === slug)
        : slugColumns.every((col) => row[col] === slug)
      if (!mine) return { refused: `Sync bundle carries a ${table} row for another thread` }
      if (byId) {
        if (typeof row.id !== "string" || !row.id) return { refused: `Sync bundle carries a malformed ${table} id` }
        const clash = byId.get(row.id)
        if (clash && !(clash.project_id === scope.projectId && slugColumns.some((col) => clash[col] === slug))) {
          return { refused: `Sync bundle carries a ${table} row belonging to another thread` }
        }
      }
    }
  }

  const bucketDir = join(home, ".claude", "projects", bucket)
  const agyHome = resolveAgyHome(home, input.agyHome)
  const codexHome = resolveCodexHome(home, input.codexHome)
  const scratchDir = join(project.dir, ".ntwine", "threads", sessionId)
  const rootPaths = { bucketDir, stateDir: project.stateDir, agyHome, codexHome, scratchDir }

  // Symlink safety checks before touching disk.
  const linkedNotes = symlinkedComponent(project.dir, `.ntwine/threads/${sessionId}`)
  if (linkedNotes) return { refused: `${linkedNotes} is a symlink` }

  // Validate every transfer entry matches this thread's backend & ids.
  for (let i = 0; i < manifest.transfers.length; i++) {
    const t = manifest.transfers[i]!
    const entry = files[i]!
    if (!entry || entry.file.root !== t.root || entry.file.rel !== t.rel) {
      return { refused: "Sync transfer table disagrees with bundle files" }
    }
    if (t.root === "claude") {
      if (movable !== "claude" || !transcriptIds.some((id) => t.rel === `${id}.jsonl` || t.rel.startsWith(`${id}/`))) {
        return { refused: "Sync bundle carries a foreign Claude file" }
      }
    } else if (t.root === "acp") {
      if (movable !== "antigravity" || t.rel !== `${sessionId}.jsonl`) {
        return { refused: "Sync bundle carries a foreign ACP file" }
      }
    } else if (t.root === "agy") {
      const allowed = movable === "antigravity" && agentSessionId !== undefined && (
        t.rel === `conversations/${agentSessionId}.db` ||
        t.rel === `annotations/${agentSessionId}.pbtxt` ||
        t.rel.startsWith(`brain/${agentSessionId}/`)
      )
      if (!allowed) return { refused: "Sync bundle carries a foreign Antigravity file" }
      const linked = symlinkedComponent(agyHome, t.rel)
      if (linked) return { refused: `${linked} is a symlink` }
    } else if (t.root === "codex") {
      const name = basename(t.rel)
      if (movable !== "codex" || !agentSessionId || !name.startsWith("rollout-") || !name.endsWith(`-${agentSessionId}.jsonl`)) {
        return { refused: "Sync bundle carries a foreign Codex file" }
      }
      const linked = symlinkedComponent(join(codexHome, "sessions"), t.rel)
      if (linked) return { refused: `${linked} is a symlink` }
    } else if (t.root === "attachments" && !ATTACHMENT_NAME.test(t.rel)) {
      return { refused: "Sync bundle carries an invalid attachment name" }
    } else if (t.root === "git") {
      return { refused: "Thread sync does not accept git bundles" }
    }
  }

  // Verify append transfers match our cached prefix BEFORE writing anything.
  for (const t of manifest.transfers) {
    if (t.transfer !== "append") continue
    const dest = destPathFor(t.root, t.rel, rootPaths)
    if (!dest || !existsSync(dest)) {
      return { needFullFiles: true, reason: `Missing local base file for append: ${t.root}:${t.rel}` }
    }
    const cached = syncStore.getCachedFile({ projectKey: project.key, slug, root: t.root, rel: t.rel })
    if (!cached || cached.originSize !== t.baseSize || cached.originSha256 !== t.baseSha256) {
      return { needFullFiles: true, reason: `Base mismatch for append: ${t.root}:${t.rel}` }
    }
  }

  const cwdMaps: PrefixMap[] = [
    { from: manifest.project.workDir, to: project.workDir },
    { from: manifest.from.home, to: home },
  ]
  const destRealWorkDir = realpathOr(project.workDir)
  const agyMaps: PrefixMap[] = [
    { from: manifest.project.workDir, to: destRealWorkDir },
    ...(manifest.from.realWorkDir ? [{ from: manifest.from.realWorkDir, to: destRealWorkDir }] : []),
    ...(manifest.from.agyHome ? [{ from: manifest.from.agyHome, to: agyHome }] : []),
    ...(manifest.from.realAgyHome ? [{ from: manifest.from.realAgyHome, to: agyHome }] : []),
    { from: manifest.from.home, to: home },
  ]
  const rules: RelocationRules = {
    cwd: cwdMaps,
    refs: [
      ...(movable === "claude"
        ? transcriptIds.map((id) => ({
            from: join(manifest.from.home, ".claude", "projects", manifest.project.bucket, id),
            to: join(home, ".claude", "projects", bucket, id),
          }))
        : []),
      ...(movable === "antigravity" && agentSessionId && manifest.from.agyHome
        ? [{ from: join(manifest.from.agyHome, "brain", agentSessionId), to: join(agyHome, "brain", agentSessionId) }]
        : []),
      { from: `${manifest.project.stateDir}/attachments/`, to: `${join(project.stateDir, "attachments")}/` },
    ],
  }

  // Stage, integrity-check, and relocate any incoming Antigravity SQLite DB BEFORE retiring a daemon
  // or touching any destination files, so a corrupt snapshot is refused without harming local state.
  const stagedAgyDbs = new Map<number, StagedAgyConversationDb>()
  const cleanupStagedAgyDbs = () => {
    for (const staged of stagedAgyDbs.values()) staged.cleanup()
    stagedAgyDbs.clear()
  }
  if (!manifest.metadataOnly && agentSessionId !== undefined) {
    try {
      for (let i = 0; i < manifest.transfers.length; i++) {
        const t = manifest.transfers[i]!
        if (t.transfer !== "full" || t.root !== "agy" || t.rel !== `conversations/${agentSessionId}.db`) continue
        const dest = destPathFor(t.root, t.rel, rootPaths)
        if (!dest) continue
        stagedAgyDbs.set(
          i,
          stageAgyConversationDb({ destPath: dest, data: files[i]!.data, maps: agyMaps, mode: t.mode | 0o600 }),
        )
      }
    } catch (error) {
      cleanupStagedAgyDbs()
      return {
        refused: `Synced Antigravity conversation database failed integrity check (${error instanceof Error ? error.message : String(error)})`,
      }
    }
  }

  let changedFiles = 0
  let appendedFiles = 0
  let replacedTranscript = false
  let appendedTranscript = false

  try {
    // If replacing files of an existing thread (e.g. agy DB or full transcript), retire any idle daemon first.
    const hasFileChanges = !manifest.metadataOnly && manifest.transfers.length > 0
    if (existing && hasFileChanges && input.beforeReplaceFiles) {
      await input.beforeReplaceFiles(existing)
    }

    if (!manifest.metadataOnly) {
      for (let i = 0; i < manifest.transfers.length; i++) {
        const t = manifest.transfers[i]!
        const data = files[i]!.data
        const dest = destPathFor(t.root, t.rel, rootPaths)
        if (!dest) continue
        const isMainTranscript =
          (t.root === "claude" && t.rel.endsWith(".jsonl") && !t.rel.includes("/")) ||
          t.root === "acp" ||
          t.root === "codex"

        if (t.transfer === "append") {
          const relocated = relocateJsonl(data.toString("utf8"), rules)
          appendFileSync(dest, relocated, "utf8")
          preserveFileMtime(dest, t.mtimeMs ?? manifest.thread.transcriptActivityMs)
          syncStore.recordImportedFile({
            projectKey: project.key,
            slug,
            root: t.root,
            rel: t.rel,
            absPath: dest,
            origin: { size: t.originSize, sha256: t.originSha256 },
          })
          changedFiles++
          appendedFiles++
          if (isMainTranscript) appendedTranscript = true
          continue
        }

        // Full file write.
        mkdirSync(dirname(dest), { recursive: true })
        const stagedConvDb = stagedAgyDbs.get(i)
        if (stagedConvDb) {
          stagedConvDb.commit()
        } else if (t.root === "claude") {
          const text = t.rel.endsWith(".jsonl")
            ? relocateJsonl(data.toString("utf8"), rules)
            : t.rel.endsWith(".json")
              ? relocateRecord(data.toString("utf8"), rules)
              : undefined
          writeFileSync(dest, text ?? data, { mode: t.mode | 0o600 })
        } else if (t.root === "acp" || t.root === "codex") {
          if (t.root === "codex" && agentSessionId) {
            const old = findRolloutById(agentSessionId, codexHome)
            if (old && old !== dest) rmSync(old, { force: true })
          }
          writeFileSync(dest, relocateJsonl(data.toString("utf8"), rules), { mode: t.mode | 0o600 })
        } else if (t.root === "agy") {
          writeFileSync(dest, data, { mode: t.mode | 0o600 })
        } else if (t.root === "scratch") {
          writeFileSync(dest, data, { mode: t.mode | 0o600 })
        } else if (t.root === "attachments") {
          if (!existsSync(dest)) writeFileSync(dest, data, { mode: 0o600 })
        }

        preserveFileMtime(dest, t.mtimeMs ?? manifest.thread.transcriptActivityMs)
        const isConvDb = t.root === "agy" && agentSessionId !== undefined && t.rel === `conversations/${agentSessionId}.db`
        syncStore.recordImportedFile({
          projectKey: project.key,
          slug,
          root: t.root,
          rel: t.rel,
          absPath: dest,
          origin: { size: t.originSize, sha256: t.originSha256 },
          ...(isConvDb
            ? {
                statSample: () => sqliteStatSample(dest),
                readBytes: () => snapshotSqliteFile(dest),
              }
            : {}),
        })
        changedFiles++
        if (isMainTranscript) replacedTranscript = true
      }

      // Prune files removed on origin (only when full manifest is present, never during partial active sync).
      // Never delete primary backend state (conversation DBs, transcripts, annotations, attachments).
      if (!manifest.partialActive) {
        const keepKeys = new Set(manifest.allFiles.map((f) => `${f.root}:${f.rel}`))
        for (const cached of syncStore.listCachedFiles(project.key, slug)) {
          const key = `${cached.root}:${cached.rel}`
          if (keepKeys.has(key)) continue
          if (isProtectedSyncFile(cached.root, cached.rel)) {
            keepKeys.add(key)
            continue
          }
          const dest = destPathFor(cached.root, cached.rel, rootPaths)
          if (dest && existsSync(dest)) {
            try {
              rmSync(dest, { force: true })
            } catch {
              // Non-fatal cleanup.
            }
          }
        }
        syncStore.pruneMissingFiles(project.key, slug, keepKeys)
      }
    }
  } finally {
    cleanupStagedAgyDbs()
  }

  // Upsert rows in one transaction, preserving machine-local columns on existing rows.
  const nowIso = new Date().toISOString()
  const hasCodexBindingTable = movable === "codex" && tableExists(scope.db, "codex_app_server_session")
  const incomingSession = manifest.rows.session[0]!

  // Preserve monotonic read progress across machines: reading on either machine never regresses to unread.
  const mergedSeenAt = maxIso(existing?.seen_at, incomingSession.seen_at)
  const mergedLastReadAt = maxIso(existing?.last_read_at, incomingSession.last_read_at)
  const mergedRestedAt = maxIso(existing?.rested_at, incomingSession.rested_at)
  const mergedInteractedAt = maxIso(existing?.interacted_at, incomingSession.interacted_at)
  const mergedUnread =
    mergedSeenAt && (!mergedRestedAt || parseIsoMs(mergedSeenAt) >= parseIsoMs(mergedRestedAt))
      ? 0
      : incomingSession.unread
  const mergedAhead =
    mergedSeenAt !== normalizeIso(incomingSession.seen_at) ||
    mergedLastReadAt !== normalizeIso(incomingSession.last_read_at) ||
    mergedInteractedAt !== normalizeIso(incomingSession.interacted_at) ||
    mergedUnread !== incomingSession.unread

  let tailCacheSeeded = false
  let spinoffMergedAhead = false
  const writeRows = scope.db.transaction(() => {
    // Capture local-only session fields from existing row before replacing.
    const preservedLocal: Record<string, unknown> = {}
    if (existing) {
      for (const [col, val] of Object.entries(existing)) {
        if (col !== "project_id" && LOCAL_ONLY_SESSION_COLUMNS.has(col) && val !== undefined) {
          preservedLocal[col] = val
        }
      }
    }
    // Capture locally owned remote spinoffs before replacing so a peer's metadata sync never disarms
    // `remote_waiting`, regresses poll state, or drops a newly dispatched handoff the peer has not seen yet.
    const preservedRemoteSpinoffs = new Map<string, Record<string, unknown>>()
    if (tableExists(scope.db, "thread_spinoff")) {
      const existingSpinoffs = scope
        .prepare<{ slug: string }, Record<string, unknown>>(
          "SELECT * FROM thread_spinoff WHERE project_id = @project_id AND parent_slug = @slug AND peer_id IS NOT NULL",
        )
        .all({ slug })
      for (const spinoff of existingSpinoffs) {
        if (typeof spinoff.id === "string") preservedRemoteSpinoffs.set(spinoff.id, spinoff)
      }
    }

    for (const { table, slugColumns } of SYNCED_TABLES) {
      if (!tableExists(scope.db, table)) continue
      const where = syncedTableWhere(table, slugColumns)
      scope.prepare(`DELETE FROM ${table} WHERE project_id = @project_id AND (${where})`).run({ slug })
    }

    const insertRow = (table: string, columns: ReadonlySet<string>, row: Record<string, unknown>) => {
      const names = Object.keys(row).filter((name) => columns.has(name) && name !== "project_id")
      const values: Record<string, unknown> = {}
      names.forEach((name, i) => {
        values[`v${i}`] = row[name] === undefined ? null : row[name]
      })
      scope
        .prepare(`INSERT INTO ${table} (project_id, ${names.join(", ")}) VALUES (@project_id, ${names.map((_, i) => `@v${i}`).join(", ")})`)
        .run(values)
    }

    for (const { table } of SYNCED_TABLES) {
      if (!tableExists(scope.db, table)) continue
      const columns = columnsOf(scope.db, table)
      for (const source of manifest.rows[table] ?? []) {
        const row: Record<string, unknown> = { ...source }
        if (table === "session") {
          // Strip any machine-local column a peer might have sent, then restore our preserved local ones.
          for (const col of LOCAL_ONLY_SESSION_COLUMNS) delete row[col]
          Object.assign(row, preservedLocal)
          row.thread_name = threadIdentityName(slug)
          row.seen_at = mergedSeenAt
          row.last_read_at = mergedLastReadAt
          row.interacted_at = mergedInteractedAt
          if (mergedSeenAt && (!mergedRestedAt || parseIsoMs(mergedSeenAt) >= parseIsoMs(mergedRestedAt))) {
            row.unread = 0
          }
        }
        if (table === "thread_spinoff") {
          // A remote spinoff belongs solely to its parent thread, never to a synced copy of its remote child.
          // Ignore any remote spinoff row carried under `child_slug` (e.g., exported by an older peer).
          if (row.peer_id != null && row.parent_slug !== slug) continue
          row.child_project_id = null
          const prev = row.peer_id != null && typeof row.id === "string" ? preservedRemoteSpinoffs.get(row.id) : undefined
          if (prev) {
            preservedRemoteSpinoffs.delete(row.id as string)
            const localSettled = prev.remote_settled_at != null
            const incomingSettled = row.remote_settled_at != null
            if ((localSettled && !incomingSettled) || (prev.remote_waiting === 1 && !incomingSettled)) {
              row.remote_state = prev.remote_state
              row.remote_waiting = prev.remote_waiting
              row.remote_summary = prev.remote_summary
              row.remote_settled_at = prev.remote_settled_at
              row.remote_checked_at = prev.remote_checked_at
              row.remote_error = prev.remote_error
              if (prev.remote_handle != null) row.remote_handle = prev.remote_handle
              for (const col of ["remote_state", "remote_summary", "remote_settled_at", "remote_error", "remote_handle"] as const) {
                if ((row[col] ?? null) !== (source[col] ?? null)) spinoffMergedAhead = true
              }
            } else {
              row.remote_waiting = 0
              row.remote_checked_at = prev.remote_checked_at ?? null
            }
          } else {
            if (row.remote_waiting) row.remote_waiting = 0
            if ("remote_checked_at" in row) row.remote_checked_at = null
          }
        }
        if (table === "thread_link" && row.kind === "file" && typeof row.target === "string") {
          row.target = mapPrefix(row.target, cwdMaps)
        }
        insertRow(table, columns, row)
      }
      if (table === "thread_spinoff" && preservedRemoteSpinoffs.size > 0) {
        for (const prev of preservedRemoteSpinoffs.values()) {
          insertRow(table, columns, prev)
        }
        spinoffMergedAhead = true
      }
    }

    // Seed detached Codex app-server binding so resuming on this machine cold-resumes the synced rollout.
    if (hasCodexBindingTable && agentSessionId && incomingSession.codex_runtime === "app-server") {
      scope
        .prepare("DELETE FROM codex_app_server_session WHERE project_id = @project_id AND (thread_slug = ? OR ntwine_session_id = ?)")
        .run(slug, sessionId)
      scope
        .prepare(`
          INSERT INTO codex_app_server_session (
            project_id, ntwine_session_id, thread_slug, codex_thread_id, codex_session_id,
            session_epoch, capability_revision, connection_epoch, current_turn_id,
            cwd, ephemeral, state, created_at, updated_at, sandbox, intended_sandbox
          ) VALUES (@project_id, ?, ?, ?, ?, 1, 1, 1, NULL, ?, 0, 'detached', ?, ?, NULL, NULL)
        `)
        .run(sessionId, slug, agentSessionId, agentSessionId, project.workDir, nowIso, nowIso)
    }

    // Warm `tail_state` cache seeding (or preservation on pure append).
    if (tableExists(scope.db, "tail_state") && !manifest.metadataOnly) {
      if (replacedTranscript) {
        const ts = manifest.tailState
        let seeded = false
        if (ts && ts.foldSchema === foldSchemaDigest()) {
          const destTranscript = destPathFor(ts.transcriptRoot, ts.transcriptRel, rootPaths)
          if (destTranscript && existsSync(destTranscript)) {
            const destSize = statSync(destTranscript).size
            const fence = measureFence(destTranscript, destSize)
            const relocatedState = fence ? relocateTailStateJson(ts.state, destSize, rules) : undefined
            if (fence && relocatedState) {
              const nativeSessionId = agentSessionId ?? sessionId
              scope
                .prepare(`
                  INSERT INTO tail_state (
                    project_id, slug, session_id, native_session_id, runtime_generation, path,
                    offset_bytes, size_bytes, mtime_ms, ino, content_digest, fold_schema, state
                  ) VALUES (@project_id, @slug, @session_id, @native_session_id, @runtime_generation, @path,
                            @offset_bytes, @size_bytes, @mtime_ms, @ino, @content_digest, @fold_schema, @state)
                  ON CONFLICT(project_id, slug) DO UPDATE SET
                    session_id = excluded.session_id,
                    native_session_id = excluded.native_session_id,
                    runtime_generation = excluded.runtime_generation,
                    path = excluded.path,
                    offset_bytes = excluded.offset_bytes,
                    size_bytes = excluded.size_bytes,
                    mtime_ms = excluded.mtime_ms,
                    ino = excluded.ino,
                    content_digest = excluded.content_digest,
                    fold_schema = excluded.fold_schema,
                    state = excluded.state
                `)
                .run({
                  slug,
                  session_id: sessionId,
                  native_session_id: nativeSessionId,
                  runtime_generation: Number(preservedLocal.runtime_generation ?? 0),
                  path: destTranscript,
                  offset_bytes: fence.offset,
                  size_bytes: fence.size,
                  mtime_ms: fence.mtimeMs,
                  ino: fence.ino,
                  content_digest: fence.contentDigest,
                  fold_schema: ts.foldSchema,
                  state: relocatedState,
                })
              seeded = true
              tailCacheSeeded = true
            }
          }
        }
        if (!seeded) {
          scope.prepare("DELETE FROM tail_state WHERE project_id = @project_id AND slug = ?").run(slug)
        }
      } else if (!appendedTranscript && changedFiles > 0) {
        // Non-transcript files changed: existing tail_state remains valid.
      }
    }
  })

  writeRows.immediate()

  // Update ownership & path-note bookkeeping in peer-sync.db.
  const remoteRan = !manifest.metadataOnly && manifest.thread.ownerId !== selfId
  const pathNotePending = remoteRan
    ? true
    : (matchedPrevSync ? matchedPrevSync.pathNotePending : false)
  const nextPartialActive = manifest.metadataOnly
    ? (matchedPrevSync ? matchedPrevSync.partialActive : false)
    : manifest.partialActive === true
  const nextRemoteActive =
    manifest.thread.ownerId === selfId
      ? false
      : manifest.from.peerId === manifest.thread.ownerId
        ? manifest.thread.active === true
        : manifest.thread.active === true || (matchedPrevSync?.remoteActive ?? false)

  syncStore.upsertThreadSync({
    projectKey: project.key,
    slug,
    sessionId,
    ownerPeerId: manifest.thread.ownerId,
    ownerPeerName: manifest.thread.ownerName,
    ownerEpoch: manifest.thread.ownerEpoch,
    syncedFromPeerId: remoteRan ? peer.id : (matchedPrevSync?.syncedFromPeerId ?? peer.id),
    syncedFromPeerName: remoteRan ? manifest.from.peerName : (matchedPrevSync?.syncedFromPeerName ?? manifest.from.peerName),
    syncedFromHome: remoteRan ? manifest.from.home : (matchedPrevSync?.syncedFromHome ?? manifest.from.home),
    syncedFromWorkDir: remoteRan ? manifest.project.workDir : (matchedPrevSync?.syncedFromWorkDir ?? manifest.project.workDir),
    pathNotePending,
    partialActive: nextPartialActive,
    remoteActive: nextRemoteActive,
    lastSyncedAtMs: Date.now(),
  })

  return { ok: true, slug, changedFiles, appendedFiles, tailCacheSeeded, ...(mergedAhead || spinoffMergedAhead ? { mergedAhead: true } : {}) }
}

/** Propagate remote deletions (tombstones) onto resting local copies. */
export function applySyncTombstones(input: ApplyTombstonesInput): string[] {
  const { scope, projectKey, syncStore, tombstones, isLocalActive, forgetSession } = input
  if (!tombstones.length) return []
  const deletedSlugs: string[] = []
  const putTomb = scope.prepare(
    "INSERT OR IGNORE INTO tombstone (project_id, transcript_id, slug, forgotten_at) VALUES (@project_id, ?, ?, ?)",
  )
  for (const tomb of tombstones) {
    if (!tomb.transcriptId || !tomb.slug || !tomb.forgottenAt) continue
    const row = scope
      .prepare<[string, string], SessionRow>(
        "SELECT * FROM session WHERE project_id = @project_id AND (session_id = ? OR agent_session_id = ?)",
      )
      .get(tomb.transcriptId, tomb.transcriptId)
    if (row) {
      if (isLocalActive(row)) continue
      const spawnedMs = parseIsoMs(row.spawned_at)
      const restedMs = parseIsoMs(row.rested_at)
      if (parseIsoMs(tomb.forgottenAt) < Math.max(spawnedMs, restedMs)) continue
      const forgotten = forgetSession(row.slug)
      if (forgotten) {
        syncStore.deleteThreadSync(projectKey, row.slug)
        deletedSlugs.push(row.slug)
      }
    } else {
      putTomb.run(tomb.transcriptId, tomb.slug, tomb.forgottenAt)
    }
  }
  return deletedSlugs
}
