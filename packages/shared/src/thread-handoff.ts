import { z } from "zod"
import { ThreadSlug } from "./thread-slug.ts"

// MOVING A THREAD TO ANOTHER MACHINE (plans/thread-handoff.md).
//
// Two ntwine servers pair once and then hand a resting thread from one to the other: its rows, its
// transcript, its scratch notes and its uncommitted work. Exactly one machine owns a thread at a time;
// the one it left keeps a read-only stub that says where it went. These are the shapes the browser and
// the server agree on. The wire protocol between the two servers is the server's business
// (peer-protocol.ts) and never reaches the browser.

/** A machine's id: the first 16 bytes of SHA-256 over its X25519 peer key, as hex. */
export const PeerId = z.string().regex(/^[0-9a-f]{32}$/)
export type PeerId = z.infer<typeof PeerId>

/** Where a paired machine is reached: an http(s) origin, no path. */
export const PeerAddress = z.string().trim().min(1).max(300)

export const PeerSyncState = z.enum(["off", "waiting-for-peer", "syncing", "synced", "error"])
export type PeerSyncState = z.infer<typeof PeerSyncState>

/** Live status of opt-in full thread sync with one paired machine. */
export const PeerSyncStatus = z.object({
  enabled: z.boolean(),
  /** Whether the other machine has also turned sync on for this one (checked on sync handshake). */
  peerEnabled: z.boolean().optional(),
  state: PeerSyncState,
  lastSyncAt: z.string().optional(),
  lastError: z.string().optional(),
  syncedThreads: z.number().int().nonnegative().optional(),
  transferredBytes: z.number().int().nonnegative().optional(),
})
export type PeerSyncStatus = z.infer<typeof PeerSyncStatus>

/** A paired machine, as Settings lists it. */
export const PeerView = z.object({
  id: PeerId,
  name: z.string(),
  /** The address this machine sends to. Empty when the other machine had none to offer at pairing. */
  url: z.string(),
  /** A short, human-comparable form of the id ("3f9a 21c0"). */
  fingerprint: z.string(),
  pairedAt: z.string(),
  lastSeenAt: z.string().optional(),
  /** The last send's failure, cleared by the next success. */
  lastError: z.string().optional(),
  /** Opt-in automatic full thread sync with this machine (mutual: both machines must enable it). */
  sync: PeerSyncStatus.optional(),
})
export type PeerView = z.infer<typeof PeerView>

export const PeerListener = z.object({
  enabled: z.boolean(),
  port: z.number().int(),
  /** Why it is not listening although enabled — a port taken, an address that would not bind. */
  error: z.string().optional(),
})
export type PeerListener = z.infer<typeof PeerListener>

export const PeersState = z.object({
  self: z.object({
    name: z.string(),
    id: PeerId,
    fingerprint: z.string(),
    /** The addresses another machine could use for this one, best first. May be empty. */
    addresses: z.array(z.string()),
  }),
  listener: PeerListener,
  peers: z.array(PeerView),
})
export type PeersState = z.infer<typeof PeersState>

/** The single-use code this machine shows so another machine can pair with it. */
export const PeerPairCode = z.object({
  code: z.string(),
  expiresAt: z.string(),
  addresses: z.array(z.string()),
})
export type PeerPairCode = z.infer<typeof PeerPairCode>

export const PeerPairJoinInput = z.object({
  url: PeerAddress,
  code: z.string().trim().min(1).max(40),
}).strict()
export type PeerPairJoinInput = z.infer<typeof PeerPairJoinInput>

export const PeerIdInput = z.object({ id: PeerId }).strict()
export type PeerIdInput = z.infer<typeof PeerIdInput>

export const PeerSetAddressInput = z.object({ id: PeerId, url: PeerAddress }).strict()
export type PeerSetAddressInput = z.infer<typeof PeerSetAddressInput>

export const PeerSetSyncInput = z.object({ id: PeerId, enabled: z.boolean() }).strict()
export type PeerSetSyncInput = z.infer<typeof PeerSetSyncInput>

export const PeerSyncNowInput = z.object({ id: PeerId }).strict()
export type PeerSyncNowInput = z.infer<typeof PeerSyncNowInput>

export const PeerListenerInput = z.object({
  enabled: z.boolean(),
  port: z.number().int().min(1024).max(65535).optional(),
}).strict()
export type PeerListenerInput = z.infer<typeof PeerListenerInput>

export const PeerPingResult = z.object({ name: z.string(), ms: z.number() })
export type PeerPingResult = z.infer<typeof PeerPingResult>

export const ThreadMoveInput = z.object({ slug: ThreadSlug, peerId: PeerId }).strict()
export type ThreadMoveInput = z.infer<typeof ThreadMoveInput>
export const ThreadMoveSlugInput = z.object({ slug: ThreadSlug }).strict()
export type ThreadMoveSlugInput = z.infer<typeof ThreadMoveSlugInput>

/**
 * Preview for a scoped cross-machine handoff (Remote Spinoff): resolves which project on the peer will
 * host the focused child thread (matching by git remote, falling back to the peer's Home workspace).
 */
export const ThreadHandoffPreviewInput = z.object({ slug: ThreadSlug, peerId: PeerId }).strict()
export type ThreadHandoffPreviewInput = z.infer<typeof ThreadHandoffPreviewInput>

export const ThreadHandoffPreview = z.object({
  peer: z.object({ id: PeerId, name: z.string() }),
  refusal: z.string().optional(),
  unreachable: z.string().optional(),
  destination: z.object({ project: z.string(), dir: z.string(), home: z.boolean().optional() }).optional(),
})
export type ThreadHandoffPreview = z.infer<typeof ThreadHandoffPreview>

export const ThreadHandoffInput = z.object({
  slug: ThreadSlug,
  peerId: PeerId,
  instructions: z.string().trim().min(1).max(20_000),
  includeContext: z.boolean().optional(),
  waitForCompletion: z.boolean().optional(),
}).strict()
export type ThreadHandoffInput = z.infer<typeof ThreadHandoffInput>

export const ThreadHandoffResult = z.object({
  id: z.string(),
  peer: z.object({ id: PeerId, name: z.string() }),
  slug: ThreadSlug,
  handle: z.string().optional(),
  project: z.string(),
  waiting: z.boolean(),
})
export type ThreadHandoffResult = z.infer<typeof ThreadHandoffResult>

export const RemoteHandoffState = z.enum(["running", "needs_input", "done", "archived", "error"])
export type RemoteHandoffState = z.infer<typeof RemoteHandoffState>

/** Stored on the destination child's session row so it knows where it came from and where to push completion. */
export const RemoteHandoffOrigin = z.object({
  handoffId: z.string(),
  peerId: PeerId,
  peerName: z.string(),
  parentSlug: ThreadSlug,
  parentHandle: z.string().optional(),
  parentTitle: z.string(),
  parentProjectName: z.string(),
  identities: z.array(z.string()).default([]),
  at: z.string(),
})
export type RemoteHandoffOrigin = z.infer<typeof RemoteHandoffOrigin>

export function parseHandoffOrigin(raw: unknown): RemoteHandoffOrigin | undefined {
  if (typeof raw !== "string" || !raw) return undefined
  try {
    const parsed = RemoteHandoffOrigin.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** Normalize a machine name for matching: case-insensitive, `.local` and any domain suffix stripped. */
export function peerNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\.local$/, "").split(".")[0] ?? ""
}

/** The paired machine a worker's `machine:` names, matched loosely by normalized host name. */
export function peerNamed<T extends { name: string }>(peers: readonly T[], name: string): T | undefined {
  const target = peerNameKey(name)
  if (!target) return undefined
  return peers.find((peer) => peerNameKey(peer.name) === target)
}

/** One-time worker-only note prepended to the next follow-up when a machine was paired mid-thread. */
const PEERS_AVAILABLE_HEAD = "⟦ntwine⟧ Paired machine"
const PEERS_AVAILABLE_TAIL = "the user's card offers Move or Send."

export function peersAvailableNote(selfName: string, peers: readonly string[]): string | undefined {
  if (peers.length === 0) return undefined
  const names = peers.map((name) => `\`${name}\``).join(", ")
  const plural = peers.length === 1 ? "is" : "are"
  const noun = peers.length === 1 ? "machine" : "machines"
  return (
    `${PEERS_AVAILABLE_HEAD}${peers.length === 1 ? "" : "s"} now available: ${names} (this machine is \`${selfName}\`). ` +
    `Whenever any automatable work belongs on ${peers.length === 1 ? "that" : "a paired"} ${noun}, rest on an \`\`\`awaiting fence ` +
    `with \`machine: <name>\` (whole-thread move) or \`machine: <name>\` + \`handoff:\` (scoped subset) — ${PEERS_AVAILABLE_TAIL}`
  )
}

/** Display projection: strip the one-time paired-machine availability note prepended for the worker. */
export function stripPeersAvailableNote(text: string): string {
  if (!text.startsWith(PEERS_AVAILABLE_HEAD)) return text
  const end = text.indexOf("\n\n")
  if (end < 0) return text
  if (!text.slice(0, end).endsWith(PEERS_AVAILABLE_TAIL)) return text
  return text.slice(end).replace(/^\n+/, "")
}

/**
 * What a move would do, checked on both machines before anything changes. `refusal` set means it
 * cannot run now, and says why in the human's words.
 */
export const ThreadMovePreview = z.object({
  peer: z.object({ id: PeerId, name: z.string() }),
  refusal: z.string().optional(),
  /** The other machine gave no answer at all (down, asleep, a stale address): not a refusal, since asking
   *  again can succeed, so the dialog offers that. The move is refused while it is set, as for `refusal`. */
  unreachable: z.string().optional(),
  /** The destination's checkout of the project, when it has one. */
  destination: z.object({ project: z.string(), dir: z.string() }).optional(),
  /** Which checkout the thread works in, relative to the project ("." is the main checkout). */
  checkout: z.object({ rel: z.string(), branch: z.string().nullable() }).optional(),
  /** Uncommitted files that move with the thread. */
  wipPaths: z.array(z.string()).default([]),
  /** Uncommitted files in a shared main checkout that are not this thread's edits, so stay here. */
  leftBehind: z.array(z.string()).default([]),
  /** Commits the destination does not have yet, by count (from the bundle). */
  bytes: z.number().int().optional(),
  /** True when both machines have thread sync enabled: hands control over while keeping both synced. */
  synced: z.boolean().optional(),
})
export type ThreadMovePreview = z.infer<typeof ThreadMovePreview>

export const ThreadMoveResult = z.object({
  peer: z.object({ id: PeerId, name: z.string() }),
  slug: ThreadSlug,
  /** Anything the human should know about what did not come along. */
  notes: z.array(z.string()).default([]),
})
export type ThreadMoveResult = z.infer<typeof ThreadMoveResult>

/** Stamped on a thread's row on the machine it LEFT (`moved_to`) and the one it ARRIVED at (`moved_from`). */
export const ThreadMoveStamp = z.object({
  peerId: PeerId,
  peerName: z.string(),
  at: z.string(),
  moveId: z.string(),
  /**
   * The move was sent and its answer never came back (the connection dropped). The thread may or may not
   * be on the other machine, so it runs on neither until the human retries the move (which the other
   * machine answers idempotently) or keeps it here.
   */
  pending: z.boolean().optional(),
})
export type ThreadMoveStamp = z.infer<typeof ThreadMoveStamp>

/** One computer holding a synced copy of a thread (peer-sync.ts). */
export const ThreadSyncMachine = z.object({
  id: PeerId,
  name: z.string(),
  /** True for the machine serving this view. */
  local: z.boolean().optional(),
  /** True for the machine that currently owns or is running this thread. */
  active: z.boolean().optional(),
})
export type ThreadSyncMachine = z.infer<typeof ThreadSyncMachine>

/**
 * ONE MOVE IN A THREAD'S HISTORY, kept on its session row (`move_log`, JSON) and carried along with it, so
 * every machine it has been on can draw where in the conversation it changed hands ("Moved to B").
 * `at` is the moment the machine it left packed it up, on that machine's clock: the same clock as every
 * message before it, so the divider can only land after them.
 */
export interface MoveLogEntry {
  from: string
  to: string
  at: string
  moveId: string
}

/** The longest history a row keeps: the newest moves, which are the ones anyone scrolls to. */
const MOVE_LOG_MAX = 50

/** A row's `move_log`, read defensively: it arrived from another machine, so anything malformed is dropped. */
export function moveLogOf(raw: unknown): MoveLogEntry[] {
  if (typeof raw !== "string" || !raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const text = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max
  return parsed
    .filter((entry): entry is MoveLogEntry => !!entry && typeof entry === "object" &&
      text(entry.from, 200) && text(entry.to, 200) && text(entry.at, 40) && !Number.isNaN(Date.parse(entry.at)) && text(entry.moveId, 64))
    .map(({ from, to, at, moveId }) => ({ from, to, at, moveId }))
    .slice(-MOVE_LOG_MAX)
}

/** `raw` with `entry` added, as stored JSON. A move already recorded (a retry) is not recorded twice. */
export function appendMoveLog(raw: unknown, entry: MoveLogEntry): string {
  const log = moveLogOf(raw).filter((existing) => existing.moveId !== entry.moveId)
  return JSON.stringify([...log, entry].slice(-MOVE_LOG_MAX))
}

/** The refusal every verb that would run a moved-away thread answers with. */
export function movedAwayRefusal(peerName: string): string {
  return `This thread moved to ${peerName}. Continue it there.`
}
