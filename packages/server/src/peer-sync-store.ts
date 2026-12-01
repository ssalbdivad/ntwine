import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { dirname } from "node:path"
import Database from "./sqlite.ts"
import type { BundleRoot } from "./thread-bundle.ts"

// LOCAL SYNC INDEX & FILE-HASH CACHE (`peer-sync.db`, beside `peers.json`, mode 0600).
//
// Two jobs, both essential for fast, loop-free full thread sync:
//
//   1. STAT-MEMOIZED CANONICAL FILE HASHING (`file_cache`).
//      Scanning 100+ threads across multiple projects every sync tick must not re-read gigabytes of
//      transcripts, screenshots, and SQLite databases. We stat each file; when `(size, mtimeMs)` matches
//      the cached local values, zero bytes are read.
//
//      Equally critical: when a file is imported from a peer, path relocation (`/Users/a` → `/home/a`)
//      changes its on-disk bytes and SHA-256. Storing BOTH the post-relocation local hash (`local_sha256`)
//      and the pre-relocation canonical hash (`origin_sha256`) means an unmodified imported file still
//      reports `origin_sha256` — completely eliminating sync ping-pong loops. The moment THIS machine
//      modifies the file, `local_sha256` diverges and `origin_sha256` promotes to the new local hash.
//
//   2. THREAD OWNERSHIP & CONTINUATION TRACKING (`thread_sync`).
//      Tracks which machine last ran a turn on each thread (`owner_peer_id`, `owner_epoch`) and whether
//      this machine still owes the worker a one-time path-mapping note on its next turn.

export type CachedFileDigest = {
  root: BundleRoot
  rel: string
  localSize: number
  localMtimeMs: number
  localSha256: string
  originSize: number
  originSha256: string
}

export type ThreadSyncRecord = {
  projectKey: string
  slug: string
  sessionId: string
  ownerPeerId: string
  ownerPeerName: string
  ownerEpoch: number
  syncedFromPeerId: string | null
  syncedFromPeerName: string | null
  syncedFromHome: string | null
  syncedFromWorkDir: string | null
  pathNotePending: boolean
  partialActive: boolean
  /** True while the owning peer reports this thread as actively running (mid-turn / live work). */
  remoteActive: boolean
  lastSyncedAtMs: number
}

export type FileHashKey = {
  projectKey: string
  slug: string
  root: BundleRoot
  rel: string
}

export type LocalStatSample = {
  size: number
  mtimeMs: number
}

export type OriginDigest = {
  size: number
  sha256: string
}

export type HashLocalFileInput = FileHashKey & {
  absPath: string
  /** Optional custom stat + reader (used for WAL-checkpointed SQLite snapshots like agy conversations). */
  statSample?: () => LocalStatSample | undefined
  readBytes?: () => Buffer
}

export type RecordImportedFileInput = FileHashKey & {
  absPath: string
  origin: OriginDigest
  statSample?: () => LocalStatSample | undefined
  readBytes?: () => Buffer
}

export type UpsertThreadSyncInput = {
  projectKey: string
  slug: string
  sessionId: string
  ownerPeerId: string
  ownerPeerName: string
  ownerEpoch: number
  syncedFromPeerId?: string | null
  syncedFromPeerName?: string | null
  syncedFromHome?: string | null
  syncedFromWorkDir?: string | null
  pathNotePending?: boolean
  partialActive?: boolean
  remoteActive?: boolean
  lastSyncedAtMs?: number
}

export type ThreadSyncPeerEntry = {
  peerId: string
  peerName: string
}

export type ThreadSyncOwnerEntry = {
  ownerPeerId: string
  ownerPeerName: string
  ownerEpoch: number
}

export type ThreadSyncRef = {
  slug: string
  sessionId: string
}

export type RecordThreadSyncPeerInput = {
  projectKey: string
  slug: string
  sessionId: string
  peerId: string
  peerName: string
  syncedAtMs?: number
}

export type PeerSyncStore = {
  hashLocalFile(input: HashLocalFileInput): CachedFileDigest | undefined
  recordImportedFile(input: RecordImportedFileInput): CachedFileDigest | undefined
  getCachedFile(key: FileHashKey): CachedFileDigest | undefined
  listCachedFiles(projectKey: string, slug: string): CachedFileDigest[]
  pruneMissingFiles(projectKey: string, slug: string, keep: ReadonlySet<string>): void
  deleteThreadFiles(projectKey: string, slug: string): void
  getThreadSync(projectKey: string, slug: string): ThreadSyncRecord | undefined
  upsertThreadSync(input: UpsertThreadSyncInput): void
  /** O(1) in-memory check: true when a paired peer currently owns and is actively running this thread. */
  isRemoteActive(slug: string, sessionId: string): boolean
  /** Update the persisted + in-memory `remote_active` bit for one row; returns true iff it changed. */
  setRemoteActive(projectKey: string, slug: string, active: boolean): boolean
  /** All rows in one project currently marked active on `ownerPeerId`, for reconciling deletions. */
  listRemoteActiveForProject(projectKey: string, ownerPeerId: string): ThreadSyncRecord[]
  /** Clear `remote_active` for every thread owned by `peerId` (e.g. on unpair or sync disable). */
  clearRemoteActiveForPeer(peerId: string): number
  /** Record that `peerId` holds a synced copy of `(projectKey, slug, sessionId)`; returns true iff changed. */
  recordThreadSyncPeer(input: RecordThreadSyncPeerInput): boolean
  /** Reconcile the exact set of threads synced with `peerId` in one project; returns true iff changed. */
  reconcileProjectPeerThreads(projectKey: string, peerId: string, peerName: string, threads: readonly ThreadSyncRef[]): boolean
  /** List all threads known to be synced with `peerId` in one project. */
  listProjectPeerThreads(projectKey: string, peerId: string): ThreadSyncRef[]
  /** Remove all synced-peer links for `peerId` (e.g. on unpair or sync disable). */
  clearPeerThreads(peerId: string): number
  /** O(1) in-memory lookup of paired peers holding a synced copy of `(slug, sessionId)`. */
  listSyncedPeers(slug: string, sessionId: string): readonly ThreadSyncPeerEntry[]
  /** O(1) in-memory lookup of the current owner recorded for `(slug, sessionId)`. */
  getThreadOwner(slug: string, sessionId: string): ThreadSyncOwnerEntry | undefined
  markPathNoteDelivered(projectKey: string, slug: string): void
  deleteThreadSync(projectKey: string, slug: string): void
  close(): void
}

type FileCacheRow = {
  project_key: string
  slug: string
  root: string
  rel: string
  local_size: number
  local_mtime_ms: number
  local_sha256: string
  origin_size: number
  origin_sha256: string
}

type ThreadSyncRow = {
  project_key: string
  slug: string
  session_id: string
  owner_peer_id: string
  owner_peer_name: string
  owner_epoch: number
  synced_from_peer_id: string | null
  synced_from_peer_name: string | null
  synced_from_home: string | null
  synced_from_work_dir: string | null
  path_note_pending: number
  partial_active: number
  remote_active: number
  last_synced_at_ms: number
}

type ThreadSyncPeerRow = {
  project_key: string
  slug: string
  session_id: string
  peer_id: string
  peer_name: string
  synced_at_ms: number
}

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex")
}

/** Composite stat for a SQLite file that may also have a live `-wal` sidecar. */
export function sqliteStatSample(dbPath: string): LocalStatSample | undefined {
  try {
    const dbStat = statSync(dbPath)
    let size = dbStat.size
    let mtimeMs = Math.round(dbStat.mtimeMs)
    const walPath = `${dbPath}-wal`
    if (existsSync(walPath)) {
      try {
        const walStat = statSync(walPath)
        size += walStat.size
        mtimeMs = Math.max(mtimeMs, Math.round(walStat.mtimeMs))
      } catch {
        // WAL disappeared mid-stat; base db stat is still valid.
      }
    }
    return { size, mtimeMs }
  } catch {
    return undefined
  }
}

function defaultStatSample(absPath: string): LocalStatSample | undefined {
  try {
    const st = statSync(absPath)
    return { size: st.size, mtimeMs: Math.round(st.mtimeMs) }
  } catch {
    return undefined
  }
}

function toCachedDigest(row: FileCacheRow): CachedFileDigest {
  return {
    root: row.root as BundleRoot,
    rel: row.rel,
    localSize: row.local_size,
    localMtimeMs: row.local_mtime_ms,
    localSha256: row.local_sha256,
    originSize: row.origin_size,
    originSha256: row.origin_sha256,
  }
}

function toThreadSync(row: ThreadSyncRow): ThreadSyncRecord {
  return {
    projectKey: row.project_key,
    slug: row.slug,
    sessionId: row.session_id,
    ownerPeerId: row.owner_peer_id,
    ownerPeerName: row.owner_peer_name,
    ownerEpoch: row.owner_epoch,
    syncedFromPeerId: row.synced_from_peer_id,
    syncedFromPeerName: row.synced_from_peer_name,
    syncedFromHome: row.synced_from_home,
    syncedFromWorkDir: row.synced_from_work_dir,
    pathNotePending: row.path_note_pending === 1,
    partialActive: row.partial_active === 1,
    remoteActive: row.remote_active === 1,
    lastSyncedAtMs: row.last_synced_at_ms,
  }
}

export function openPeerSyncStore(dbPath: string): PeerSyncStore {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  try {
    chmodSync(dbPath, 0o600)
  } catch {
    // Non-fatal on platforms/filesystems that ignore chmod.
  }
  db.pragma("journal_mode = WAL")
  db.pragma("busy_timeout = 5000")
  const hadPeerTable = Boolean(
    db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_sync_peer'").get(),
  )
  db.exec(`
    CREATE TABLE IF NOT EXISTS file_cache (
      project_key    TEXT NOT NULL,
      slug           TEXT NOT NULL,
      root           TEXT NOT NULL,
      rel            TEXT NOT NULL,
      local_size     INTEGER NOT NULL,
      local_mtime_ms INTEGER NOT NULL,
      local_sha256   TEXT NOT NULL,
      origin_size    INTEGER NOT NULL,
      origin_sha256  TEXT NOT NULL,
      updated_at_ms  INTEGER NOT NULL,
      PRIMARY KEY (project_key, slug, root, rel)
    );
    CREATE TABLE IF NOT EXISTS thread_sync (
      project_key           TEXT NOT NULL,
      slug                  TEXT NOT NULL,
      session_id            TEXT NOT NULL,
      owner_peer_id         TEXT NOT NULL,
      owner_peer_name       TEXT NOT NULL,
      owner_epoch           INTEGER NOT NULL DEFAULT 1,
      synced_from_peer_id   TEXT,
      synced_from_peer_name TEXT,
      synced_from_home      TEXT,
      synced_from_work_dir  TEXT,
      path_note_pending     INTEGER NOT NULL DEFAULT 0,
      partial_active        INTEGER NOT NULL DEFAULT 0,
      remote_active         INTEGER NOT NULL DEFAULT 0,
      last_synced_at_ms     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_key, slug)
    );
    CREATE TABLE IF NOT EXISTS thread_sync_peer (
      project_key  TEXT NOT NULL,
      slug         TEXT NOT NULL,
      session_id   TEXT NOT NULL,
      peer_id      TEXT NOT NULL,
      peer_name    TEXT NOT NULL,
      synced_at_ms INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_key, slug, peer_id)
    );
  `)
  if (!hadPeerTable) {
    db.exec(`
      INSERT OR IGNORE INTO thread_sync_peer (project_key, slug, session_id, peer_id, peer_name, synced_at_ms)
      SELECT project_key, slug, session_id, synced_from_peer_id, synced_from_peer_name, last_synced_at_ms
      FROM thread_sync
      WHERE synced_from_peer_id IS NOT NULL AND synced_from_peer_name IS NOT NULL;
    `)
  }
  const threadCols = new Set(
    db.prepare<[], { name: string }>("PRAGMA table_info(thread_sync)").all().map((row) => row.name),
  )
  if (!threadCols.has("partial_active")) {
    db.exec("ALTER TABLE thread_sync ADD COLUMN partial_active INTEGER NOT NULL DEFAULT 0")
  }
  if (!threadCols.has("remote_active")) {
    db.exec("ALTER TABLE thread_sync ADD COLUMN remote_active INTEGER NOT NULL DEFAULT 0")
  }

  const selFile = db.prepare<[string, string, string, string], FileCacheRow>(
    "SELECT * FROM file_cache WHERE project_key = ? AND slug = ? AND root = ? AND rel = ?",
  )
  const listFiles = db.prepare<[string, string], FileCacheRow>(
    "SELECT * FROM file_cache WHERE project_key = ? AND slug = ?",
  )
  const upsertFile = db.prepare(`
    INSERT INTO file_cache (
      project_key, slug, root, rel,
      local_size, local_mtime_ms, local_sha256,
      origin_size, origin_sha256, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key, slug, root, rel) DO UPDATE SET
      local_size = excluded.local_size,
      local_mtime_ms = excluded.local_mtime_ms,
      local_sha256 = excluded.local_sha256,
      origin_size = excluded.origin_size,
      origin_sha256 = excluded.origin_sha256,
      updated_at_ms = excluded.updated_at_ms
  `)
  const delFile = db.prepare("DELETE FROM file_cache WHERE project_key = ? AND slug = ? AND root = ? AND rel = ?")
  const delThreadFilesStmt = db.prepare("DELETE FROM file_cache WHERE project_key = ? AND slug = ?")

  const selThread = db.prepare<[string, string], ThreadSyncRow>(
    "SELECT * FROM thread_sync WHERE project_key = ? AND slug = ?",
  )
  const listThreadSyncAll = db.prepare<[], ThreadSyncRow>(
    "SELECT * FROM thread_sync",
  )
  const listRemoteActiveByProjectOwner = db.prepare<[string, string], ThreadSyncRow>(
    "SELECT * FROM thread_sync WHERE project_key = ? AND owner_peer_id = ? AND remote_active = 1",
  )
  const upsertThread = db.prepare(`
    INSERT INTO thread_sync (
      project_key, slug, session_id,
      owner_peer_id, owner_peer_name, owner_epoch,
      synced_from_peer_id, synced_from_peer_name, synced_from_home, synced_from_work_dir,
      path_note_pending, partial_active, remote_active, last_synced_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key, slug) DO UPDATE SET
      session_id = excluded.session_id,
      owner_peer_id = excluded.owner_peer_id,
      owner_peer_name = excluded.owner_peer_name,
      owner_epoch = excluded.owner_epoch,
      synced_from_peer_id = excluded.synced_from_peer_id,
      synced_from_peer_name = excluded.synced_from_peer_name,
      synced_from_home = excluded.synced_from_home,
      synced_from_work_dir = excluded.synced_from_work_dir,
      path_note_pending = excluded.path_note_pending,
      partial_active = excluded.partial_active,
      remote_active = excluded.remote_active,
      last_synced_at_ms = excluded.last_synced_at_ms
  `)
  const setRemoteActiveStmt = db.prepare(
    "UPDATE thread_sync SET remote_active = ? WHERE project_key = ? AND slug = ?",
  )
  const clearRemoteActivePeerStmt = db.prepare(
    "UPDATE thread_sync SET remote_active = 0 WHERE owner_peer_id = ? AND remote_active = 1",
  )
  const clearPathNote = db.prepare(
    "UPDATE thread_sync SET path_note_pending = 0 WHERE project_key = ? AND slug = ?",
  )
  const delThread = db.prepare("DELETE FROM thread_sync WHERE project_key = ? AND slug = ?")

  const listThreadPeersAll = db.prepare<[], ThreadSyncPeerRow>(
    "SELECT * FROM thread_sync_peer",
  )
  const listThreadPeersByProjectPeer = db.prepare<[string, string], ThreadSyncPeerRow>(
    "SELECT * FROM thread_sync_peer WHERE project_key = ? AND peer_id = ?",
  )
  const upsertThreadPeer = db.prepare(`
    INSERT INTO thread_sync_peer (project_key, slug, session_id, peer_id, peer_name, synced_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key, slug, peer_id) DO UPDATE SET
      session_id = excluded.session_id,
      peer_name = excluded.peer_name,
      synced_at_ms = excluded.synced_at_ms
  `)
  const delThreadPeerStmt = db.prepare(
    "DELETE FROM thread_sync_peer WHERE project_key = ? AND slug = ? AND peer_id = ?",
  )
  const delThreadPeersByThreadStmt = db.prepare(
    "DELETE FROM thread_sync_peer WHERE project_key = ? AND slug = ?",
  )
  const delThreadPeersByPeerStmt = db.prepare(
    "DELETE FROM thread_sync_peer WHERE peer_id = ?",
  )

  // In-memory indexes so board.ts can read remote liveness, synced peers, and ownership per row in O(1)
  // without hitting SQLite or shelling out to git on every 1s overlay tick.
  type ActiveEntry = { projectKey: string; slug: string; sessionId: string; ownerPeerId: string }
  type OwnerRowEntry = { projectKey: string; slug: string; sessionId: string; ownerPeerId: string; ownerPeerName: string; ownerEpoch: number }
  type PeerRowEntry = { projectKey: string; slug: string; sessionId: string; peerId: string; peerName: string }
  const remoteActiveByRow = new Map<string, ActiveEntry>()
  const remoteActiveCounts = new Map<string, number>()
  const ownerByRow = new Map<string, OwnerRowEntry>()
  const ownerBySession = new Map<string, ThreadSyncOwnerEntry>()
  const peerEntryByRow = new Map<string, PeerRowEntry>()
  const peersBySession = new Map<string, Map<string, ThreadSyncPeerEntry>>()
  const rowKey = (projectKey: string, slug: string) => `${projectKey}\u0000${slug}`
  const peerRowKey = (projectKey: string, slug: string, peerId: string) => `${projectKey}\u0000${slug}\u0000${peerId}`
  const sessionKey = (slug: string, sessionId: string) => `${slug}\u0000${sessionId}`
  const trackRemoteActive = (projectKey: string, slug: string, next: ActiveEntry | undefined) => {
    const key = rowKey(projectKey, slug)
    const prev = remoteActiveByRow.get(key)
    if (prev) {
      const sk = sessionKey(prev.slug, prev.sessionId)
      const count = (remoteActiveCounts.get(sk) ?? 0) - 1
      if (count <= 0) remoteActiveCounts.delete(sk)
      else remoteActiveCounts.set(sk, count)
      remoteActiveByRow.delete(key)
    }
    if (next) {
      remoteActiveByRow.set(key, next)
      const sk = sessionKey(next.slug, next.sessionId)
      remoteActiveCounts.set(sk, (remoteActiveCounts.get(sk) ?? 0) + 1)
    }
  }
  const trackOwner = (projectKey: string, slug: string, next: OwnerRowEntry | undefined) => {
    const key = rowKey(projectKey, slug)
    const prev = ownerByRow.get(key)
    if (prev) {
      ownerBySession.delete(sessionKey(prev.slug, prev.sessionId))
      ownerByRow.delete(key)
    }
    if (next) {
      ownerByRow.set(key, next)
      ownerBySession.set(sessionKey(next.slug, next.sessionId), {
        ownerPeerId: next.ownerPeerId,
        ownerPeerName: next.ownerPeerName,
        ownerEpoch: next.ownerEpoch,
      })
    }
  }
  const trackPeerEntry = (projectKey: string, slug: string, peerId: string, next: PeerRowEntry | undefined): boolean => {
    const key = peerRowKey(projectKey, slug, peerId)
    const prev = peerEntryByRow.get(key)
    const unchanged = Boolean(
      prev && next && prev.sessionId === next.sessionId && prev.peerName === next.peerName,
    ) || (!prev && !next)
    if (prev && !unchanged) {
      const sk = sessionKey(prev.slug, prev.sessionId)
      const bucket = peersBySession.get(sk)
      if (bucket) {
        bucket.delete(prev.peerId)
        if (bucket.size === 0) peersBySession.delete(sk)
      }
      peerEntryByRow.delete(key)
    }
    if (next && !unchanged) {
      peerEntryByRow.set(key, next)
      const sk = sessionKey(next.slug, next.sessionId)
      let bucket = peersBySession.get(sk)
      if (!bucket) {
        bucket = new Map()
        peersBySession.set(sk, bucket)
      }
      bucket.set(next.peerId, { peerId: next.peerId, peerName: next.peerName })
    }
    return !unchanged
  }
  for (const row of listThreadSyncAll.all()) {
    trackOwner(row.project_key, row.slug, {
      projectKey: row.project_key,
      slug: row.slug,
      sessionId: row.session_id,
      ownerPeerId: row.owner_peer_id,
      ownerPeerName: row.owner_peer_name,
      ownerEpoch: row.owner_epoch,
    })
    if (row.remote_active === 1) {
      trackRemoteActive(row.project_key, row.slug, {
        projectKey: row.project_key,
        slug: row.slug,
        sessionId: row.session_id,
        ownerPeerId: row.owner_peer_id,
      })
    }
  }
  for (const row of listThreadPeersAll.all()) {
    trackPeerEntry(row.project_key, row.slug, row.peer_id, {
      projectKey: row.project_key,
      slug: row.slug,
      sessionId: row.session_id,
      peerId: row.peer_id,
      peerName: row.peer_name,
    })
  }

  return {
    hashLocalFile: (input) => {
      const sample = (input.statSample ?? defaultStatSample)(input.absPath)
      if (!sample) return undefined
      const cached = selFile.get(input.projectKey, input.slug, input.root, input.rel)
      if (cached && cached.local_size === sample.size && cached.local_mtime_ms === sample.mtimeMs) {
        return toCachedDigest(cached)
      }
      let data: Buffer
      try {
        data = (input.readBytes ?? (() => readFileSync(input.absPath)))()
      } catch {
        return undefined
      }
      const localSha256 = sha256Hex(data)
      // If mtime bumped without changing bytes, keep the imported origin hash so sync never ping-pongs.
      const unchangedBytes = cached && cached.local_sha256 === localSha256
      const originSize = unchangedBytes ? cached.origin_size : data.length
      const originSha256 = unchangedBytes ? cached.origin_sha256 : localSha256
      upsertFile.run(
        input.projectKey,
        input.slug,
        input.root,
        input.rel,
        sample.size,
        sample.mtimeMs,
        localSha256,
        originSize,
        originSha256,
        Date.now(),
      )
      return {
        root: input.root,
        rel: input.rel,
        localSize: sample.size,
        localMtimeMs: sample.mtimeMs,
        localSha256,
        originSize,
        originSha256,
      }
    },

    recordImportedFile: (input) => {
      const sample = (input.statSample ?? defaultStatSample)(input.absPath)
      if (!sample) return undefined
      let data: Buffer
      try {
        data = (input.readBytes ?? (() => readFileSync(input.absPath)))()
      } catch {
        return undefined
      }
      const localSha256 = sha256Hex(data)
      upsertFile.run(
        input.projectKey,
        input.slug,
        input.root,
        input.rel,
        sample.size,
        sample.mtimeMs,
        localSha256,
        input.origin.size,
        input.origin.sha256,
        Date.now(),
      )
      return {
        root: input.root,
        rel: input.rel,
        localSize: sample.size,
        localMtimeMs: sample.mtimeMs,
        localSha256,
        originSize: input.origin.size,
        originSha256: input.origin.sha256,
      }
    },

    getCachedFile: (key) => {
      const row = selFile.get(key.projectKey, key.slug, key.root, key.rel)
      return row ? toCachedDigest(row) : undefined
    },

    listCachedFiles: (projectKey, slug) => listFiles.all(projectKey, slug).map(toCachedDigest),

    pruneMissingFiles: (projectKey, slug, keep) => {
      const existing = listFiles.all(projectKey, slug)
      for (const row of existing) {
        if (!keep.has(`${row.root}:${row.rel}`)) {
          delFile.run(projectKey, slug, row.root, row.rel)
        }
      }
    },

    deleteThreadFiles: (projectKey, slug) => {
      delThreadFilesStmt.run(projectKey, slug)
    },

    getThreadSync: (projectKey, slug) => {
      const row = selThread.get(projectKey, slug)
      return row ? toThreadSync(row) : undefined
    },

    upsertThreadSync: (input) => {
      const remoteActive = input.remoteActive === true
      upsertThread.run(
        input.projectKey,
        input.slug,
        input.sessionId,
        input.ownerPeerId,
        input.ownerPeerName,
        input.ownerEpoch,
        input.syncedFromPeerId ?? null,
        input.syncedFromPeerName ?? null,
        input.syncedFromHome ?? null,
        input.syncedFromWorkDir ?? null,
        input.pathNotePending ? 1 : 0,
        input.partialActive ? 1 : 0,
        remoteActive ? 1 : 0,
        input.lastSyncedAtMs ?? Date.now(),
      )
      trackOwner(input.projectKey, input.slug, {
        projectKey: input.projectKey,
        slug: input.slug,
        sessionId: input.sessionId,
        ownerPeerId: input.ownerPeerId,
        ownerPeerName: input.ownerPeerName,
        ownerEpoch: input.ownerEpoch,
      })
      trackRemoteActive(
        input.projectKey,
        input.slug,
        remoteActive
          ? { projectKey: input.projectKey, slug: input.slug, sessionId: input.sessionId, ownerPeerId: input.ownerPeerId }
          : undefined,
      )
    },

    isRemoteActive: (slug, sessionId) => (remoteActiveCounts.get(sessionKey(slug, sessionId)) ?? 0) > 0,

    setRemoteActive: (projectKey, slug, active) => {
      const row = selThread.get(projectKey, slug)
      if (!row || (row.remote_active === 1) === active) return false
      setRemoteActiveStmt.run(active ? 1 : 0, projectKey, slug)
      trackRemoteActive(
        projectKey,
        slug,
        active
          ? { projectKey, slug, sessionId: row.session_id, ownerPeerId: row.owner_peer_id }
          : undefined,
      )
      return true
    },

    listRemoteActiveForProject: (projectKey, ownerPeerId) =>
      listRemoteActiveByProjectOwner.all(projectKey, ownerPeerId).map(toThreadSync),

    clearRemoteActiveForPeer: (peerId) => {
      const res = clearRemoteActivePeerStmt.run(peerId)
      const toClear: ActiveEntry[] = []
      for (const entry of remoteActiveByRow.values()) {
        if (entry.ownerPeerId === peerId) toClear.push(entry)
      }
      for (const entry of toClear) {
        trackRemoteActive(entry.projectKey, entry.slug, undefined)
      }
      return Number(res.changes)
    },

    recordThreadSyncPeer: (input) => {
      const now = input.syncedAtMs ?? Date.now()
      const changed = trackPeerEntry(input.projectKey, input.slug, input.peerId, {
        projectKey: input.projectKey,
        slug: input.slug,
        sessionId: input.sessionId,
        peerId: input.peerId,
        peerName: input.peerName,
      })
      upsertThreadPeer.run(input.projectKey, input.slug, input.sessionId, input.peerId, input.peerName, now)
      return changed
    },

    reconcileProjectPeerThreads: (projectKey, peerId, peerName, threads) => {
      const now = Date.now()
      const existing = listThreadPeersByProjectPeer.all(projectKey, peerId)
      const nextBySlug = new Map(threads.map((t) => [t.slug, t.sessionId]))
      let changed = false
      for (const row of existing) {
        if (!nextBySlug.has(row.slug)) {
          delThreadPeerStmt.run(projectKey, row.slug, peerId)
          if (trackPeerEntry(projectKey, row.slug, peerId, undefined)) changed = true
        }
      }
      for (const t of threads) {
        if (trackPeerEntry(projectKey, t.slug, peerId, { projectKey, slug: t.slug, sessionId: t.sessionId, peerId, peerName })) {
          changed = true
        }
        upsertThreadPeer.run(projectKey, t.slug, t.sessionId, peerId, peerName, now)
      }
      return changed
    },

    listProjectPeerThreads: (projectKey, peerId) =>
      listThreadPeersByProjectPeer.all(projectKey, peerId).map((row) => ({ slug: row.slug, sessionId: row.session_id })),

    clearPeerThreads: (peerId) => {
      const res = delThreadPeersByPeerStmt.run(peerId)
      const toClear: PeerRowEntry[] = []
      for (const entry of peerEntryByRow.values()) {
        if (entry.peerId === peerId) toClear.push(entry)
      }
      for (const entry of toClear) {
        trackPeerEntry(entry.projectKey, entry.slug, entry.peerId, undefined)
      }
      return Number(res.changes)
    },

    listSyncedPeers: (slug, sessionId) => {
      const bucket = peersBySession.get(sessionKey(slug, sessionId))
      return bucket ? [...bucket.values()] : []
    },

    getThreadOwner: (slug, sessionId) => ownerBySession.get(sessionKey(slug, sessionId)),

    markPathNoteDelivered: (projectKey, slug) => {
      clearPathNote.run(projectKey, slug)
    },

    deleteThreadSync: (projectKey, slug) => {
      delThread.run(projectKey, slug)
      delThreadFilesStmt.run(projectKey, slug)
      delThreadPeersByThreadStmt.run(projectKey, slug)
      trackRemoteActive(projectKey, slug, undefined)
      trackOwner(projectKey, slug, undefined)
      const toClear: PeerRowEntry[] = []
      for (const entry of peerEntryByRow.values()) {
        if (entry.projectKey === projectKey && entry.slug === slug) toClear.push(entry)
      }
      for (const entry of toClear) {
        trackPeerEntry(entry.projectKey, entry.slug, entry.peerId, undefined)
      }
    },

    close: () => {
      db.close()
    },
  }
}
