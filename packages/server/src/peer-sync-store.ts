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
  lastSyncedAtMs?: number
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
  last_synced_at_ms: number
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
      last_synced_at_ms     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_key, slug)
    );
  `)
  const threadCols = new Set(
    db.prepare<[], { name: string }>("PRAGMA table_info(thread_sync)").all().map((row) => row.name),
  )
  if (!threadCols.has("partial_active")) {
    db.exec("ALTER TABLE thread_sync ADD COLUMN partial_active INTEGER NOT NULL DEFAULT 0")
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
  const upsertThread = db.prepare(`
    INSERT INTO thread_sync (
      project_key, slug, session_id,
      owner_peer_id, owner_peer_name, owner_epoch,
      synced_from_peer_id, synced_from_peer_name, synced_from_home, synced_from_work_dir,
      path_note_pending, partial_active, last_synced_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      last_synced_at_ms = excluded.last_synced_at_ms
  `)
  const clearPathNote = db.prepare(
    "UPDATE thread_sync SET path_note_pending = 0 WHERE project_key = ? AND slug = ?",
  )
  const delThread = db.prepare("DELETE FROM thread_sync WHERE project_key = ? AND slug = ?")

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
        input.lastSyncedAtMs ?? Date.now(),
      )
    },

    markPathNoteDelivered: (projectKey, slug) => {
      clearPathNote.run(projectKey, slug)
    },

    deleteThreadSync: (projectKey, slug) => {
      delThread.run(projectKey, slug)
      delThreadFilesStmt.run(projectKey, slug)
    },

    close: () => {
      db.close()
    },
  }
}
