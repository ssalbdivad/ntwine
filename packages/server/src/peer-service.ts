import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { Readable } from "node:stream"
import { hostname, networkInterfaces, tmpdir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import {
  Backend,
  isDirectSubAgent,
  parseHandoffOrigin,
  remoteSpinoffContext,
  Settings,
  spinoffChildPrompt,
  spinoffNameSource,
  threadHandle,
  type PeerListener,
  type PeerPairCode,
  type PeerPingResult,
  type PeersState,
  type PeerSyncStatus,
  type PeerView,
  type RemoteHandoffOrigin,
  type RemoteHandoffState,
  type ThreadHandoffPreview,
  type ThreadHandoffResult,
  type ThreadMovePreview,
  type ThreadMoveResult,
  type ThreadMoveStamp,
  type ThreadSyncMachine,
} from "@ntwine/shared"
import type { AppContext } from "./context.ts"
import { recordAudit, withRequestOrigin, type AuditLog, type RequestOrigin } from "./audit.ts"
import { appServerTurnStalled, hasHumanSteps, heldQuestionRows, registeredDoneFence } from "./board.ts"
import { discoverTranscriptDir } from "./discover.ts"
import { editedFilesOf } from "./edited-files.ts"
import { isHomeWorkspace } from "./home-workspace.ts"
import { log } from "./logging.ts"
import {
  ENVELOPE_HEADER_BYTES,
  frameMessage,
  macsMatch,
  normalizePairCode,
  openRequest,
  pairMac,
  peerFingerprint,
  peerIdOf,
  PeerCryptoError,
  publicKeyObject,
  requestSender,
  sealRequest,
  unframeMessage,
  type PeerKeyPair,
} from "./peer-crypto.ts"
import {
  createPairCodes,
  DEFAULT_PEER_PORT,
  loadOrCreatePeerKey,
  openPeerStore,
  openSeenRequests,
  peersFilePath,
  peerView,
  seenRequestsPath,
  syncCachePath,
  type PeerRecord,
  type PeerStore,
} from "./peer-store.ts"
import { openPeerSyncStore } from "./peer-sync-store.ts"
import {
  applySyncTombstones,
  applyThreadSync,
  buildProjectCatalog,
  haveFilesForThread,
  packThreadSync,
  parseSyncManifest,
  planSyncDiff,
  type ApplyThreadSyncSkipCode,
  type SyncCatalogTombstone,
  type SyncHaveFile,
  type SyncProjectCatalog,
  type SyncProjectInfo,
} from "./peer-sync.ts"
import { cwdSlug, workDirOf } from "./project.ts"
import { isBrokerClaudeRow, isHeadlessRow, isHeldRow, type SessionRow, type ThreadSpinoffRow } from "./storage.ts"
import { restingBlock, type RestingBlock } from "./thread-hibernation.ts"
import { leadingCd, newestTranscriptCwd, resolveThreadWorkingDir } from "./thread-cwd.ts"
import { BundleError, unpackBundle } from "./thread-bundle.ts"
import {
  acceptSyncedHandover,
  armedAutomationsOf,
  exportThread,
  importThread,
  isValidMoveGit,
  manifestMovableBackend,
  markMovedAway,
  markMoveNoteTold,
  moveArrivalMessage,
  movedNote,
  untoldMoveNote,
  movableBackendOf,
  setMovedTo,
  settleOriginForSyncedHandover,
  movedAwayBlock,
  movedStamp,
  MoveRefusal,
  parseManifest,
  pendingWakes,
  slugStanding,
  UNSUPPORTED_MOVE_BACKEND_REFUSAL,
  type MoveGit,
} from "./thread-move.ts"
import { readThreadTranscript } from "./transcript.ts"
import { enqueueMoveArrivalWake, enqueueRemoteHandoffWake } from "./scheduler.ts"
import { restoreWip, revertMovedPaths, snapshotWip, threadCheckout, writeWipBundle } from "./thread-wip.ts"

// MOVING A THREAD BETWEEN TWO PAIRED MACHINES — the machine-level service (plans/thread-handoff.md).
//
// One per server, like the editor bridge: a pairing is between machines, and the routes it answers
// (`/_ntwine/peer/v1/*`) are machine-scoped. It owns this machine's peer key, the paired machines, the
// short-lived pairing codes, the optional network listener, and both ends of a move: the ORIGIN side
// (`preview`, `move`), driven by the human through a project's router, and the DESTINATION side
// (`handle`), driven by the other machine over the encrypted channel (peer-crypto.ts).

export const PEER_ROUTE_PREFIX = "/_ntwine/peer/v1/"
/** A paired machine's whole request: the bundle plus its envelope. Matches BUNDLE limits with room. */
const MAX_CALL_BYTES = 400 * 1024 * 1024
/** Call bodies read at once, from paired machines (see handleCall). */
const MAX_BODIES_READING = 2
const MAX_PAIR_BYTES = 16 * 1024
/** How far a request's own clock may be from ours, and how long its id is remembered against a replay. */
const REPLAY_WINDOW_MS = 5 * 60_000
const PROTOCOL = 1

export interface PeerServiceDeps {
  home: string
  /** The machine-wide audit trail. */
  audit?: AuditLog
  /** Every registered project, for matching a project by its git remotes. */
  workspaces: () => readonly { id: string; path: string; name?: string; stale?: boolean }[]
  /** Open a registered project's context (index.ts tenants.activate). */
  openProject: (projectId: string) => Promise<AppContext | undefined>
  /** Overrides for tests. */
  name?: string
  fetch?: typeof fetch
  storePath?: string
  agyHome?: string
  codexHome?: string
  /** Start the network listener when the saved setting says so. Off in tests unless asked. */
  startListener?: boolean
  /** Start the background thread-sync loop when any peer opts in. Off in tests unless asked. */
  startSync?: boolean
  /** Background thread-sync interval in ms (default 15s). */
  syncIntervalMs?: number
  /** Fired whenever peers or the network listener change so every open tab refreshes its peer list. */
  onPeersChanged?: () => void
}

export type HandoffRequest = {
  slug: string
  peerId: string
  instructions: string
  includeContext?: boolean
  waitForCompletion?: boolean
  parentHandle?: string
  parentDigest?: { request?: string; handoff?: string }
}

export type RemoteHandoffUpdate = {
  state: RemoteHandoffState
  handle?: string
  summary?: string
}

export type ClaimForRunOptions = {
  /** Interrupt an actively running agent on the owning peer and take over the thread locally. */
  forceTakeover?: boolean
}

export type PeerRunningDetail = {
  peerName: string
}

/**
 * Thrown by `claimForRun` when an agent is actively running (not waiting/stalled/idle) on the synced
 * peer that currently owns this thread and `forceTakeover` was not requested. Surfaced in the RPC
 * error envelope so the UI can prompt the human to interrupt and take over.
 */
export class PeerRunningError extends Error {
  readonly peerRunning: PeerRunningDetail
  constructor(peerName: string, message?: string) {
    super(message ?? `This thread is actively running on ${peerName}`)
    this.name = "PeerRunningError"
    this.peerRunning = { peerName }
  }
}

export interface PeerService {
  state(): PeersState
  mintPairCode(): PeerPairCode
  join(url: string, code: string): Promise<PeerView>
  unpair(id: string): Promise<void>
  setAddress(id: string, url: string): PeerView
  setSync(id: string, enabled: boolean): PeerView
  syncNow(id: string): Promise<PeerSyncStatus>
  /** Nudge background sync after a local thread change (debounced; no-op if no peer opts in). */
  notifyChange(projectId?: string, slug?: string): void
  /** O(1) check: true while a paired peer currently owns and is actively running this synced thread. */
  isRemoteThreadActive(slug: string, sessionId: string): boolean
  /** O(1) lookup: computers holding a synced copy of this thread (with the active/owning one marked), or undefined if not synced. */
  syncedMachinesFor(slug: string, sessionId: string, localActive?: boolean): ThreadSyncMachine[] | undefined
  /**
   * Claim ownership before running a follow-up on a synced thread last active on another machine.
   * Takes over immediately when no agent is actively running there (open, resting, waiting, or stalled);
   * throws `PeerRunningError` while an agent is actively executing unless `opts.forceTakeover` is set,
   * in which case the peer interrupts and stops the agent before handing over. Pulls any un-synced tail;
   * offline-tolerant. Returns an optional one-time worker path-mapping note when ownership switched machines.
   */
  claimForRun(ctx: AppContext, row: SessionRow, opts?: ClaimForRunOptions): Promise<{ note?: string }>
  setListener(enabled: boolean, port?: number): Promise<PeerListener>
  ping(id: string): Promise<PeerPingResult>
  preview(ctx: AppContext, slug: string, peerId: string): Promise<ThreadMovePreview>
  move(ctx: AppContext, slug: string, peerId: string): Promise<ThreadMoveResult>
  /** Preview a scoped cross-machine handoff (Remote Spinoff): resolves destination project (or Home). */
  previewHandoff(ctx: AppContext, slug: string, peerId: string): Promise<ThreadHandoffPreview>
  /** Dispatch a focused subset of work to a paired machine while keeping the parent thread alive here. */
  handoff(ctx: AppContext, input: HandoffRequest): Promise<ThreadHandoffResult>
  /** Poll a paired machine for a waiting remote spinoff's live state (NAT-proof fallback). */
  pollHandoffStatus(ctx: AppContext, spinoff: ThreadSpinoffRow): Promise<RemoteHandoffUpdate | undefined>
  /** Best-effort push from destination to origin when a remote spinoff child reaches a terminal state. */
  pushHandoffUpdate(peerId: string, payload: { handoffId: string; parentSlug: string; identities: string[]; state: RemoteHandoffState; handle?: string; summary?: string }): Promise<boolean>
  /** Apply a polled or pushed remote spinoff update on the origin machine, waking the parent on completion. */
  applyRemoteHandoffUpdate(ctx: AppContext, spinoff: ThreadSpinoffRow, update: RemoteHandoffUpdate): void
  /** Take back a thread this machine moved away, from the machine holding it. */
  recall(ctx: AppContext, slug: string): Promise<ThreadMoveResult>
  /** Clear a move whose answer never came back, keeping the thread on this machine. */
  keepHere(ctx: AppContext, slug: string): void
  /** Why this thread may not run here right now, or undefined. Every path that would run it asks. */
  blocked(projectId: string, row: Pick<SessionRow, "slug" | "moved_to"> | undefined): string | undefined
  /** `/_ntwine/peer/v1/*`, from the board's port or the network listener. */
  handle(request: Request, origin: RequestOrigin): Promise<Response>
  close(): Promise<void>
}

/**
 * Thrown when a request was sent and no answer this machine can AUTHENTICATE came back: the other machine
 * may or may not have acted. That covers no answer at all, a plain HTTP error, a body that is not a sealed
 * answer, and one that fails to open: anyone on the path (a relay, a tunnel, the LAN) can produce those,
 * so none of them is evidence of what the other machine did.
 */
class UnconfirmedError extends Error {}

/**
 * The other machine's own sealed `{ ok: false }`: it authenticated, so it is the other machine saying it
 * did not act. The ONLY failure a move may treat as "nothing happened there" and undo its stamp on.
 */
class PeerRefusal extends Error {
  readonly code?: string
  constructor(message: string, code?: string) {
    super(message)
    if (code) this.code = code
  }
}

const SYNC_NOT_ENABLED_CODE = "sync-not-enabled"
const THREAD_RUNNING_ON_PEER_CODE = "thread-running-on-peer"
const DEFAULT_SYNC_INTERVAL_MS = 15_000
const SYNC_NUDGE_DEBOUNCE_MS = 1_500

type ThreadActivityState = {
  /** True while the thread has live work, a pending human approval, or a queued wake (protects background sync). */
  active: boolean
  /** True ONLY while an agent is actively executing right now (not waiting on a human, not stalled, not idle). */
  activelyRunning: boolean
  /** True while a live daemon is parked on a human approval or question prompt. */
  waitingOnHuman: boolean
}

/**
 * No answer at all to a request that acts on nothing (a preview, a ping): the connection failed or timed
 * out before anything was said. Unlike a refusal it is about the network or the other machine being down
 * right now, so asking again can succeed — the move dialog offers exactly that (2026-11-24: a preview the
 * Mac did not answer read as a refusal, with Move disabled and no way to ask again, and the maintainer
 * took the whole button for dead).
 */
class PeerUnreachable extends Error {}

/**
 * Why a request got no answer, in words the human can act on. Node's `fetch` says "fetch failed" for every
 * connection error and keeps the reason in `cause` (undici's code), so without this the dialog and
 * Settings → Other machines both showed "(fetch failed)" for a refused port, a dead route and a timeout alike.
 */
export function noAnswerReason(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return String(error)
  if (error.name === "TimeoutError") return `no answer in ${timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)}m` : `${Math.round(timeoutMs / 1000)}s`}`
  const cause = error.cause instanceof Error ? error.cause as Error & { code?: unknown } : undefined
  switch (cause?.code) {
    // undici gives up on a connect after 10s; a peer that drops packets (a firewall in stealth mode,
    // a sleeping machine) ends here.
    case "UND_ERR_CONNECT_TIMEOUT": return "the connection timed out"
    case "ECONNREFUSED": return "nothing is listening on that port"
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "EHOSTDOWN": return "that address is unreachable"
    case "ENOTFOUND":
    case "EAI_AGAIN": return "that name does not resolve"
    case "ECONNRESET":
    case "UND_ERR_SOCKET": return "the connection was cut"
  }
  // Anything else (fetch's own "bad port" refusal among them) is still truer in the cause's words.
  return cause?.message || error.message
}

// ---- git remotes: how two machines agree they hold the same project ----

/**
 * A remote URL as `host/owner/repo` (lowercased, no scheme, user, port or `.git`), or `file:<realpath>`
 * for a remote on this disk. Two checkouts are the same project when they share one.
 */
export function remoteIdentity(url: string, cwd: string): string | undefined {
  const trimmed = url.trim()
  if (!trimmed) return undefined
  const clean = (path: string) => path.replace(/\.git\/?$/, "").replace(/\/+$/, "").replace(/^\/+/, "").toLowerCase()
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(trimmed)
  if (scp && !isAbsolute(trimmed)) return `${scp[1]!.toLowerCase()}/${clean(scp[2]!)}`
  const parsed = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?(\/.*)?$/i.exec(trimmed)
  if (parsed && parsed[1]!.toLowerCase() !== "file") return `${parsed[2]!.toLowerCase()}/${clean(parsed[3] ?? "")}`
  const local = parsed ? decodeURIComponent(trimmed.replace(/^file:\/\//i, "")) : trimmed
  const absolute = resolve(cwd, local)
  try {
    return `file:${realpathSync(absolute).replace(/\/+$/, "").replace(/\.git$/, "")}`
  } catch {
    return `file:${absolute.replace(/\/+$/, "").replace(/\.git$/, "")}`
  }
}

export function remoteIdentities(dir: string): string[] {
  let out: string
  try {
    out = execFileSync("git", ["remote", "-v"], { cwd: dir, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return []
  }
  const ids = new Set<string>()
  for (const line of out.split("\n")) {
    const url = line.split(/\s+/)[1]
    const id = url ? remoteIdentity(url, dir) : undefined
    if (id) ids.add(id)
  }
  return [...ids].sort()
}

// ---- the resting check, in the operator's words ----

const RESTING_BLOCKS: Record<RestingBlock, string> = {
  "no-telemetry": "This thread's state cannot be read yet; try again in a moment",
  "no-transcript": "This thread has no transcript to move yet",
  "turn-in-flight": "Wait for the thread to come to rest",
  "awaiting-a-human": "Answer the thread's open approval or question in the composer first",
  "pending-approval": "Answer the thread's open approval first",
  "sub-agents": "Wait for the thread's sub-agents to finish",
  "background-shells": "Wait for the thread's background shells to finish, or stop them",
  "undelivered-input": "Wait for the last message to reach the worker",
}

function selfAddresses(listener: { enabled: boolean; port: number }, name: string): string[] {
  if (!listener.enabled) return []
  const out = [`http://${name}.local:${listener.port}`]
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue
      out.push(`http://${entry.address}:${listener.port}`)
    }
  }
  return out
}

function machineName(): string {
  return hostname().replace(/\.local$/i, "").split(".")[0] || "this machine"
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "")
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("An address starts with http:// or https://")
  return `${parsed.protocol}//${parsed.host}`
}

interface BodyReader {
  /** What has arrived once at least `n` bytes have (or the body ended first); undefined past the limit. */
  readAtLeast(n: number): Promise<Buffer | undefined>
  /** The whole body; undefined past the limit. */
  readAll(): Promise<Buffer | undefined>
}

/**
 * A request body pulled only as far as it is asked for. The call route reads the envelope header, judges
 * the sender, and only then reads the rest: before 2026-11-12 it read up to MAX_CALL_BYTES first, so
 * anyone who could reach the route — no session needed, unbounded concurrency — could make the server
 * hold 400 MB (twice that once concatenated) per request before it said "not paired".
 */
function bodyReader(request: Pick<Request, "headers" | "body">, max: number): BodyReader {
  const declared = Number(request.headers.get("content-length") ?? "NaN")
  const tooLarge = Number.isFinite(declared) && declared > max
  const reader = request.body?.getReader()
  const chunks: Buffer[] = []
  let total = 0
  let ended = !reader
  const readAtLeast = async (n: number): Promise<Buffer | undefined> => {
    if (tooLarge) return undefined
    while (total < n && !ended) {
      const { done, value } = await reader!.read()
      if (done) {
        ended = true
        break
      }
      total += value.byteLength
      if (total > max) {
        await reader!.cancel().catch(() => {})
        return undefined
      }
      chunks.push(Buffer.from(value))
    }
    if (chunks.length > 1) chunks.splice(0, chunks.length, Buffer.concat(chunks))
    return chunks[0] ?? Buffer.alloc(0)
  }
  return { readAtLeast, readAll: () => readAtLeast(Number.POSITIVE_INFINITY) }
}

const plain = (status: number, text: string) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } })

/** This machine and the machines it is paired with, by name. */
export interface PairedMachines {
  self: string
  peers: string[]
}

// THE ONE LIVE SERVICE, for readers with no handle on it. A worker's contract names the paired machines
// (dispatch.ts workerCapabilities) so the worker can write `machine: <name>` when what is left belongs on
// one, and the contract is built at every dispatch and resume from places the AppContext never reaches
// (a scheduler wake, a shell-stop notice). One peer service runs per server, so a module reading is the
// honest shape; close() releases it.
let livePaired: (() => PairedMachines) | undefined

/** The paired machines right now, or undefined when this server runs no peer service or pairs with none. */
export function pairedMachines(): PairedMachines | undefined {
  const reading = livePaired?.()
  return reading && reading.peers.length > 0 ? reading : undefined
}

export function createPeerService(deps: PeerServiceDeps): PeerService {
  const fetchImpl = deps.fetch ?? fetch
  const key: PeerKeyPair = loadOrCreatePeerKey(deps.home)
  const selfId = peerIdOf(key.publicKey)
  const name = deps.name ?? machineName()
  const storeFile = deps.storePath ?? peersFilePath(deps.home)
  const store: PeerStore = openPeerStore(storeFile)
  const codes = createPairCodes()
  const seen = openSeenRequests(seenRequestsPath(storeFile))
  const syncStore = openPeerSyncStore(syncCachePath(storeFile))
  const syncRuntime = new Map<string, PeerSyncStatus>()
  const inFlightSync = new Map<string, Promise<PeerSyncStatus>>()
  const resyncWanted = new Set<string>()
  let syncInterval: ReturnType<typeof setInterval> | undefined
  let syncNudgeTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  /** Threads leaving or coming back right now, `<projectId>:<slug>`, to what running them would be refused with. */
  const moving = new Map<string, string>()
  /**
   * The move id of the ONE import running here, server-wide. Taken before the bundle is unpacked: an
   * import holds its body, its decrypted copy and up to BUNDLE_MAX_BYTES inflated, about 2 GB at the
   * limits, so two at once must not stack. It also keeps two deliveries of one move from interleaving,
   * which a per-thread lock did until 2026-11-12.
   */
  let arriving: string | undefined
  const identityCache = new Map<string, { at: number; ids: string[] }>()
  let listener: { server: Server; port: number } | undefined
  let listenerError: string | undefined

  const audit = (action: "peerPair" | "peerUnpair" | "threadMoveOut" | "threadMoveIn" | "threadHandoffOut" | "threadHandoffIn" | "threadSync", outcome: "ok" | "refused", fields: { error?: string; project?: { id: string | null; dir: string | null }; thread?: string; detail?: Record<string, unknown> }) =>
    recordAudit(deps.audit, () => ({
      action,
      outcome,
      ...(fields.error ? { error: fields.error } : {}),
      project: fields.project ?? { id: null, dir: null },
      ...(fields.thread ? { thread: fields.thread } : {}),
      ...(fields.detail ? { detail: fields.detail } : {}),
    }))

  const notifyPeersChanged = () => {
    try {
      deps.onPeersChanged?.()
    } catch {
      // A subscriber error never breaks a peer mutation.
    }
  }

  const peerRef = (record: Pick<PeerRecord, "id" | "name">) => ({ id: record.id, name: record.name, fingerprint: peerFingerprint(record.id) })

  const requirePeer = (id: string): PeerRecord => {
    const record = store.get(id)
    if (!record) throw new Error("That machine is not paired with this one")
    if (!record.url) throw new Error(`No address is saved for ${record.name}. Add one in Settings → Other machines`)
    return record
  }

  // ---- outbound ----

  /**
   * One request to a paired machine. `acts`: the request may change the other machine's state (an import),
   * so every failure that is not the other machine's own sealed refusal is an UnconfirmedError, and the
   * caller must not read it as "nothing happened there". Without `acts` there is nothing to confirm and
   * every failure is a plain Error.
   */
  async function call(peer: PeerRecord, op: string, args: unknown, options: { blob?: Buffer; timeoutMs?: number; acts?: boolean } = {}): Promise<unknown> {
    return (await exchange(peer, op, args, options)).result
  }

  /** `call`, keeping the blob the answer carries (a thread handed back travels in the answer). */
  async function exchange(peer: PeerRecord, op: string, args: unknown, options: { blob?: Buffer; timeoutMs?: number; acts?: boolean } = {}): Promise<{ result: unknown; blob: Buffer }> {
    const failed = (message: string) => {
      store.update(peer.id, { lastError: message })
      return options.acts ? new UnconfirmedError(message) : new Error(message)
    }
    const plaintext = frameMessage({ op, id: randomUUID(), ts: Date.now(), from: { name }, args }, options.blob)
    const sent = sealRequest(key, Buffer.from(peer.publicKey, "base64url"), plaintext)
    let response: Response
    const timeoutMs = options.timeoutMs ?? 30_000
    try {
      response = await fetchImpl(`${peer.url}${PEER_ROUTE_PREFIX}call`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array(sent.body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      // A timeout may have been acted on, and a refused connection is indistinguishable from one cut
      // after delivery by anything on the path. A request that acts on nothing has nothing to confirm, so
      // it says only that there was no answer, which is worth asking again.
      const message = `${peer.name} did not answer at ${peer.url} (${noAnswerReason(error, timeoutMs)})`
      if (options.acts) throw failed(message)
      failed(message)
      throw new PeerUnreachable(message)
    }
    let body: Buffer | undefined
    try {
      // Bounded like a request: an answer can carry a whole thread now, and nothing has authenticated it yet.
      body = await bodyReader(response, MAX_CALL_BYTES).readAll()
    } catch (error) {
      throw failed(`${peer.name}'s answer was cut off (${error instanceof Error ? error.message : String(error)})`)
    }
    if (!body) throw failed(`${peer.name}'s answer was too large`)
    if (response.status !== 200) {
      // Unsealed, so unauthenticated whatever it says: the other machine's own pre-envelope refusals
      // ("not paired") travel this way, and so does anything a relay or the LAN path makes up. Before
      // 2026-11-12 a plain 4xx to an import counted as a refusal and cleared the move's stamp — a forged
      // one left the thread running here while it was already imported there.
      const text = body.toString("utf8").slice(0, 300).trim()
      throw failed(response.status === 403 && text
        ? `${peer.name} refused this machine: ${text}`
        : `${peer.name} answered ${response.status} at ${peer.url}${text ? ` (${text})` : ""}`)
    }
    let head: { ok?: boolean; result?: unknown; error?: string; unconfirmed?: boolean; code?: string }
    let blob: Buffer
    try {
      const framed = unframeMessage(sent.openResponse(body))
      head = framed.head as typeof head
      blob = framed.blob
    } catch {
      throw failed(`${peer.name}'s answer could not be verified`)
    }
    store.update(peer.id, { lastSeenAt: new Date().toISOString(), lastError: undefined })
    if (!head.ok) {
      const message = head.error ?? `${peer.name} refused`
      // Sealed, but the other machine saying it cannot tell yet (the same move still arriving there).
      if (options.acts && head.unconfirmed === true) throw new UnconfirmedError(message)
      const err = new PeerRefusal(message, typeof head.code === "string" ? head.code : undefined)
      throw options.acts ? err : Object.assign(new Error(message), ...(err.code ? [{ code: err.code }] : []))
    }
    return { result: head.result, blob }
  }

  // ---- matching a project by remote ----

  function projectFor(identities: readonly string[]): { id: string; path: string; name: string } | undefined {
    const wanted = new Set(identities)
    for (const entry of deps.workspaces()) {
      if (entry.stale || !existsSync(entry.path)) continue
      const cached = identityCache.get(entry.path)
      const ids = cached && Date.now() - cached.at < 60_000 ? cached.ids : remoteIdentities(entry.path)
      identityCache.set(entry.path, { at: Date.now(), ids })
      if (ids.some((id) => wanted.has(id))) return { id: entry.id, path: entry.path, name: entry.name ?? basename(entry.path) }
    }
    return undefined
  }

  /** Match by git remote first; fall back to Home so scoped handoffs work for Home, gitless, or multi-repo tasks. */
  function projectForOrHome(identities: readonly string[]): { id: string; path: string; name: string; home: boolean } | undefined {
    const matched = identities.length > 0 ? projectFor(identities) : undefined
    if (matched) return { ...matched, home: isHomeWorkspace(matched.id) }
    const homeEntry = deps.workspaces().find((entry) => isHomeWorkspace(entry.id) && !entry.stale && existsSync(entry.path))
    if (homeEntry) return { id: homeEntry.id, path: homeEntry.path, name: homeEntry.name ?? "Home", home: true }
    return undefined
  }

  // ---- the origin side ----

  type LocalRefusalOptions = {
    ownMove?: boolean
    allowHome?: boolean
  }

  /** `ownMove`: asked from inside the move that holds this thread's in-flight slot, which must not refuse itself. */
  function localRefusal(ctx: AppContext, row: SessionRow | undefined, opts: LocalRefusalOptions = {}): string | undefined {
    const { ownMove = false, allowHome = false } = opts
    if (!row) return "No such thread in this project"
    const away = ownMove ? movedAwayBlock(row.moved_to) : blocked(ctx.project.id, row)
    if (away) return away
    if (isHeldRow(row)) return "Start this thread before moving it"
    const movable = movableBackendOf(row)
    if (!movable) return UNSUPPORTED_MOVE_BACKEND_REFUSAL
    if (movable === "antigravity" && !row.agent_session_id) return "This thread has no Antigravity conversation to move yet"
    if (movable === "codex" && !row.agent_session_id) return "This thread has no Codex rollout to move yet"
    if (workDirOf(ctx.project) !== ctx.project.dir && !(allowHome && isHomeWorkspace(ctx.project.id))) {
      return "A thread in Home cannot move: Home is not a repository both machines share"
    }
    // The resting gate, backend-neutral: nothing running, nothing owed to the worker.
    let pendingInteractions = 1
    try {
      pendingInteractions = ctx.storage.interactions.listPending({ projectId: ctx.project.id, threadSlug: row.slug, sessionId: row.session_id }).length
    } catch { /* keep the refusal */ }
    const telemetry = ctx.tailer.get(row.slug)
    const block = restingBlock({ row, telemetry, pendingInteractions })
    if (block) return RESTING_BLOCKS[block]
    if (movable === "antigravity") {
      const live = ctx.acpBridge?.turnLiveness(row.slug, row.session_id)
      if (live && (live.turnActive || live.queued > 0)) return RESTING_BLOCKS["turn-in-flight"]
    }
    if (movable === "codex") {
      if (ctx.codexAppServer?.turnLiveness(row.slug, row.session_id)?.bridgeTurn) return RESTING_BLOCKS["turn-in-flight"]
      if ((ctx.codexAppServer?.backgroundExecs(row.slug, row.session_id).length ?? 0) > 0) return RESTING_BLOCKS["background-shells"]
    }
    const answeredAt = Date.parse(telemetry?.lastAssistantAt ?? "")
    if (pendingWakes(ctx.storage.db, ctx.project.id, row.slug, Number.isFinite(answeredAt) ? answeredAt : undefined) > 0) return "A message is on its way to the worker; wait for it to land"
    return undefined
  }

  function transcriptBucket(ctx: AppContext, sessionId: string): string {
    const bucket = cwdSlug(workDirOf(ctx.project))
    const logDir = join(deps.home, ".claude", "projects", bucket)
    if (existsSync(join(logDir, `${sessionId}.jsonl`))) return bucket
    const found = discoverTranscriptDir(logDir, sessionId)
    return found ? basename(found) : bucket
  }

  interface GitPlan {
    location: { kind: "main" | "worktree"; rel: string; root: string }
    snapshot: ReturnType<typeof snapshotWip>
    /** This thread's own uncommitted edits in the project's OTHER checkouts, relative to the main one: they stay. */
    elsewhere: string[]
  }

  /** Whether the checkout goes with the thread. A worktree does, even clean: the other machine gets its
   *  branch. The main checkout does only with uncommitted work of the thread's in it; with none there is
   *  nothing to carry, and sending its HEAD would only refuse the move wherever that clone's main has
   *  moved on its own. */
  function carriesCheckout(git: GitPlan): boolean {
    return git.location.kind === "worktree" || git.snapshot.paths.length > 0
  }

  function planGit(ctx: AppContext, row: SessionRow, bucket: string, peerName: string): GitPlan | { refused: string } | undefined {
    const workDir = workDirOf(ctx.project)
    if (!existsSync(join(workDir, ".git"))) return undefined
    const messages = readThreadTranscript(ctx.project, ctx.storage, row.slug, ctx.backendFor)
    let cwd = workDir
    if (row.backend === "claude" || !row.backend) {
      const transcript = join(deps.home, ".claude", "projects", bucket, `${row.transcript_id ?? row.session_id}.jsonl`)
      cwd = (existsSync(transcript) ? newestTranscriptCwd(transcript) : undefined) ?? workDir
    } else if (row.backend === "codex") {
      cwd = resolveThreadWorkingDir({
        projectDir: workDir,
        backend: "codex",
        codexMessages: () => messages,
        sessionCwd: ctx.codexAppServer?.binding(row.slug, row.session_id)?.cwd,
      }).dir
    } else if (row.backend === "acp") {
      for (let m = messages.length - 1; m >= 0 && cwd === workDir; m--) {
        const tools = messages[m]!.tools ?? []
        for (let t = tools.length - 1; t >= 0; t--) {
          const target = leadingCd(tools[t]!.command, workDir)
          if (target && existsSync(target)) { cwd = target; break }
        }
      }
    }
    // Every file it wrote, oldest first: they say which checkout its work is in when its cwd does not, and
    // in the shared main checkout they are the only files that move.
    const editedPaths = editedFilesOf(messages, workDir)
      .map((file) => (isAbsolute(file.path) ? file.path : join(workDir, file.path)))
    const { location, elsewhere } = threadCheckout({ cwd, mainCheckout: workDir, editedPaths })
    if ("refused" in location) return location
    try {
      const snapshot = snapshotWip({ root: location.root, kind: location.kind, editedPaths, message: `ntwine: uncommitted work of @${row.slug}, moved to ${peerName}` })
      return { location, snapshot, elsewhere }
    } catch (error) {
      return { refused: `This thread's checkout could not be read (${error instanceof Error ? error.message : String(error)})` }
    }
  }

  async function preview(ctx: AppContext, slug: string, peerId: string): Promise<ThreadMovePreview> {
    const record = store.get(peerId)
    if (!record) throw new Error("That machine is not paired with this one")
    const out: ThreadMovePreview = { peer: { id: record.id, name: record.name }, wipPaths: [], leftBehind: [] }
    const row = ctx.storage.getSession(slug)
    const isHome = isHomeWorkspace(ctx.project.id)
    const allowHome = isHome && record.syncThreads === true
    const refusal = localRefusal(ctx, row, { allowHome }) ?? (record.url ? undefined : `No address is saved for ${record.name}. Add one in Settings → Other machines`)
    if (refusal) return { ...out, refusal }
    const identities = isHome ? ["home"] : remoteIdentities(workDirOf(ctx.project))
    if (!isHome && !identities.length) return { ...out, refusal: "This project has no git remote, so the other machine cannot find its copy of it" }
    const git = isHome ? undefined : planGit(ctx, row!, transcriptBucket(ctx, row!.session_id), record.name)
    if (git && "refused" in git) return { ...out, refusal: git.refused }
    if (git) {
      if (carriesCheckout(git)) out.checkout = { rel: git.location.rel, branch: git.snapshot.branch }
      out.wipPaths = git.snapshot.paths
      out.leftBehind = [...git.snapshot.leftBehind, ...git.elsewhere]
    }
    try {
      const prepared = await call(record, "prepare", {
        identities,
        slug,
        sessionId: row!.session_id,
        ...(isHome ? { home: true } : {}),
        ...(record.syncThreads ? { sync: true } : {}),
      }) as { project: string; dir: string; synced?: boolean }
      out.destination = { project: prepared.project, dir: prepared.dir }
      if (prepared.synced) out.synced = true
    } catch (error) {
      if (error instanceof PeerUnreachable) out.unreachable = error.message
      else out.refusal = error instanceof Error ? error.message : String(error)
    }
    return out
  }

  function stampFor(record: PeerRecord, moveId: string, pending?: boolean): ThreadMoveStamp {
    return { peerId: record.id, peerName: record.name, at: new Date().toISOString(), moveId, ...(pending ? { pending: true } : {}) }
  }

  interface Packed { git: GitPlan | undefined; exported: ReturnType<typeof exportThread> }

  async function releaseAcpAndWait(
    acp: NonNullable<AppContext["acpBridge"]>,
    slug: string,
    sessionId: string,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    const releasing = Promise.resolve(acp.releaseSession(slug, sessionId, "session-deleted")).catch(() => {})
    await Promise.race([
      releasing,
      new Promise((done) => setTimeout(done, timeoutMs)),
    ])
    while (Date.now() < deadline && acp.isAgentAlive(slug, sessionId)) {
      await new Promise((done) => setTimeout(done, 50))
    }
  }

  /** Stop the resting worker so nothing writes to its transcript or SQLite DB while it is copied or synced. */
  async function retireOriginDaemonForMove(ctx: AppContext, row: SessionRow): Promise<void> {
    if (row.backend === "acp") {
      if (ctx.acpBridge?.isAgentAlive(row.slug, row.session_id)) {
        await releaseAcpAndWait(ctx.acpBridge, row.slug, row.session_id, 5_000)
      }
    } else if (ctx.claudeBroker?.retireDaemon({ threadSlug: row.slug, sessionId: row.session_id })) {
      for (let waited = 0; waited < 5_000 && ctx.claudeBroker.isDaemonAlive(row.session_id); waited += 100) {
        await new Promise((done) => setTimeout(done, 100))
      }
    }
  }

  /**
   * Stop the resting worker and pack the thread for `record`: its rows, its files and, when it goes with
   * it, its checkout. Both ways a thread leaves pack this way: a move sends the pack, a recall answers with it.
   */
  async function pack(ctx: AppContext, row: SessionRow, record: PeerRecord, moveId: string, workRoot: string): Promise<Packed> {
    // Stop the resting worker so nothing writes to its transcript or database while it is copied.
    // Its next input would cold-resume it from disk anyway; here there will be no next input.
    await retireOriginDaemonForMove(ctx, row)
    const bucket = transcriptBucket(ctx, row.session_id)
    const git = planGit(ctx, row, bucket, record.name)
    if (git && "refused" in git) throw new MoveRefusal(git.refused)
    let gitPayload: (MoveGit & { bundle: Buffer }) | null = null
    if (git && carriesCheckout(git)) {
      const file = join(workRoot, "wip.bundle")
      writeWipBundle({ root: git.location.root, wip: git.snapshot.wip, file })
      gitPayload = { rel: git.location.rel, branch: git.snapshot.branch, head: git.snapshot.head, wip: git.snapshot.wip, paths: git.snapshot.paths, bundle: readFileSync(file) }
    }
    const exported = exportThread({
      db: ctx.storage.db,
      project: { id: ctx.project.id, name: ctx.project.name, dir: ctx.project.dir, workDir: workDirOf(ctx.project), stateDir: ctx.project.stateDir },
      bucket,
      slug: row.slug,
      home: deps.home,
      moveId,
      git: gitPayload,
      ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
      ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
    })
    return { git, exported }
  }

  function revertOriginMovedPaths(git: GitPlan | undefined): string[] {
    const notes: string[] = []
    if (git && git.snapshot.paths.length) {
      try {
        const reverted = revertMovedPaths({ root: git.location.root, head: git.snapshot.head, wip: git.snapshot.wip, paths: git.snapshot.paths })
        if (reverted.kept.length) notes.push(`Left in place on ${name} because they changed during the move: ${reverted.kept.join(", ")}`)
      } catch (error) {
        notes.push(`Its uncommitted files are still on ${name} as well (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    if (git?.snapshot.leftBehind.length) notes.push(`${git.snapshot.leftBehind.length} uncommitted file(s) in ${name}'s main checkout were not this thread's edits and stayed there`)
    if (git?.elsewhere.length) notes.push(`Its uncommitted edits outside ${git.location.rel === "." ? "the main checkout" : git.location.rel} stayed on ${name}: ${git.elsewhere.join(", ")}`)
    return notes
  }

  /**
   * The other machine has the thread: this copy becomes a read-only stub naming where it went, and the
   * uncommitted files that went with it are put back as the checkout had them. Returns notes for the human.
   */
  function departed(ctx: AppContext, slug: string, record: PeerRecord, moveId: string, packed: { git: GitPlan | undefined; createdAt: string }): string[] {
    markMovedAway(ctx.storage.scope, slug, stampFor(record, moveId), { from: name, at: packed.createdAt })
    const notes = revertOriginMovedPaths(packed.git)
    void ctx.board.rebuild().catch(() => {})
    return notes
  }

  async function move(ctx: AppContext, slug: string, peerId: string): Promise<ThreadMoveResult> {
    const record = requirePeer(peerId)
    const moveKey = `${ctx.project.id}:${slug}`
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }
    const existing = ctx.storage.getSession(slug)
    const retrying = movedStamp(existing?.moved_to)
    // A retry of a move whose answer was lost re-sends under the SAME id, which the destination
    // recognises; anything else that already left is refused by localRefusal below.
    const resumeId = retrying?.pending && retrying.peerId === record.id ? retrying.moveId : undefined
    const inFlight = moving.get(moveKey)
    if (inFlight) throw new Error(inFlight)
    moving.set(moveKey, `This thread is moving to ${record.name}`)
    const workRoot = mkdtempSync(join(tmpdir(), "ntwine-move-"))
    try {
      const row = ctx.storage.getSession(slug)
      const isHome = isHomeWorkspace(ctx.project.id)
      const allowHome = isHome && record.syncThreads === true
      // A retry reads the thread as it was before its unfinished move stamped it.
      const refusal = localRefusal(ctx, row && resumeId ? { ...row, moved_to: null } : row, { ownMove: true, allowHome })
      if (refusal) throw new MoveRefusal(refusal)
      if (!row) throw new MoveRefusal("No such thread in this project")
      const identities = isHome ? ["home"] : remoteIdentities(workDirOf(ctx.project))
      if (!isHome && !identities.length) throw new MoveRefusal("This project has no git remote, so the other machine cannot find its copy of it")
      const prepared = await call(record, "prepare", {
        identities,
        slug,
        sessionId: row.session_id,
        ...(isHome ? { home: true } : {}),
        ...(record.syncThreads ? { sync: true } : {}),
        ...(resumeId ? { moveId: resumeId } : {}),
      }) as { project: string; dir: string; synced?: boolean }

      // Mutual thread sync is active: sync the thread incrementally up to date on the peer, transfer any
      // uncommitted git work, and hand control to the peer while keeping both machines synced (no stub).
      if (prepared.synced && !resumeId) {
        const ws = syncWorkspaceForCtx(ctx)
        if (!ws) throw new MoveRefusal("This project cannot be synced with the other machine")
        await retireOriginDaemonForMove(ctx, row)
        const bucket = transcriptBucket(ctx, row.session_id)
        const git = isHome ? undefined : planGit(ctx, row, bucket, record.name)
        if (git && "refused" in git) throw new MoveRefusal(git.refused)
        let gitMeta: MoveGit | null = null
        let gitBundle: Buffer | undefined
        if (git && carriesCheckout(git)) {
          const file = join(workRoot, "wip.bundle")
          writeWipBundle({ root: git.location.root, wip: git.snapshot.wip, file })
          gitMeta = { rel: git.location.rel, branch: git.snapshot.branch, head: git.snapshot.head, wip: git.snapshot.wip, paths: git.snapshot.paths }
          gitBundle = readFileSync(file)
        }
        const notRearmed = armedAutomationsOf(ctx.storage.db, ctx.project.id, slug)
        const pushed = await pushSingleThread(record, ctx, ws, slug, false, true, { forceResting: true, forHandover: true })
        if (pushed.skipped && pushed.skipCode !== "peer-ahead") {
          throw new MoveRefusal(pushed.skipReason ?? `Could not sync @${slug} to ${record.name}`)
        }
        const moveId = randomUUID()
        const createdAt = new Date().toISOString()
        const localRec = syncStore.getThreadSync(ws.key, slug)
        const localOwnerEpoch = localRec?.sessionId === row.session_id ? localRec.ownerEpoch : 1
        const handed = await call(
          record,
          "sync-handover",
          {
            identities: ws.identities,
            home: ws.home,
            slug,
            sessionId: row.session_id,
            moveId,
            createdAt,
            fromHome: deps.home,
            fromWorkDir: workDirOf(ctx.project),
            ownerEpoch: localOwnerEpoch,
            notRearmed,
            git: gitMeta,
          },
          { ...(gitBundle ? { blob: gitBundle } : {}), timeoutMs: 5 * 60_000, acts: true },
        ) as { slug: string; ownerEpoch: number; notes: string[] }
        syncStore.upsertThreadSync({
          projectKey: ws.key,
          slug,
          sessionId: row.session_id,
          ownerPeerId: record.id,
          ownerPeerName: record.name,
          ownerEpoch: handed.ownerEpoch,
          syncedFromPeerId: localRec?.syncedFromPeerId,
          syncedFromPeerName: localRec?.syncedFromPeerName,
          syncedFromHome: localRec?.syncedFromHome,
          syncedFromWorkDir: localRec?.syncedFromWorkDir,
          pathNotePending: false,
          partialActive: false,
          lastSyncedAtMs: Date.now(),
        })
        syncStore.recordThreadSyncPeer({
          projectKey: ws.key,
          slug,
          sessionId: row.session_id,
          peerId: record.id,
          peerName: record.name,
        })
        settleOriginForSyncedHandover(ctx.storage.scope, slug, { from: name, to: record.name, at: createdAt, moveId })
        const notes = [...(Array.isArray(handed.notes) ? handed.notes : []), ...revertOriginMovedPaths(git)]
        ctx.board.refresh()
        void ctx.board.rebuild().catch(() => {})
        ctx.transcriptChange.emit([slug])
        audit("threadMoveOut", "ok", {
          project: auditProject,
          thread: slug,
          detail: {
            peer: peerRef(record),
            moveId,
            synced: true,
            pushedBytes: pushed.bytes,
            wipPaths: git?.snapshot.paths.length ?? 0,
            checkout: git?.location.rel ?? null,
          },
        })
        return { peer: { id: record.id, name: record.name }, slug: handed.slug, notes }
      }

      const moveId = resumeId ?? randomUUID()
      const { git, exported } = await pack(ctx, row, record, moveId, workRoot)

      // From here the thread runs nowhere until the destination answers: a send, a wake or a reopen all
      // refuse on this stamp, and it survives a restart of this server.
      if (!resumeId) {
        setMovedTo(ctx.storage.scope, slug, stampFor(record, moveId, true))
      }
      let imported: { slug: string; notes: string[] }
      try {
        imported = await call(record, "import", { identities, moveId }, { blob: exported.blob, timeoutMs: 15 * 60_000, acts: true }) as { slug: string; notes: string[] }
      } catch (error) {
        // Only the destination's own sealed refusal says it did not import. Anything else — however
        // definite it looks — leaves the stamp pending: two live copies is the one outcome a move must
        // never produce, and a retry under the same id is safe.
        if (error instanceof PeerRefusal) {
          setMovedTo(ctx.storage.scope, slug, null)
          throw error
        }
        throw error instanceof UnconfirmedError ? error : new UnconfirmedError(error instanceof Error ? error.message : String(error))
      }

      const notes = [...imported.notes, ...departed(ctx, slug, record, moveId, { git, createdAt: exported.manifest.createdAt })]
      audit("threadMoveOut", "ok", {
        project: auditProject, thread: slug,
        detail: { peer: peerRef(record), moveId, bytes: exported.bytes, compressed: exported.blob.length, files: exported.manifest.files.length, wipPaths: git?.snapshot.paths.length ?? 0, checkout: git?.location.rel ?? null },
      })
      return { peer: { id: record.id, name: record.name }, slug: imported.slug, notes }
    } catch (error) {
      const message = error instanceof UnconfirmedError
        ? `${error.message}. The thread may already be on ${record.name}: open it there, or retry the move — a retry is safe`
        : error instanceof Error ? error.message : String(error)
      audit("threadMoveOut", "refused", { project: auditProject, thread: slug, error: message, detail: { peer: peerRef(record), unconfirmed: error instanceof UnconfirmedError } })
      void ctx.board.rebuild().catch(() => {})
      throw new Error(message)
    } finally {
      moving.delete(moveKey)
      rmSync(workRoot, { recursive: true, force: true })
    }
  }

  function keepHere(ctx: AppContext, slug: string): void {
    const row = ctx.storage.getSession(slug)
    const stamp = movedStamp(row?.moved_to)
    if (!stamp?.pending) throw new Error("This thread has no unfinished move")
    setMovedTo(ctx.storage.scope, slug, null)
    audit("threadMoveOut", "refused", { project: { id: ctx.project.id, dir: workDirOf(ctx.project) }, thread: slug, error: "kept on this machine after an unconfirmed move", detail: { peer: { id: stamp.peerId, name: stamp.peerName }, moveId: stamp.moveId } })
    void ctx.board.rebuild().catch(() => {})
  }

  // ---- scoped cross-machine handoff (Remote Spinoff) ----

  function handoffIdentities(ctx: AppContext): string[] {
    return isHomeWorkspace(ctx.project.id) ? [] : remoteIdentities(workDirOf(ctx.project))
  }

  function localHandoffRefusal(ctx: AppContext, row: SessionRow | undefined): string | undefined {
    if (!row) return "No such thread in this project"
    const away = blocked(ctx.project.id, row)
    if (away) return away
    if (isHeldRow(row)) return "Start this thread before sending a task from it"
    return undefined
  }

  async function previewHandoff(ctx: AppContext, slug: string, peerId: string): Promise<ThreadHandoffPreview> {
    const record = store.get(peerId)
    if (!record) throw new Error("That machine is not paired with this one")
    const out: ThreadHandoffPreview = { peer: { id: record.id, name: record.name } }
    const row = ctx.storage.getSession(slug)
    const refusal = localHandoffRefusal(ctx, row) ?? (record.url ? undefined : `No address is saved for ${record.name}. Add one in Settings → Other machines`)
    if (refusal) return { ...out, refusal }
    const identities = handoffIdentities(ctx)
    try {
      const prepared = await call(record, "prepare-handoff", { identities, projectName: ctx.project.name }) as { project: string; dir: string; home?: boolean }
      out.destination = { project: prepared.project, dir: prepared.dir, ...(prepared.home ? { home: true } : {}) }
    } catch (error) {
      if (error instanceof PeerUnreachable) out.unreachable = error.message
      else out.refusal = error instanceof Error ? error.message : String(error)
    }
    return out
  }

  async function handoff(ctx: AppContext, input: HandoffRequest): Promise<ThreadHandoffResult> {
    const record = requirePeer(input.peerId)
    const row = ctx.storage.getSession(input.slug)
    const refusal = localHandoffRefusal(ctx, row)
    if (refusal || !row) throw new Error(refusal ?? "No such thread in this project")
    const instructions = input.instructions.trim()
    if (!instructions) throw new Error("Instructions are required")
    const handoffId = `spn_${randomBytes(8).toString("hex")}`
    const waiting = input.waitForCompletion !== false
    const identities = handoffIdentities(ctx)
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }
    try {
      const created = await call(
        record,
        "spinoff",
        {
          handoffId,
          identities,
          parent: {
            slug: row.slug,
            ...(input.parentHandle ? { handle: input.parentHandle } : {}),
            title: row.title || row.slug,
            projectName: ctx.project.name,
          },
          instructions,
          waiting,
          ...(input.includeContext !== false && input.parentDigest ? { digest: input.parentDigest } : {}),
          ...(row.backend ? { backend: row.backend } : {}),
          ...(row.model ? { model: row.model } : {}),
          ...(row.effort ? { effort: row.effort } : {}),
        },
        { timeoutMs: 60_000, acts: true },
      ) as { slug: string; handle?: string; project: string }
      ctx.storage.insertRemoteSpinoff({
        id: handoffId,
        parentSlug: row.slug,
        instructions,
        createdAtMs: Date.now(),
        childSlug: created.slug,
        peerId: record.id,
        peerName: record.name,
        remoteProject: created.project,
        ...(created.handle ? { remoteHandle: created.handle } : {}),
        waiting,
      })
      ctx.board.refresh()
      void ctx.board.rebuild().catch(() => {})
      ctx.transcriptChange.emit([row.slug])
      audit("threadHandoffOut", "ok", {
        project: auditProject,
        thread: row.slug,
        detail: { peer: peerRef(record), handoffId, remoteSlug: created.slug, remoteProject: created.project, waiting },
      })
      return {
        id: handoffId,
        peer: { id: record.id, name: record.name },
        slug: created.slug,
        ...(created.handle ? { handle: created.handle } : {}),
        project: created.project,
        waiting,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      audit("threadHandoffOut", "refused", { project: auditProject, thread: row.slug, error: message, detail: { peer: peerRef(record), handoffId } })
      throw new Error(message)
    }
  }

  function applyRemoteHandoffUpdate(ctx: AppContext, spinoff: ThreadSpinoffRow, update: RemoteHandoffUpdate): void {
    const nowMs = Date.now()
    const terminal = update.state === "done" || update.state === "archived" || update.state === "error"
    const changedState = spinoff.remote_state !== update.state || (update.handle && spinoff.remote_handle !== update.handle)
    ctx.storage.updateRemoteSpinoff(spinoff.id, {
      remoteState: update.state,
      ...(update.handle ? { remoteHandle: update.handle } : {}),
      remoteCheckedAt: nowMs,
      ...(terminal ? {
        remoteWaiting: false,
        remoteSettledAt: nowMs,
        ...(update.summary !== undefined ? { remoteSummary: update.summary } : {}),
      } : {}),
    })
    if (terminal && spinoff.remote_waiting === 1) {
      const parent = ctx.storage.getSession(spinoff.parent_slug)
      if (parent && parent.state !== "archived" && parent.archived !== 1 && !blocked(ctx.project.id, parent)) {
        enqueueRemoteHandoffWake(ctx.storage, {
          slug: parent.slug,
          sessionId: parent.session_id,
          handoffId: spinoff.id,
          peerName: spinoff.peer_name ?? "paired machine",
          remoteSlug: spinoff.child_slug ?? spinoff.id,
          remoteHandle: update.handle ?? spinoff.remote_handle ?? undefined,
          state: update.state,
          summary: update.summary,
          nowMs,
        })
        ctx.scheduler?.kick?.()
      }
      ctx.board.refresh()
      void ctx.board.rebuild().catch(() => {})
      ctx.transcriptChange.emit([spinoff.parent_slug])
    } else if (changedState) {
      ctx.board.refresh()
      void ctx.board.rebuild().catch(() => {})
    }
  }

  async function pollHandoffStatus(ctx: AppContext, spinoff: ThreadSpinoffRow): Promise<RemoteHandoffUpdate | undefined> {
    if (!spinoff.peer_id || !spinoff.child_slug) return undefined
    const record = store.get(spinoff.peer_id)
    if (!record?.url) return undefined
    try {
      const result = await call(
        record,
        "handoff-status",
        { handoffId: spinoff.id, slug: spinoff.child_slug, identities: handoffIdentities(ctx) },
        { timeoutMs: 15_000 },
      ) as { state?: unknown; handle?: unknown; summary?: unknown } | null
      const state = typeof result?.state === "string" && ["running", "needs_input", "done", "archived", "error"].includes(result.state)
        ? (result.state as RemoteHandoffState)
        : undefined
      if (!state) return undefined
      return {
        state,
        ...(typeof result?.handle === "string" && result.handle ? { handle: result.handle } : {}),
        ...(typeof result?.summary === "string" ? { summary: result.summary } : {}),
      }
    } catch {
      ctx.storage.updateRemoteSpinoff(spinoff.id, { remoteCheckedAt: Date.now() })
      return undefined
    }
  }

  async function pushHandoffUpdate(
    peerId: string,
    payload: { handoffId: string; parentSlug: string; identities: string[]; state: RemoteHandoffState; handle?: string; summary?: string },
  ): Promise<boolean> {
    const record = store.get(peerId)
    if (!record?.url) return false
    try {
      await call(record, "handoff-update", payload, { timeoutMs: 8_000 })
      return true
    } catch {
      return false
    }
  }

  function blocked(projectId: string, row: Pick<SessionRow, "slug" | "moved_to"> | undefined): string | undefined {
    if (!row) return undefined
    const inFlight = moving.get(`${projectId}:${row.slug}`)
    if (inFlight) return inFlight
    return movedAwayBlock(row.moved_to)
  }

  /**
   * Take back a thread this machine moved away. The machine holding it packs it and answers with it (see
   * onRecall), it is imported here over its own stub, and then that machine is told to let go — so only
   * this machine has to reach that one. With that one unreachable the thread stays there: exactly one
   * machine runs a thread, and nothing here can tell that the other has stopped running it.
   */
  async function recall(ctx: AppContext, slug: string): Promise<ThreadMoveResult> {
    const row = ctx.storage.getSession(slug)
    const away = movedStamp(row?.moved_to)
    if (!row || !away) throw new Error("This thread is already on this machine")
    if (away.pending) throw new Error(movedAwayBlock(row.moved_to))
    const record = requirePeer(away.peerId)
    const moveKey = `${ctx.project.id}:${slug}`
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }
    const inFlight = moving.get(moveKey)
    if (inFlight) throw new Error(inFlight)
    // The import below holds the whole thread at once, like one sent here (see `arriving`).
    if (arriving) throw new Error(`${name} is taking in another thread; try again in a moment`)
    const recallKey = `recall:${randomUUID()}`
    arriving = recallKey
    moving.set(moveKey, `This thread is coming back from ${record.name}`)
    const say = (error: unknown) => (error instanceof Error ? error.message : String(error))
    let arrivedId: string | undefined
    try {
      const identities = remoteIdentities(workDirOf(ctx.project))
      if (!identities.length) throw new Error("This project has no git remote, so the other machine cannot find its copy of it")
      let handed: { result: unknown; blob: Buffer }
      try {
        handed = await exchange(record, "recall", { identities, slug, sessionId: row.session_id, moveId: away.moveId }, { timeoutMs: 15 * 60_000, acts: true })
      } catch (error) {
        // A refusal is that machine keeping it. Anything else may have reached it, and it then holds the
        // thread for this machine, running nowhere, until a retry from here or a choice made there.
        const message = error instanceof PeerRefusal ? say(error) : `${say(error)}. ${record.name} may be holding it for this machine: try again, or keep it there from its own copy`
        audit("threadMoveIn", "refused", { project: auditProject, thread: slug, error: message, detail: { peer: peerRef(record), recalled: true, unconfirmed: !(error instanceof PeerRefusal) } })
        throw new Error(message)
      }
      const moveId = (handed.result as { moveId?: unknown } | null)?.moveId
      if (typeof moveId !== "string") throw new Error(`${record.name} answered in a way this machine does not understand; update ntwine on both`)
      let arrived: { slug: string; notes: string[] }
      try {
        arrived = await takeIn(ctx, record, moveId, handed.blob, { slug, sessionId: row.session_id })
        arrivedId = moveId
      } catch (error) {
        // Nothing was written here, so the thread is still that machine's to run.
        try {
          await call(record, "recall-abort", { identities, slug, moveId })
        } catch (abortError) {
          throw new Error(`${say(error)}. ${record.name} could not be told to keep it (${say(abortError)}): keep it there from its own copy`)
        }
        throw new Error(`${say(error)}. It stays on ${record.name}`)
      }
      const notes = [...arrived.notes]
      try {
        const done = await call(record, "recall-done", { identities, slug, moveId }) as { notes?: unknown } | null
        if (Array.isArray(done?.notes)) notes.push(...done.notes.filter((note): note is string => typeof note === "string"))
      } catch (error) {
        // It is here and runs here. That machine's copy stays read-only until it learns so: its retry
        // re-sends under this move's id, which this machine recognises as already arrived.
        notes.push(`${record.name} did not hear that it is back (${say(error)}). Its copy there stays read-only; retry the move from it to finish`)
      }
      return { peer: { id: record.id, name: record.name }, slug: arrived.slug, notes }
    } finally {
      moving.delete(moveKey)
      if (arriving === recallKey) arriving = undefined
      if (arrivedId) queueArrivalTurn(ctx, slug, arrivedId, record)
      void ctx.board.rebuild().catch(() => {})
    }
  }

  // ---- the destination side ----

  type PrepareArgs = {
    identities?: unknown
    slug?: unknown
    sessionId?: unknown
    moveId?: unknown
    home?: unknown
    sync?: unknown
  }

  async function onPrepare(peer: PeerRecord, args: PrepareArgs): Promise<unknown> {
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const homeFlag = args.home === true
    const mutualSync = args.sync === true && store.get(peer.id)?.syncThreads === true
    if (homeFlag && !mutualSync) {
      throw new Error(`A thread in Home cannot move unless Sync threads is turned on for both machines`)
    }
    const project = homeFlag ? matchSyncWorkspace(identities, true) : projectFor(identities)
    if (!project) {
      throw new Error(homeFlag ? `${name} has no Home workspace open in ntwine` : `${name} has no copy of this project. Clone it there and add it to ntwine first`)
    }
    const ctx = await deps.openProject(project.id)
    if (!ctx) throw new Error(`${name} could not open its copy of this project`)
    if (typeof args.slug !== "string" || typeof args.sessionId !== "string") throw new Error("malformed request")
    if (mutualSync) {
      const existing = ctx.storage.getSession(args.slug)
      if (existing) {
        if (existing.session_id !== args.sessionId) {
          throw new Error(`${name} already has a different thread named @${args.slug} in ${project.name}`)
        }
        if (threadRuntimeActivity(ctx, existing).activelyRunning) {
          throw new Error(`${name} is already running @${args.slug}`)
        }
      }
      return { project: project.name, dir: workDirOf(ctx.project), peer: peer.name, synced: true }
    }
    const standing = slugStanding(ctx.storage.db, ctx.project.id, args.slug, args.sessionId, typeof args.moveId === "string" ? args.moveId : undefined)
    if (standing === "taken") {
      const existing = ctx.storage.getSession(args.slug)
      if (existing && existing.session_id === args.sessionId) {
        throw new Error(`${name} already has a live copy of @${args.slug} in ${project.name}. Turn on Sync threads on both machines to hand it over`)
      }
      throw new Error(`${name} already has a different thread named @${args.slug} in ${project.name}`)
    }
    return { project: project.name, dir: workDirOf(ctx.project), peer: peer.name }
  }

  /** A refusal the origin must read as "not decided": its stamp stays pending (see `call`). */
  const notYet = (message: string) => Object.assign(new Error(message), { unconfirmed: true })

  async function onImport(peer: PeerRecord, args: { identities?: unknown; moveId?: unknown }, blob: Buffer): Promise<unknown> {
    if (typeof args.moveId !== "string") throw new Error("malformed request")
    // Server-wide, and before anything is unpacked (see `arriving`).
    if (arriving === args.moveId) throw notYet("This thread is already arriving")
    if (arriving) throw new Error(`${name} is taking in another thread; try again in a moment`)
    arriving = args.moveId
    try {
      return await importOne(peer, args, blob)
    } finally {
      arriving = undefined
    }
  }

  async function importOne(peer: PeerRecord, args: { identities?: unknown; moveId?: unknown }, blob: Buffer): Promise<unknown> {
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const project = projectFor(identities)
    if (!project) throw new Error(`${name} has no copy of this project`)
    const ctx = await deps.openProject(project.id)
    if (!ctx) throw new Error(`${name} could not open its copy of this project`)
    return takeIn(ctx, peer, args.moveId as string, blob)
  }

  /**
   * ITS FIRST TURN HERE (thread-move.ts moveArrivalMessage): the worker checks whether the conversation
   * already says what it came to do, and starts on it if so. A thread filed away (archived) stays put.
   * The note rides the wake, so it is marked told now; a human who writes before the wake goes out takes
   * it back (router deliverFollowUp → takePendingMoveArrivalNote). Never throws: the thread is here.
   */
  function queueArrivalTurn(ctx: AppContext, slug: string, moveId: string, peer: PeerRecord): void {
    try {
      const row = ctx.storage.getSession(slug)
      const note = untoldMoveNote(row?.moved_from)
      if (!row || !note || row.state === "archived" || row.archived === 1) return
      enqueueMoveArrivalWake(ctx.storage, { slug, sessionId: row.session_id, moveId, fromName: peer.name, message: moveArrivalMessage(note, name) })
      markMoveNoteTold(ctx.storage.scope, slug)
      ctx.scheduler?.kick?.()
    } catch (error) {
      log.warn("peer", `@${slug} arrived but its first turn was not queued: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Write a thread `peer` packed into this machine's copy of the project. `asked`: the thread this machine
   * recalled, which the pack must be. Throws only before anything is committed.
   */
  async function takeIn(ctx: AppContext, peer: PeerRecord, moveId: string, blob: Buffer, asked?: { slug: string; sessionId: string }): Promise<{ slug: string; notes: string[] }> {
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }
    let slug: string | undefined
    try {
      let unpacked
      try {
        unpacked = await unpackBundle(blob)
      } catch (error) {
        throw new Error(error instanceof BundleError ? error.message : "the thread's bundle could not be read")
      }
      const manifest = parseManifest(unpacked.manifest)
      if (!manifest || manifest.moveId !== moveId) throw new Error("the thread's bundle is malformed")
      if (asked && (manifest.thread.slug !== asked.slug || manifest.thread.sessionId !== asked.sessionId)) throw new Error(`${peer.name} answered with a different thread`)
      slug = manifest.thread.slug
      if (!manifestMovableBackend(manifest.thread)) throw new Error(UNSUPPORTED_MOVE_BACKEND_REFUSAL)
      const workDir = workDirOf(ctx.project)
      const result = importThread(
        {
          scope: ctx.storage.scope,
          project: { dir: ctx.project.dir, workDir, stateDir: ctx.project.stateDir },
          home: deps.home,
          bucket: cwdSlug(workDir),
          ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
          ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
        },
        manifest,
        unpacked.files,
        { id: peer.id, name: peer.name },
        { name },
        (git) => restoreWip({ mainCheckout: workDir, ...git }),
      )
      if ("refused" in result) throw new Error(result.refused)
      // The rows are committed: from here the thread lives on this machine, and nothing may turn that into
      // a refusal, which would have the other machine clear its stamp and keep running it too.
      try {
        ctx.board.refresh()
        void ctx.board.rebuild().catch(() => {})
        ctx.tailer.nudge?.()
      } catch (error) {
        log.warn("peer", `the board did not refresh after @${slug} arrived: ${error instanceof Error ? error.message : String(error)}`)
      }
      // A recall queues its arrival turn only once its own guard is down (recall): until then every run
      // path refuses the thread, and the scheduler would file the turn as refused for good.
      if (!asked && !result.duplicate) queueArrivalTurn(ctx, result.slug, manifest.moveId, peer)
      audit("threadMoveIn", "ok", {
        project: auditProject, thread: slug,
        detail: { peer: peerRef(peer), moveId: manifest.moveId, duplicate: result.duplicate, compressed: blob.length, files: unpacked.files.length, wipPaths: manifest.git?.paths.length ?? 0, checkout: manifest.git?.rel ?? null, ...(asked ? { recalled: true } : {}) },
      })
      return { slug: result.slug, notes: result.notes }
    } catch (error) {
      audit("threadMoveIn", "refused", { project: auditProject, ...(slug ? { thread: slug } : {}), error: error instanceof Error ? error.message : String(error), detail: { peer: peerRef(peer), compressed: blob.length, ...(asked ? { recalled: true } : {}) } })
      throw error
    }
  }

  // ---- the destination side of a recall: the machine it moved to, handing it back ----

  /** Recalls this machine answered with the thread, by move id, until the asker says it has it or cannot take it. */
  const handing = new Map<string, { git: GitPlan | undefined; createdAt: string }>()

  async function recallTarget(peer: PeerRecord, args: Record<string, unknown>): Promise<{ ctx: AppContext; slug: string; moveId: string; row: SessionRow | undefined }> {
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const project = projectFor(identities)
    if (!project) throw new Error(`${name} has no copy of this project`)
    const ctx = await deps.openProject(project.id)
    if (!ctx) throw new Error(`${name} could not open its copy of this project`)
    if (typeof args.slug !== "string" || typeof args.moveId !== "string") throw new Error("malformed request")
    return { ctx, slug: args.slug, moveId: args.moveId, row: ctx.storage.getSession(args.slug) }
  }

  /**
   * `peer` wants back a thread it moved here. Packed and stamped pending toward it, exactly as a move from
   * here would be, and the pack is the answer. A retry (the answer was lost) re-packs under the same id.
   */
  async function onRecall(peer: PeerRecord, args: Record<string, unknown>): Promise<{ result: unknown; blob: Buffer }> {
    const { ctx, slug, row } = await recallTarget(peer, args)
    if (typeof args.sessionId !== "string") throw new Error("malformed request")
    if (!row || row.session_id !== args.sessionId) throw new Error(`${name} has no copy of this thread`)
    // Only threads that machine sent here: a pairing lets a machine hand threads over, not read this one's.
    const from = movedStamp(row.moved_from)
    if (from?.peerId !== peer.id) throw new Error(`${name}'s copy of this thread did not come from ${peer.name}`)
    const away = movedStamp(row.moved_to)
    const resumeId = away?.pending && away.peerId === peer.id ? away.moveId : undefined
    const moveKey = `${ctx.project.id}:${slug}`
    const inFlight = moving.get(moveKey)
    if (inFlight) throw new Error(`${name}: ${inFlight}`)
    moving.set(moveKey, `This thread is moving to ${peer.name}`)
    const workRoot = mkdtempSync(join(tmpdir(), "ntwine-move-"))
    try {
      const refusal = localRefusal(ctx, resumeId ? { ...row, moved_to: null } : row, { ownMove: true })
      if (refusal) throw new Error(`${name} cannot hand it back yet: ${refusal.charAt(0).toLowerCase()}${refusal.slice(1)}`)
      const moveId = resumeId ?? randomUUID()
      const { git, exported } = await pack(ctx, row, peer, moveId, workRoot)
      // From here it runs nowhere until the asker says whether it took it (onRecallDone, onRecallAbort).
      if (!resumeId) setMovedTo(ctx.storage.scope, slug, stampFor(peer, moveId, true))
      handing.set(moveId, { git, createdAt: exported.manifest.createdAt })
      void ctx.board.rebuild().catch(() => {})
      return { result: { moveId }, blob: exported.blob }
    } finally {
      moving.delete(moveKey)
      rmSync(workRoot, { recursive: true, force: true })
    }
  }

  /** The asker has it: this copy becomes the stub, as at the end of a move from here. */
  async function onRecallDone(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const { ctx, slug, moveId, row } = await recallTarget(peer, args)
    const stamp = movedStamp(row?.moved_to)
    if (!stamp || stamp.peerId !== peer.id || stamp.moveId !== moveId) throw new Error(`${name} is not handing this thread to ${peer.name}`)
    if (!stamp.pending) return { notes: [] }
    const held = handing.get(moveId)
    handing.delete(moveId)
    // After a restart here the checkout plan is gone, so files that went with it are left as they are.
    const notes = departed(ctx, slug, peer, moveId, { git: held?.git, createdAt: held?.createdAt ?? stamp.at })
    audit("threadMoveOut", "ok", { project: { id: ctx.project.id, dir: workDirOf(ctx.project) }, thread: slug, detail: { peer: peerRef(peer), moveId, recalled: true, wipPaths: held?.git?.snapshot.paths.length ?? 0 } })
    return { notes }
  }

  /** The asker could not take it: it is this machine's to run again. */
  async function onRecallAbort(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const { ctx, slug, moveId, row } = await recallTarget(peer, args)
    handing.delete(moveId)
    const stamp = movedStamp(row?.moved_to)
    if (!stamp) return {}
    if (stamp.peerId !== peer.id || stamp.moveId !== moveId) throw new Error(`${name} is not handing this thread to ${peer.name}`)
    if (!stamp.pending) throw new Error(`${name} already let go of this thread`)
    setMovedTo(ctx.storage.scope, slug, null)
    audit("threadMoveOut", "refused", { project: { id: ctx.project.id, dir: workDirOf(ctx.project) }, thread: slug, error: `${peer.name} could not take it back`, detail: { peer: peerRef(peer), moveId, recalled: true } })
    void ctx.board.rebuild().catch(() => {})
    return {}
  }

  // ---- the destination side of a scoped handoff (Remote Spinoff) ----

  async function onPrepareHandoff(_peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const project = projectForOrHome(identities)
    if (!project) throw new Error(`${name} has no matching project or Home workspace open in ntwine`)
    const ctx = await deps.openProject(project.id)
    if (!ctx) throw new Error(`${name} could not open ${project.name}`)
    return { project: project.name, dir: workDirOf(ctx.project), ...(project.home ? { home: true } : {}) }
  }

  async function onSpinoff(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const handoffId = typeof args.handoffId === "string" ? args.handoffId.trim() : ""
    const instructions = typeof args.instructions === "string" ? args.instructions.trim() : ""
    const parent = args.parent && typeof args.parent === "object" ? args.parent as Record<string, unknown> : undefined
    const parentSlug = typeof parent?.slug === "string" ? parent.slug.trim() : ""
    const parentTitle = typeof parent?.title === "string" && parent.title.trim() ? parent.title.trim() : parentSlug
    const parentHandle = typeof parent?.handle === "string" && parent.handle.trim() ? parent.handle.trim() : undefined
    const parentProjectName = typeof parent?.projectName === "string" && parent.projectName.trim() ? parent.projectName.trim() : "project"
    if (!handoffId || !instructions || !parentSlug) throw new Error("malformed spinoff request")
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const project = projectForOrHome(identities)
    if (!project) throw new Error(`${name} has no matching project or Home workspace open in ntwine`)
    const ctx = await deps.openProject(project.id)
    if (!ctx) throw new Error(`${name} could not open ${project.name}`)
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }

    // Idempotent by handoffId: a retry of a lost response returns the thread already created.
    for (const existing of ctx.storage.allSessions()) {
      const origin = parseHandoffOrigin(existing.handoff_origin)
      if (origin?.handoffId === handoffId && origin.peerId === peer.id) {
        const existingHandle = threadHandle(existing.title ?? existing.slug) ?? existing.slug
        return { slug: existing.slug, handle: existingHandle, project: ctx.project.name }
      }
    }

    const digest = args.digest && typeof args.digest === "object" ? args.digest as { request?: unknown; handoff?: unknown } : undefined
    const waiting = args.waiting !== false
    const brief = remoteSpinoffContext({
      fromMachine: peer.name,
      parentSlug,
      parentTitle,
      ...(parentHandle ? { parentHandle } : {}),
      parentProjectName,
      waiting,
      ...(typeof digest?.request === "string" && digest.request ? { request: digest.request } : {}),
      ...(typeof digest?.handoff === "string" && digest.handoff ? { handoff: digest.handoff } : {}),
    })
    const prompt = spinoffChildPrompt({
      parentSlug,
      parentTitle,
      ...(parentHandle ? { parentHandle } : {}),
      instructions,
      brief,
    })
    const backendParsed = Backend.safeParse(typeof args.backend === "string" ? args.backend : undefined)
    const effortParsed = Settings.shape.effort.safeParse(typeof args.effort === "string" ? args.effort : undefined)
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined
    const nameSource = spinoffNameSource({ instructions, brief })
    let result: { slug: string; sessionId: string }
    try {
      result = await ctx.dispatcher.dispatch(
        {
          prompt,
          ...(model ? { model } : {}),
          ...(effortParsed.success && effortParsed.data !== undefined ? { effort: effortParsed.data } : {}),
        },
        { ...(backendParsed.success ? { backend: backendParsed.data } : {}), nameSource },
      )
    } catch {
      // Fallback to destination defaults if the origin's backend/model isn't configured here.
      result = await ctx.dispatcher.dispatch({ prompt }, { nameSource })
    }
    const origin: RemoteHandoffOrigin = {
      handoffId,
      peerId: peer.id,
      peerName: peer.name,
      parentSlug,
      ...(parentHandle ? { parentHandle } : {}),
      parentTitle,
      parentProjectName,
      identities,
      at: new Date().toISOString(),
    }
    ctx.storage.setHandoffOrigin(result.slug, JSON.stringify(origin))
    ctx.board.refresh()
    void ctx.board.rebuild().catch(() => {})
    const row = ctx.storage.getSession(result.slug)
    const handle = (row?.title ? threadHandle(row.title) : undefined) ?? result.slug
    audit("threadHandoffIn", "ok", {
      project: auditProject,
      thread: result.slug,
      detail: { peer: peerRef(peer), handoffId, parentSlug, waiting },
    })
    return { slug: result.slug, handle, project: ctx.project.name }
  }

  async function findHandoffChild(peer: PeerRecord, handoffId: string, slug: string, identities: readonly string[]): Promise<{ ctx: AppContext; row: SessionRow } | undefined> {
    const candidates: string[] = []
    const primary = projectForOrHome(identities)
    if (primary) candidates.push(primary.id)
    for (const entry of deps.workspaces()) {
      if (!entry.stale && !candidates.includes(entry.id)) candidates.push(entry.id)
    }
    for (const id of candidates) {
      const ctx = await deps.openProject(id)
      if (!ctx) continue
      const row = ctx.storage.getSession(slug)
      const origin = parseHandoffOrigin(row?.handoff_origin)
      if (row && origin?.handoffId === handoffId && origin.peerId === peer.id) return { ctx, row }
    }
    return undefined
  }

  function summarizeHandoffChild(ctx: AppContext, row: SessionRow): RemoteHandoffUpdate {
    const tele = ctx.tailer.get(row.slug)
    const done = registeredDoneFence(ctx.storage.getThreadDone(row.slug), tele?.lastUserAt, tele?.lastToolCallAt, tele)
    const handle = (row.title ? threadHandle(row.title) : undefined) ?? row.slug
    const archived = row.state === "archived" || row.archived === 1
    if (done) {
      return { state: "done", handle, summary: done.body.trim() }
    }
    if (archived) {
      const fallback = tele?.lastAssistant?.trim() || undefined
      return { state: "archived", handle, ...(fallback ? { summary: fallback } : {}) }
    }
    const openQuestions = heldQuestionRows(ctx.storage.listThreadQuestions(row.slug, { openOnly: true }), tele).length
    if (tele?.turn === "idle" && (openQuestions > 0 || hasHumanSteps(tele) || tele.pendingAsk || tele.pendingQuestion)) {
      return { state: "needs_input", handle }
    }
    return { state: "running", handle }
  }

  async function onHandoffStatus(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const handoffId = typeof args.handoffId === "string" ? args.handoffId : ""
    const slug = typeof args.slug === "string" ? args.slug : ""
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    if (!handoffId || !slug) throw new Error("malformed handoff-status request")
    const found = await findHandoffChild(peer, handoffId, slug, identities)
    if (!found) return { state: "archived" as const }
    return summarizeHandoffChild(found.ctx, found.row)
  }

  async function onHandoffUpdate(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const handoffId = typeof args.handoffId === "string" ? args.handoffId : ""
    const parentSlug = typeof args.parentSlug === "string" ? args.parentSlug : ""
    const state = typeof args.state === "string" && ["running", "needs_input", "done", "archived", "error"].includes(args.state)
      ? (args.state as RemoteHandoffState)
      : undefined
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    if (!handoffId || !parentSlug || !state) throw new Error("malformed handoff-update request")
    const candidates: string[] = []
    const primary = projectForOrHome(identities)
    if (primary) candidates.push(primary.id)
    for (const entry of deps.workspaces()) {
      if (!entry.stale && !candidates.includes(entry.id)) candidates.push(entry.id)
    }
    for (const id of candidates) {
      const ctx = await deps.openProject(id)
      if (!ctx) continue
      const spinoff = ctx.storage.getSpinoff(handoffId)
      if (spinoff && spinoff.peer_id === peer.id && spinoff.parent_slug === parentSlug) {
        applyRemoteHandoffUpdate(ctx, spinoff, {
          state,
          ...(typeof args.handle === "string" && args.handle ? { handle: args.handle } : {}),
          ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
        })
        return { ok: true }
      }
    }
    return { ok: false }
  }

  // ---- opt-in full thread sync ----

  function syncStatusOf(record: PeerRecord): PeerSyncStatus {
    if (!record.syncThreads) return { enabled: false, state: "off" }
    const runtime = syncRuntime.get(record.id)
    if (runtime) return { ...runtime, enabled: true }
    return { enabled: true, state: "synced" }
  }

  function setSyncStatus(peerId: string, next: PeerSyncStatus): PeerSyncStatus {
    syncRuntime.set(peerId, next)
    notifyPeersChanged()
    return next
  }

  type LocalSyncWorkspace = {
    id: string
    path: string
    name: string
    key: string
    identities: string[]
    home: boolean
  }

  function listSyncWorkspaces(): LocalSyncWorkspace[] {
    const out: LocalSyncWorkspace[] = []
    for (const entry of deps.workspaces()) {
      if (entry.stale || !existsSync(entry.path)) continue
      if (isHomeWorkspace(entry.id)) {
        out.push({ id: entry.id, path: entry.path, name: entry.name ?? "Home", key: "home", identities: ["home"], home: true })
        continue
      }
      const cached = identityCache.get(entry.path)
      const ids = cached && Date.now() - cached.at < 60_000 ? cached.ids : remoteIdentities(entry.path)
      identityCache.set(entry.path, { at: Date.now(), ids })
      if (ids.length === 0) continue
      out.push({ id: entry.id, path: entry.path, name: entry.name ?? basename(entry.path), key: ids[0]!, identities: ids, home: false })
    }
    return out
  }

  function matchSyncWorkspace(identities: readonly string[], homeFlag: boolean): LocalSyncWorkspace | undefined {
    const workspaces = listSyncWorkspaces()
    if (homeFlag) return workspaces.find((w) => w.home)
    const wanted = new Set(identities)
    return workspaces.find((w) => !w.home && w.identities.some((id) => wanted.has(id)))
  }

  function syncProjectInfoFor(ctx: AppContext, ws: LocalSyncWorkspace): SyncProjectInfo {
    return {
      id: ctx.project.id,
      key: ws.key,
      name: ctx.project.name,
      dir: ctx.project.dir,
      workDir: workDirOf(ctx.project),
      stateDir: ctx.project.stateDir,
      home: ws.home,
    }
  }

  function syncWorkspaceForCtx(ctx: AppContext): LocalSyncWorkspace | undefined {
    if (isHomeWorkspace(ctx.project.id)) {
      return { id: ctx.project.id, path: workDirOf(ctx.project), name: ctx.project.name, key: "home", identities: ["home"], home: true }
    }
    const workDir = workDirOf(ctx.project)
    const ids = remoteIdentities(workDir)
    if (ids.length === 0) return undefined
    return { id: ctx.project.id, path: workDir, name: ctx.project.name, key: ids[0]!, identities: ids, home: false }
  }

  function isAppServerCodex(row: Pick<SessionRow, "backend" | "codex_runtime">): boolean {
    return row.backend === "codex" && row.codex_runtime === "app-server"
  }

  function threadRuntimeActivity(ctx: AppContext, row: SessionRow): ThreadActivityState {
    if (isHeldRow(row)) return { active: false, activelyRunning: false, waitingOnHuman: false }
    if (moving.has(`${ctx.project.id}:${row.slug}`)) return { active: true, activelyRunning: false, waitingOnHuman: false }
    if (row.archived === 1 || row.state === "archived" || row.exited === 1) {
      return { active: false, activelyRunning: false, waitingOnHuman: false }
    }
    if (!isHeadlessRow(row)) return { active: false, activelyRunning: false, waitingOnHuman: false }

    const telemetry = ctx.tailer.get(row.slug)
    const acpOpening = row.backend === "acp" && ctx.acpBridge?.isOpening?.(row.session_id) === true
    const acpLive = row.backend === "acp" ? ctx.acpBridge?.turnLiveness(row.slug, row.session_id) : undefined
    const codexLive = isAppServerCodex(row) ? ctx.codexAppServer?.turnLiveness(row.slug, row.session_id) : undefined
    const codexBgExecs = isAppServerCodex(row) ? (ctx.codexAppServer?.backgroundExecs(row.slug, row.session_id).length ?? 0) : 0

    // Dead / stalled daemon checks (matching board.ts headlessStalled): once a daemon is gone,
    // a stale in-flight transcript turn, sub-agent, shell, or pending approval is NOT live work.
    if (row.backend === "acp" && ctx.acpBridge) {
      const acpAlive = acpOpening
        || acpLive?.sessionLive === true
        || acpLive?.turnActive === true
        || (acpLive?.queued ?? 0) > 0
        || ctx.acpBridge.isAgentAlive(row.slug, row.session_id)
      if (!acpAlive) return { active: false, activelyRunning: false, waitingOnHuman: false }
    }
    if (isBrokerClaudeRow(row) && ctx.claudeBroker && !ctx.claudeBroker.isDaemonAlive(row.session_id)) {
      return { active: false, activelyRunning: false, waitingOnHuman: false }
    }
    if (isAppServerCodex(row) && ctx.codexAppServer) {
      const nativeFailure = Boolean(codexLive?.providerError && !codexLive.providerError.retrying && !codexLive.bridgeTurn)
      const codexStalled = !nativeFailure && appServerTurnStalled(codexLive, telemetry?.lastActivityAt, Date.now())
      if (!codexLive?.bridgeTurn && codexBgExecs === 0 && (nativeFailure || codexStalled || !codexLive)) {
        return { active: false, activelyRunning: false, waitingOnHuman: false }
      }
    }

    let pendingInteractions = 0
    try {
      pendingInteractions = ctx.storage.interactions.listPending({
        projectId: ctx.project.id,
        threadSlug: row.slug,
        sessionId: row.session_id,
      }).length
    } catch {
      return { active: true, activelyRunning: false, waitingOnHuman: false }
    }

    const block = restingBlock({ row, telemetry, pendingInteractions })
    const waitingOnHuman =
      pendingInteractions > 0
      || telemetry?.permPrompt === true
      || telemetry?.pendingAsk !== undefined
      || telemetry?.pendingQuestion === true
      || block === "awaiting-a-human"
      || block === "pending-approval"

    // Read direct running sub-agents and shells directly off telemetry: restingBlock short-circuits
    // on `turn !== "idle"` (so it would miss a running child while the parent waits on a permission
    // prompt) and counts stale/rested children (which should protect background sync, not block
    // immediate takeover as if an agent were actively executing).
    const hasRunningSubAgent = Boolean(telemetry?.subAgents?.some((a) => isDirectSubAgent(a) && a.state === "running"))
    const hasRunningBgShell = Boolean(telemetry?.bgShells?.some((sh) => sh.state === "running"))
    const hasActiveBackgroundWork = hasRunningSubAgent || hasRunningBgShell || codexBgExecs > 0
    const hasSyncProtectedWork =
      hasActiveBackgroundWork
      || block === "sub-agents"
      || block === "background-shells"

    let turnLive = false
    if (row.backend === "acp") {
      if (acpOpening) {
        turnLive = true
      } else if (acpLive) {
        turnLive = acpLive.turnActive || acpLive.queued > 0
      } else {
        turnLive = block === "turn-in-flight" || block === "undelivered-input"
      }
    } else if (isAppServerCodex(row)) {
      turnLive = codexLive?.bridgeTurn === true || block === "turn-in-flight" || block === "undelivered-input"
    } else {
      turnLive = block === "turn-in-flight" || block === "undelivered-input"
    }

    const answeredAt = Date.parse(telemetry?.lastAssistantAt ?? "")
    const hasPendingWakes = pendingWakes(ctx.storage.db, ctx.project.id, row.slug, Number.isFinite(answeredAt) ? answeredAt : undefined) > 0

    const active =
      hasSyncProtectedWork
      || turnLive
      || pendingInteractions > 0
      || telemetry?.permPrompt === true
      || telemetry?.pendingAsk !== undefined
      || hasPendingWakes

    const activelyRunning = hasActiveBackgroundWork || (turnLive && !waitingOnHuman)

    return { active, activelyRunning, waitingOnHuman }
  }

  /** True while a thread has live work, a pending human approval, or a queued wake.
   *  Resting and stalled threads return false so they sync immediately. */
  function isThreadActive(ctx: AppContext, row: SessionRow): boolean {
    return threadRuntimeActivity(ctx, row).active
  }

  async function retireIdleDaemon(ctx: AppContext, row: SessionRow): Promise<void> {
    if (isThreadActive(ctx, row)) return
    if (row.backend === "acp") {
      if (ctx.acpBridge?.isAgentAlive(row.slug, row.session_id)) {
        await releaseAcpAndWait(ctx.acpBridge, row.slug, row.session_id, 5_000)
      }
    } else if (ctx.claudeBroker?.retireDaemon({ threadSlug: row.slug, sessionId: row.session_id })) {
      for (let waited = 0; waited < 3_000 && ctx.claudeBroker.isDaemonAlive(row.session_id); waited += 100) {
        await new Promise((done) => setTimeout(done, 100))
      }
    }
  }

  /** Interrupt any active turn and stop/retire the local daemon before handing ownership to a peer.
   *  Used on sync-claim when the thread is idle/waiting/stalled (cleans up warm daemons or dangling
   *  permission prompts) and when the human explicitly confirmed an interrupt-and-takeover. */
  async function stopAndRetireForTakeover(ctx: AppContext, row: SessionRow, opts?: { waitingOnHuman?: boolean }): Promise<boolean> {
    let stopped = false
    if (row.backend === "acp") {
      const acp = ctx.acpBridge
      if (acp) {
        const live = acp.turnLiveness(row.slug, row.session_id)
        const hadTurn = live?.turnActive === true
        const wasAlive = hadTurn || acp.isOpening?.(row.session_id) === true || acp.isAgentAlive(row.slug, row.session_id)
        // Skip interruptTurn when parked on a human permission prompt: interruptTurn waits up to 15s
        // without retiring pending permission RPCs, whereas releaseSession immediately cancels the
        // permission, notifies session/cancel, closes the connection, and stops the daemon.
        if (hadTurn && !opts?.waitingOnHuman && typeof acp.interruptTurn === "function") {
          await acp.interruptTurn(row.slug, row.session_id)
          stopped = true
        }
        if (wasAlive) {
          stopped = true
          await releaseAcpAndWait(acp, row.slug, row.session_id, 5_000)
        }
      }
    } else if (isAppServerCodex(row)) {
      const codex = ctx.codexAppServer
      if (codex?.turnLiveness(row.slug, row.session_id)?.bridgeTurn) {
        await codex.interruptTurn(row.slug, row.session_id)
        stopped = true
      }
    } else if (ctx.claudeBroker) {
      const broker = ctx.claudeBroker
      if (broker.isDaemonAlive(row.session_id)) {
        if (typeof broker.releaseSession === "function") {
          broker.releaseSession(row.slug, row.session_id, "session-deleted")
        } else {
          broker.retireDaemon({ threadSlug: row.slug, sessionId: row.session_id })
        }
        stopped = true
        for (let waited = 0; waited < 3_000 && broker.isDaemonAlive(row.session_id); waited += 100) {
          await new Promise((done) => setTimeout(done, 100))
        }
      }
    }
    if (stopped) {
      ctx.board.refresh()
    }
    return stopped
  }

  function requireSyncEnabledForPeer(peer: PeerRecord): void {
    const current = store.get(peer.id)
    if (!current?.syncThreads) {
      throw new PeerRefusal(`${name} has not turned on thread sync with ${peer.name}`, SYNC_NOT_ENABLED_CODE)
    }
  }

  type ApplyIncomingSyncOptions = {
    forHandover?: boolean
  }

  type PushSingleThreadOptions = {
    forceResting?: boolean
    forHandover?: boolean
  }

  type PushSingleThreadResult = {
    bytes: number
    applied: boolean
    skipped?: boolean
    skipReason?: string
    skipCode?: ApplyThreadSyncSkipCode
  }

  async function applyIncomingSyncBlob(
    ctx: AppContext,
    ws: LocalSyncWorkspace,
    peer: PeerRecord,
    blob: Buffer,
    opts: ApplyIncomingSyncOptions = {},
  ): Promise<{ ok: true; slug: string; changedFiles: number; appendedFiles: number; tailCacheSeeded: boolean; mergedAhead?: boolean } | { needFullFiles: true; reason: string } | { skipped: true; reason: string; skipCode?: ApplyThreadSyncSkipCode }> {
    let unpacked
    try {
      unpacked = await unpackBundle(blob)
    } catch (error) {
      throw new Error(error instanceof BundleError ? error.message : "Synced thread bundle could not be read")
    }
    const manifest = parseSyncManifest(unpacked.manifest)
    if (!manifest) throw new Error("Synced thread bundle is malformed")
    const projInfo = syncProjectInfoFor(ctx, ws)
    const result = await applyThreadSync({
      scope: ctx.storage.scope,
      project: projInfo,
      bucket: cwdSlug(projInfo.workDir),
      home: deps.home,
      selfId,
      selfName: name,
      peer: { id: peer.id, name: peer.name },
      syncStore,
      isLocalActive: (row) => (opts.forHandover ? threadRuntimeActivity(ctx, row).activelyRunning : isThreadActive(ctx, row)),
      beforeReplaceFiles: (row) => (opts.forHandover ? stopAndRetireForTakeover(ctx, row).then(() => {}) : retireIdleDaemon(ctx, row)),
      manifest,
      files: unpacked.files,
      ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
      ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
    })
    if ("refused" in result) throw new Error(result.refused)
    if ("ok" in result) {
      syncStore.recordThreadSyncPeer({
        projectKey: ws.key,
        slug: result.slug,
        sessionId: manifest.thread.sessionId,
        peerId: peer.id,
        peerName: peer.name,
      })
      try {
        ctx.board.refresh()
        void ctx.board.rebuild().catch(() => {})
        ctx.tailer.nudge?.()
        ctx.transcriptChange.emit([result.slug])
      } catch (error) {
        log.warn("peer", `board refresh failed after syncing @${result.slug}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return result
  }

  async function pullSingleThread(
    record: PeerRecord,
    ctx: AppContext,
    ws: LocalSyncWorkspace,
    slug: string,
    metadataOnly: boolean,
    allowEcho = true,
  ): Promise<{ bytes: number; applied: boolean }> {
    const fetchAndApply = async (haveFiles: Record<string, SyncHaveFile>, metaOnly: boolean) => {
      const pulled = await exchange(
        record,
        "sync-pull",
        { identities: ws.identities, home: ws.home, slug, haveFiles, metadataOnly: metaOnly },
        { timeoutMs: 5 * 60_000 },
      )
      const applied = await applyIncomingSyncBlob(ctx, ws, record, pulled.blob)
      return { bytes: pulled.blob.length, applied }
    }
    const initialHave = metadataOnly ? {} : haveFilesForThread(syncStore, ws.key, slug)
    const first = await fetchAndApply(initialHave, metadataOnly)
    let bytes = first.bytes
    let applied = first.applied
    if ("needFullFiles" in applied) {
      const retry = await fetchAndApply({}, false)
      bytes += retry.bytes
      applied = retry.applied
    }
    if (allowEcho && "ok" in applied && applied.mergedAhead) {
      // Local monotonic read progress or locally owned remote spinoff state was ahead of the peer's
      // row; echo metadata back once so both sides converge to the same rowHash without looping.
      const pushed = await pushSingleThread(record, ctx, ws, slug, true, false).catch(() => ({ bytes: 0, applied: false }))
      bytes += pushed.bytes
    }
    return { bytes, applied: "ok" in applied }
  }

  async function pushSingleThread(
    record: PeerRecord,
    ctx: AppContext,
    ws: LocalSyncWorkspace,
    slug: string,
    metadataOnly: boolean,
    allowEcho = true,
    opts: PushSingleThreadOptions = {},
  ): Promise<PushSingleThreadResult> {
    const projInfo = syncProjectInfoFor(ctx, ws)
    const row = ctx.storage.getSession(slug)
    if (!row) return { bytes: 0, applied: false }
    const bucket = transcriptBucket(ctx, row.session_id)

    const sendWithHave = async (haveFiles: Record<string, SyncHaveFile>, metaOnly: boolean) => {
      const packed = packThreadSync({
        db: ctx.storage.db,
        project: projInfo,
        bucket,
        slug,
        home: deps.home,
        selfId,
        selfName: name,
        syncStore,
        isThreadActive: (r) => (opts.forceResting ? false : isThreadActive(ctx, r)),
        haveFiles,
        metadataOnly: metaOnly,
        ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
        ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
      })
      const resp = await call(
        record,
        "sync-push",
        { identities: ws.identities, home: ws.home, slug, ...(opts.forHandover ? { forHandover: true } : {}) },
        { blob: packed.blob, timeoutMs: 5 * 60_000, acts: true },
      ) as { ok?: boolean; needFullFiles?: boolean; skipped?: boolean; reason?: string; skipCode?: ApplyThreadSyncSkipCode; mergedAhead?: boolean } | null
      return { bytes: packed.blob.length, resp }
    }

    let haveFiles: Record<string, SyncHaveFile> = {}
    if (!metadataOnly) {
      const remoteHave = await call(
        record,
        "sync-have",
        { identities: ws.identities, home: ws.home, slug },
        { timeoutMs: 15_000 },
      ) as { haveFiles?: Record<string, SyncHaveFile> } | null
      if (remoteHave?.haveFiles && typeof remoteHave.haveFiles === "object") {
        haveFiles = remoteHave.haveFiles
      }
    }

    const first = await sendWithHave(haveFiles, metadataOnly)
    let bytes = first.bytes
    let finalResp = first.resp
    if (first.resp?.needFullFiles) {
      const retry = await sendWithHave({}, false)
      bytes += retry.bytes
      finalResp = retry.resp
    }
    if (allowEcho && finalResp?.ok === true && finalResp.mergedAhead === true) {
      // Peer preserved monotonic read progress or locally owned remote spinoff state ahead of our
      // push; pull its merged metadata back once so both sides converge to the same rowHash.
      const pulled = await pullSingleThread(record, ctx, ws, slug, true, false).catch(() => ({ bytes: 0, applied: false }))
      bytes += pulled.bytes
    }
    return {
      bytes,
      applied: finalResp?.ok === true,
      ...(finalResp?.skipped === true
        ? {
            skipped: true,
            ...(typeof finalResp.reason === "string" ? { skipReason: finalResp.reason } : {}),
            ...(finalResp.skipCode ? { skipCode: finalResp.skipCode } : {}),
          }
        : {}),
    }
  }

  async function runSyncCycle(peerId: string): Promise<PeerSyncStatus> {
    const record = store.get(peerId)
    if (!record || !record.syncThreads) {
      syncRuntime.delete(peerId)
      return { enabled: false, state: "off" }
    }
    if (!record.url) {
      return setSyncStatus(peerId, {
        enabled: true,
        state: "error",
        lastError: `No address is saved for ${record.name}`,
      })
    }

    const prev = syncRuntime.get(peerId)
    setSyncStatus(peerId, {
      ...prev,
      enabled: true,
      state: "syncing",
      lastError: undefined,
    })

    let totalTransferredBytes = 0
    let syncedThreads = 0
    let pulledCount = 0
    let pushedCount = 0
    let tombstonesApplied = 0
    let threadErrors = 0
    let firstThreadError: string | undefined

    try {
      const localWorkspaces = listSyncWorkspaces()
      const descriptors = localWorkspaces.map((ws) => ({
        identities: ws.identities,
        home: ws.home,
        known: syncStore.listProjectPeerThreads(ws.key, record.id),
      }))
      const remoteResp = await call(
        record,
        "sync-catalog",
        { projects: descriptors },
        { timeoutMs: 60_000 },
      ) as { projects?: SyncProjectCatalog[] } | null

      const remoteProjects = Array.isArray(remoteResp?.projects) ? remoteResp.projects : []
      for (const remoteCatalog of remoteProjects) {
        if (closed) break
        const ws = matchSyncWorkspace(remoteCatalog.identities, remoteCatalog.home)
        if (!ws) continue
        const ctx = await deps.openProject(ws.id)
        if (!ctx) continue
        const projInfo = syncProjectInfoFor(ctx, ws)
        const localCatalog = buildProjectCatalog({
          db: ctx.storage.db,
          project: projInfo,
          bucketOf: (sid) => transcriptBucket(ctx, sid),
          home: deps.home,
          selfId,
          selfName: name,
          syncStore,
          isThreadActive: (row) => isThreadActive(ctx, row),
          identities: ws.identities,
          ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
          ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
        })

        const diff = planSyncDiff({ local: localCatalog, remote: remoteCatalog, selfId, peerId: record.id })
        const uniqueSlugs = new Set([
          ...localCatalog.threads.map((t) => t.slug),
          ...remoteCatalog.threads.map((t) => t.slug),
        ])
        syncedThreads += uniqueSlugs.size

        // Reconcile remote-active status from the peer's live catalog even when files/rows did not
        // change — e.g. when a peer's daemon dies mid-turn without writing new transcript bytes, so
        // `board.ts` drops the remote-active shield and surfaces the real stall instead of spinning.
        const remoteBySlug = new Map(remoteCatalog.threads.map((t) => [t.slug, t]))
        const sharedThreads = new Map<string, string>()
        for (const lt of localCatalog.threads) {
          const rt = remoteBySlug.get(lt.slug)
          if (rt && rt.sessionId === lt.sessionId && !lt.movedAway && !rt.movedAway) {
            sharedThreads.set(lt.slug, lt.sessionId)
          }
        }
        let remoteActiveChanged = false
        for (const rt of remoteCatalog.threads) {
          if (rt.ownerId !== record.id && !rt.active) continue
          const rec = syncStore.getThreadSync(ws.key, rt.slug)
          if (rec && rec.sessionId === rt.sessionId && (rec.ownerPeerId === record.id || rt.active)) {
            if (syncStore.setRemoteActive(ws.key, rt.slug, rt.active === true)) {
              remoteActiveChanged = true
            }
          }
        }
        for (const activeRec of syncStore.listRemoteActiveForProject(ws.key, record.id)) {
          if (!remoteBySlug.has(activeRec.slug)) {
            if (syncStore.setRemoteActive(ws.key, activeRec.slug, false)) {
              remoteActiveChanged = true
            }
          }
        }
        if (remoteActiveChanged) {
          ctx.board.refresh()
        }

        if (diff.applyLocalTombstones.length > 0) {
          const deleted = applySyncTombstones({
            scope: ctx.storage.scope,
            projectKey: ws.key,
            syncStore,
            tombstones: diff.applyLocalTombstones,
            isLocalActive: (row) => isThreadActive(ctx, row),
            forgetSession: (slug) => ctx.storage.forgetSession(slug),
          })
          tombstonesApplied += deleted.length
          if (deleted.length > 0) {
            for (const slug of deleted) sharedThreads.delete(slug)
            ctx.board.refresh()
            void ctx.board.rebuild().catch(() => {})
          }
        }

        if (diff.pushTombstones.length > 0) {
          await call(
            record,
            "sync-tombstones",
            { identities: ws.identities, home: ws.home, tombstones: diff.pushTombstones },
            { timeoutMs: 30_000, acts: true },
          ).catch(() => {})
          tombstonesApplied += diff.pushTombstones.length
        }

        for (const item of diff.pull) {
          if (closed) break
          try {
            const res = await pullSingleThread(record, ctx, ws, item.slug, item.metadataOnly)
            totalTransferredBytes += res.bytes
            if (res.applied) {
              pulledCount++
              const row = ctx.storage.getSession(item.slug)
              if (row && !movedStamp(row.moved_to)) sharedThreads.set(item.slug, row.session_id)
            }
          } catch (error) {
            threadErrors++
            firstThreadError ??= `@${item.slug}: ${error instanceof Error ? error.message : String(error)}`
            log.warn("peer", `sync pull @${item.slug} from ${record.name} failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }

        for (const item of diff.push) {
          if (closed) break
          try {
            const res = await pushSingleThread(record, ctx, ws, item.slug, item.metadataOnly)
            totalTransferredBytes += res.bytes
            if (res.applied) {
              pushedCount++
              const row = ctx.storage.getSession(item.slug)
              if (row && !movedStamp(row.moved_to)) sharedThreads.set(item.slug, row.session_id)
            }
          } catch (error) {
            threadErrors++
            firstThreadError ??= `@${item.slug}: ${error instanceof Error ? error.message : String(error)}`
            log.warn("peer", `sync push @${item.slug} to ${record.name} failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }

        const peersChanged = syncStore.reconcileProjectPeerThreads(
          ws.key,
          record.id,
          record.name,
          [...sharedThreads.entries()].map(([slug, sessionId]) => ({ slug, sessionId })),
        )
        if (peersChanged) {
          ctx.board.refresh()
        }
      }

      if (pulledCount > 0 || pushedCount > 0 || tombstonesApplied > 0 || threadErrors > 0) {
        audit("threadSync", threadErrors > 0 && pulledCount + pushedCount === 0 ? "refused" : "ok", {
          ...(firstThreadError ? { error: firstThreadError } : {}),
          detail: {
            peer: peerRef(record),
            pulled: pulledCount,
            pushed: pushedCount,
            tombstones: tombstonesApplied,
            transferredBytes: totalTransferredBytes,
            syncedThreads,
            errors: threadErrors,
          },
        })
      }

      const finalStatus: PeerSyncStatus = {
        enabled: true,
        peerEnabled: true,
        state: threadErrors > 0 && pulledCount + pushedCount === 0 ? "error" : "synced",
        lastSyncAt: new Date().toISOString(),
        syncedThreads,
        transferredBytes: totalTransferredBytes,
        ...(firstThreadError ? { lastError: firstThreadError } : {}),
      }
      return setSyncStatus(peerId, finalStatus)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code === SYNC_NOT_ENABLED_CODE) {
        if (syncStore.clearPeerThreads(peerId) > 0) notifyPeersChanged()
        return setSyncStatus(peerId, {
          ...prev,
          enabled: true,
          peerEnabled: false,
          state: "waiting-for-peer",
          lastError: undefined,
        })
      }
      const message = error instanceof Error ? error.message : String(error)
      return setSyncStatus(peerId, {
        ...prev,
        enabled: true,
        state: "error",
        lastError: message,
      })
    }
  }

  function syncWithPeer(peerId: string): Promise<PeerSyncStatus> {
    const existing = inFlightSync.get(peerId)
    if (existing) {
      resyncWanted.add(peerId)
      return existing
    }
    const task = runSyncCycle(peerId).finally(() => {
      inFlightSync.delete(peerId)
      if (!closed && resyncWanted.delete(peerId) && store.get(peerId)?.syncThreads) {
        void syncWithPeer(peerId)
      }
    })
    inFlightSync.set(peerId, task)
    return task
  }

  function syncAllEnabledPeers(): void {
    if (closed) return
    for (const peer of store.list()) {
      if (peer.syncThreads && peer.url) void syncWithPeer(peer.id)
    }
  }

  function ensureSyncLoop(): void {
    if (closed || deps.startSync === false) return
    const anyEnabled = store.list().some((peer) => peer.syncThreads)
    if (anyEnabled && !syncInterval) {
      const intervalMs = deps.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS
      if (intervalMs > 0) {
        syncInterval = setInterval(() => syncAllEnabledPeers(), intervalMs)
        syncInterval.unref?.()
      }
    } else if (!anyEnabled && syncInterval) {
      clearInterval(syncInterval)
      syncInterval = undefined
    }
  }

  function notifyChange(_projectId?: string, _slug?: string): void {
    if (closed || deps.startSync === false) return
    if (!store.list().some((peer) => peer.syncThreads && peer.url)) return
    if (syncNudgeTimer) return
    syncNudgeTimer = setTimeout(() => {
      syncNudgeTimer = undefined
      syncAllEnabledPeers()
    }, SYNC_NUDGE_DEBOUNCE_MS)
    syncNudgeTimer.unref?.()
  }

  async function claimForRun(ctx: AppContext, row: SessionRow, opts?: ClaimForRunOptions): Promise<{ note?: string }> {
    const ws = syncWorkspaceForCtx(ctx)
    if (!ws) return {}
    const anySync = store.list().some((peer) => peer.syncThreads)
    const rec = syncStore.getThreadSync(ws.key, row.slug)
    if (!rec || rec.sessionId !== row.session_id) {
      if (anySync) {
        syncStore.upsertThreadSync({
          projectKey: ws.key,
          slug: row.slug,
          sessionId: row.session_id,
          ownerPeerId: selfId,
          ownerPeerName: name,
          ownerEpoch: 1,
          pathNotePending: false,
        })
      }
      return {}
    }

    if (rec.ownerPeerId === selfId) {
      if (!rec.pathNotePending) return {}
      syncStore.markPathNoteDelivered(ws.key, row.slug)
      const note = rec.syncedFromPeerName && rec.syncedFromHome && rec.syncedFromWorkDir
        ? movedNote(rec.syncedFromPeerName, name, [
            { from: rec.syncedFromWorkDir, to: workDirOf(ctx.project) },
            { from: rec.syncedFromHome, to: deps.home },
          ])
        : undefined
      return note ? { note } : {}
    }

    // Another machine ran the last turn on this synced thread: verify whether an agent is actively running
    // there right now. When it is idle, waiting, or stalled, claim immediately; when an agent is actively
    // executing, refuse with PeerRunningError unless the human confirmed forceTakeover.
    let claimedOwnerEpoch: number | undefined
    const ownerPeer = store.get(rec.ownerPeerId)
    if (ownerPeer?.syncThreads && ownerPeer.url) {
      try {
        const localFiles = syncStore.listCachedFiles(ws.key, row.slug)
        const localDigest = localFiles
          .map((f) => `${f.root}\0${f.rel}\0${f.originSize}\0${f.originSha256}`)
          .sort()
          .join("\n")
        const claimed = await call(
          ownerPeer,
          "sync-claim",
          {
            identities: ws.identities,
            home: ws.home,
            slug: row.slug,
            sessionId: row.session_id,
            filesKey: localDigest,
            ...(opts?.forceTakeover ? { force: true } : {}),
          },
          { timeoutMs: opts?.forceTakeover ? 25_000 : 8_000, acts: true },
        ) as { ok?: boolean; needsPull?: boolean; ownerEpoch?: number } | null
        if (typeof claimed?.ownerEpoch === "number") claimedOwnerEpoch = claimed.ownerEpoch
        // Pull any last-second turns (or the full conversation DB after a partial active sync) before launching locally.
        if (claimed?.needsPull || rec.partialActive) {
          await pullSingleThread(ownerPeer, ctx, ws, row.slug, false).catch(() => {})
        }
      } catch (error) {
        // Only a sealed refusal from the peer (e.g. agent actively running there) blocks local continuation;
        // an unreachable/offline peer lets the human continue working locally offline.
        if (error instanceof PeerRefusal && error.code !== SYNC_NOT_ENABLED_CODE) {
          if (error.code === THREAD_RUNNING_ON_PEER_CODE) {
            throw new PeerRunningError(ownerPeer.name, error.message)
          }
          throw new Error(error.message)
        }
      }
    }

    const freshRec = syncStore.getThreadSync(ws.key, row.slug)
    const nextEpoch = Math.max(
      rec.ownerEpoch + 1,
      freshRec?.sessionId === row.session_id ? freshRec.ownerEpoch : 0,
      claimedOwnerEpoch ?? 0,
    )
    const fromName = rec.syncedFromPeerName ?? rec.ownerPeerName
    const fromHome = rec.syncedFromHome
    const fromWorkDir = rec.syncedFromWorkDir
    syncStore.upsertThreadSync({
      projectKey: ws.key,
      slug: row.slug,
      sessionId: row.session_id,
      ownerPeerId: selfId,
      ownerPeerName: name,
      ownerEpoch: nextEpoch,
      syncedFromPeerId: rec.syncedFromPeerId,
      syncedFromPeerName: rec.syncedFromPeerName,
      syncedFromHome: rec.syncedFromHome,
      syncedFromWorkDir: rec.syncedFromWorkDir,
      pathNotePending: false,
      partialActive: false,
      remoteActive: false,
    })
    ctx.board.refresh()

    const note = rec.pathNotePending && fromName && fromHome && fromWorkDir
      ? movedNote(fromName, name, [
          { from: fromWorkDir, to: workDirOf(ctx.project) },
          { from: fromHome, to: deps.home },
        ])
      : undefined
    return note ? { note } : {}
  }

  // ---- inbound sync handlers ----

  async function onSyncCatalog(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    requireSyncEnabledForPeer(peer)
    const requested = Array.isArray(args.projects) ? args.projects : []
    const projects: SyncProjectCatalog[] = []
    const seenIds = new Set<string>()
    for (const raw of requested) {
      if (!raw || typeof raw !== "object") continue
      const item = raw as { identities?: unknown; home?: unknown; known?: unknown }
      const identities = Array.isArray(item.identities) ? item.identities.filter((id): id is string => typeof id === "string") : []
      const homeFlag = item.home === true
      const ws = matchSyncWorkspace(identities, homeFlag)
      if (!ws || seenIds.has(ws.id)) continue
      seenIds.add(ws.id)
      const ctx = await deps.openProject(ws.id)
      if (!ctx) continue
      const projInfo = syncProjectInfoFor(ctx, ws)
      const catalog = buildProjectCatalog({
        db: ctx.storage.db,
        project: projInfo,
        bucketOf: (sid) => transcriptBucket(ctx, sid),
        home: deps.home,
        selfId,
        selfName: name,
        syncStore,
        isThreadActive: (row) => isThreadActive(ctx, row),
        identities: ws.identities,
        ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
        ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
      })
      projects.push(catalog)
      if (Array.isArray(item.known)) {
        const localBySlug = new Map(catalog.threads.filter((t) => !t.movedAway).map((t) => [t.slug, t.sessionId]))
        const matched: { slug: string; sessionId: string }[] = []
        for (const entry of item.known) {
          if (!entry || typeof entry !== "object") continue
          const slug = typeof (entry as { slug?: unknown }).slug === "string" ? (entry as { slug: string }).slug : ""
          const sessionId = typeof (entry as { sessionId?: unknown }).sessionId === "string" ? (entry as { sessionId: string }).sessionId : ""
          if (slug && sessionId && localBySlug.get(slug) === sessionId) {
            matched.push({ slug, sessionId })
          }
        }
        if (syncStore.reconcileProjectPeerThreads(ws.key, peer.id, peer.name, matched)) {
          ctx.board.refresh()
        }
      }
    }
    return { projects }
  }

  async function resolveSyncTarget(peer: PeerRecord, args: Record<string, unknown>): Promise<{ ctx: AppContext; ws: LocalSyncWorkspace; slug: string }> {
    requireSyncEnabledForPeer(peer)
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const homeFlag = args.home === true
    const slug = typeof args.slug === "string" ? args.slug : ""
    if (!slug) throw new Error("malformed sync request")
    const ws = matchSyncWorkspace(identities, homeFlag)
    if (!ws) throw new Error(`${name} has no matching project for this sync request`)
    const ctx = await deps.openProject(ws.id)
    if (!ctx) throw new Error(`${name} could not open ${ws.name}`)
    return { ctx, ws, slug }
  }

  async function onSyncHave(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const { ws, slug } = await resolveSyncTarget(peer, args)
    return { haveFiles: haveFilesForThread(syncStore, ws.key, slug) }
  }

  async function onSyncPull(peer: PeerRecord, args: Record<string, unknown>): Promise<{ result: unknown; blob: Buffer }> {
    const { ctx, ws, slug } = await resolveSyncTarget(peer, args)
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`${name} has no thread @${slug}`)
    const projInfo = syncProjectInfoFor(ctx, ws)
    const rawHave = args.haveFiles && typeof args.haveFiles === "object" ? args.haveFiles as Record<string, SyncHaveFile> : {}
    const packed = packThreadSync({
      db: ctx.storage.db,
      project: projInfo,
      bucket: transcriptBucket(ctx, row.session_id),
      slug,
      home: deps.home,
      selfId,
      selfName: name,
      syncStore,
      isThreadActive: (r) => isThreadActive(ctx, r),
      haveFiles: rawHave,
      metadataOnly: args.metadataOnly === true,
      ...(deps.agyHome ? { agyHome: deps.agyHome } : {}),
      ...(deps.codexHome ? { codexHome: deps.codexHome } : {}),
    })
    if (!movedStamp(row.moved_to)) {
      const changed = syncStore.recordThreadSyncPeer({
        projectKey: ws.key,
        slug,
        sessionId: row.session_id,
        peerId: peer.id,
        peerName: peer.name,
      })
      if (changed) ctx.board.refresh()
    }
    return {
      result: {
        slug,
        skippedFiles: packed.skippedFiles,
        appendedFiles: packed.appendedFiles,
        transferredBytes: packed.transferredBytes,
      },
      blob: packed.blob,
    }
  }

  async function onSyncPush(peer: PeerRecord, args: Record<string, unknown>, blob: Buffer): Promise<unknown> {
    const { ctx, ws } = await resolveSyncTarget(peer, args)
    if (arriving) throw notYet(`${name} is busy importing another thread`)
    const token = `sync:${randomUUID()}`
    arriving = token
    try {
      const result = await applyIncomingSyncBlob(ctx, ws, peer, blob, { forHandover: args.forHandover === true })
      return result
    } finally {
      if (arriving === token) arriving = undefined
    }
  }

  async function onSyncTombstones(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    requireSyncEnabledForPeer(peer)
    const identities = Array.isArray(args.identities) ? args.identities.filter((id): id is string => typeof id === "string") : []
    const homeFlag = args.home === true
    const ws = matchSyncWorkspace(identities, homeFlag)
    if (!ws) return { deleted: 0 }
    const ctx = await deps.openProject(ws.id)
    if (!ctx) return { deleted: 0 }
    const tombstones = Array.isArray(args.tombstones) ? args.tombstones as SyncCatalogTombstone[] : []
    const deleted = applySyncTombstones({
      scope: ctx.storage.scope,
      projectKey: ws.key,
      syncStore,
      tombstones,
      isLocalActive: (row) => isThreadActive(ctx, row),
      forgetSession: (slug) => ctx.storage.forgetSession(slug),
    })
    if (deleted.length > 0) {
      ctx.board.refresh()
      void ctx.board.rebuild().catch(() => {})
    }
    return { deleted: deleted.length }
  }

  async function onSyncClaim(peer: PeerRecord, args: Record<string, unknown>): Promise<unknown> {
    const { ctx, ws, slug } = await resolveSyncTarget(peer, args)
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : ""
    const force = args.force === true
    const row = ctx.storage.getSession(slug)
    if (!row || (sessionId && row.session_id !== sessionId)) {
      return { ok: true }
    }
    if (moving.has(`${ctx.project.id}:${row.slug}`)) {
      throw new Error(`This thread is currently being moved on ${name}; try again in a moment`)
    }
    const activity = threadRuntimeActivity(ctx, row)
    if (!force && activity.activelyRunning) {
      throw new PeerRefusal(
        `This thread is actively running on ${name}`,
        THREAD_RUNNING_ON_PEER_CODE,
      )
    }
    const stopped = await stopAndRetireForTakeover(ctx, row, { waitingOnHuman: activity.waitingOnHuman })
    // Check if our files moved past what the claiming machine last synced so it can pull the final delta.
    // Always request a pull after stopping/interrupting a live daemon so freshly flushed transcript or DB
    // bytes written since the last sync cycle arrive before the peer opens its next turn.
    const remoteFilesKey = typeof args.filesKey === "string" ? args.filesKey : ""
    const localFiles = syncStore.listCachedFiles(ws.key, slug)
    const ownFilesKey = localFiles
      .map((f) => `${f.root}\0${f.rel}\0${f.originSize}\0${f.originSha256}`)
      .sort()
      .join("\n")
    const needsPull = force || stopped || (ownFilesKey.length > 0 && ownFilesKey !== remoteFilesKey)
    // Mark that the peer is taking ownership so we won't stomp its upcoming turn.
    const prev = syncStore.getThreadSync(ws.key, slug)
    const nextOwnerEpoch = (prev?.ownerEpoch ?? 1) + 1
    syncStore.upsertThreadSync({
      projectKey: ws.key,
      slug,
      sessionId: row.session_id,
      ownerPeerId: peer.id,
      ownerPeerName: peer.name,
      ownerEpoch: nextOwnerEpoch,
      syncedFromPeerId: prev?.syncedFromPeerId,
      syncedFromPeerName: prev?.syncedFromPeerName,
      syncedFromHome: prev?.syncedFromHome,
      syncedFromWorkDir: prev?.syncedFromWorkDir,
      pathNotePending: false,
      remoteActive: false,
    })
    syncStore.recordThreadSyncPeer({
      projectKey: ws.key,
      slug,
      sessionId: row.session_id,
      peerId: peer.id,
      peerName: peer.name,
    })
    ctx.board.refresh()
    return { ok: true, needsPull, ownerEpoch: nextOwnerEpoch }
  }

  /**
   * Take control of a thread that is already synced on this machine (following a `sync-push` that
   * ensured files and rows are up to date): restores any carried git WIP first, retires any warm
   * daemon, claims ownership in `peer-sync.db`, records the move divider and arrival note, and
   * queues the arrival turn so the worker picks up where it left off while both machines stay synced.
   */
  async function onSyncHandover(peer: PeerRecord, args: Record<string, unknown>, blob: Buffer): Promise<unknown> {
    const { ctx, ws, slug } = await resolveSyncTarget(peer, args)
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : ""
    const moveId = typeof args.moveId === "string" ? args.moveId : ""
    const createdAt = typeof args.createdAt === "string" ? args.createdAt : new Date().toISOString()
    const fromHome = typeof args.fromHome === "string" ? args.fromHome : ""
    const fromWorkDir = typeof args.fromWorkDir === "string" ? args.fromWorkDir : ""
    const incomingEpoch = typeof args.ownerEpoch === "number" && Number.isFinite(args.ownerEpoch) ? args.ownerEpoch : 1
    const notRearmed = Array.isArray(args.notRearmed) ? args.notRearmed.filter((item): item is string => typeof item === "string") : []
    const rawGit = args.git ?? null
    if (!sessionId || !moveId || !fromHome || !fromWorkDir) throw new Error("malformed sync-handover request")
    if (rawGit !== null && (!isValidMoveGit(rawGit) || blob.length === 0)) {
      throw new Error("the thread's handover git payload is malformed")
    }
    if (arriving === moveId) throw notYet("This thread is already arriving")
    if (arriving) throw new Error(`${name} is taking in another thread; try again in a moment`)
    arriving = moveId
    const auditProject = { id: ctx.project.id, dir: workDirOf(ctx.project) }
    try {
      const row = ctx.storage.getSession(slug)
      if (!row || row.session_id !== sessionId) {
        throw new Error(`${name} does not have synced thread @${slug}`)
      }
      const prev = syncStore.getThreadSync(ws.key, slug)
      const matchedPrev = prev && prev.sessionId === sessionId ? prev : undefined
      if (movedStamp(row.moved_from)?.moveId === moveId) {
        return { slug, duplicate: true, ownerEpoch: matchedPrev?.ownerEpoch ?? incomingEpoch + 1, notes: [] }
      }
      if (threadRuntimeActivity(ctx, row).activelyRunning) {
        throw new PeerRefusal(`${name} is already running @${slug}`, THREAD_RUNNING_ON_PEER_CODE)
      }
      // GIT FIRST: restore uncommitted work before changing ownership or queueing any turn.
      if (rawGit !== null) {
        const scratch = join(tmpdir(), `ntwine-move-${randomUUID()}.bundle`)
        try {
          writeFileSync(scratch, blob, { mode: 0o600 })
          const restored = restoreWip({ mainCheckout: workDirOf(ctx.project), ...rawGit, bundleFile: scratch, slug })
          if ("refused" in restored) throw new Error(restored.refused)
        } finally {
          rmSync(scratch, { force: true })
        }
      }
      await stopAndRetireForTakeover(ctx, row)
      const cwdMaps = [
        { from: fromWorkDir, to: workDirOf(ctx.project) },
        { from: fromHome, to: deps.home },
      ]
      acceptSyncedHandover(ctx.storage.scope, slug, {
        peer: { id: peer.id, name: peer.name },
        selfName: name,
        moveId,
        createdAt,
        cwdMaps,
        notRearmed,
      })
      const nextEpoch = Math.max(matchedPrev?.ownerEpoch ?? 1, incomingEpoch) + 1
      syncStore.upsertThreadSync({
        projectKey: ws.key,
        slug,
        sessionId,
        ownerPeerId: selfId,
        ownerPeerName: name,
        ownerEpoch: nextEpoch,
        syncedFromPeerId: peer.id,
        syncedFromPeerName: peer.name,
        syncedFromHome: fromHome,
        syncedFromWorkDir: fromWorkDir,
        pathNotePending: false,
        partialActive: false,
        lastSyncedAtMs: Date.now(),
      })
      syncStore.recordThreadSyncPeer({
        projectKey: ws.key,
        slug,
        sessionId,
        peerId: peer.id,
        peerName: peer.name,
      })
      try {
        ctx.board.refresh()
        void ctx.board.rebuild().catch(() => {})
        ctx.tailer.nudge?.()
        ctx.transcriptChange.emit([slug])
      } catch (error) {
        log.warn("peer", `the board did not refresh after @${slug} handover: ${error instanceof Error ? error.message : String(error)}`)
      }
      queueArrivalTurn(ctx, slug, moveId, peer)
      const notes = notRearmed.length ? [`Not re-armed on ${name}: ${notRearmed.join(", ")}`] : []
      audit("threadMoveIn", "ok", {
        project: auditProject,
        thread: slug,
        detail: {
          peer: peerRef(peer),
          moveId,
          synced: true,
          ownerEpoch: nextEpoch,
          wipPaths: rawGit?.paths.length ?? 0,
          checkout: rawGit?.rel ?? null,
        },
      })
      return { slug, duplicate: false, ownerEpoch: nextEpoch, notes }
    } catch (error) {
      audit("threadMoveIn", "refused", {
        project: auditProject,
        thread: slug,
        error: error instanceof Error ? error.message : String(error),
        detail: { peer: peerRef(peer), synced: true },
      })
      throw error
    } finally {
      if (arriving === moveId) arriving = undefined
    }
  }

  // ---- inbound ----

  let readingBodies = 0

  async function handleCall(request: Request): Promise<Response> {
    const reader = bodyReader(request, MAX_CALL_BYTES)
    // The sender first, from the fixed-length header: a stranger is refused having sent 69 bytes. The
    // rest of its body is never pulled (cancelling it would cut the connection before the 403 is read).
    const start = await reader.readAtLeast(ENVELOPE_HEADER_BYTES)
    if (!start) return plain(413, "too large")
    const senderKey = requestSender(start)
    if (!senderKey) return plain(403, "not an ntwine peer request")
    const sender = store.byPublicKey(senderKey)
    if (!sender) return plain(403, "this machine is not paired with the sender")
    // Even a paired machine reads one body at a time beside a ping: a call body may be 400 MB, and the
    // server cannot tell an import from a ping until it has read and opened it. A busy answer is plain, so
    // the sender keeps a move pending and retries (it never reads an unsealed answer as a refusal).
    if (readingBodies >= MAX_BODIES_READING) return plain(503, "busy taking in another request; try again in a moment")
    readingBodies++
    let body: Buffer | undefined
    try {
      body = await reader.readAll()
    } finally {
      readingBodies--
    }
    if (!body) return plain(413, "too large")
    let opened
    try {
      opened = openRequest(key, body, (candidate) => candidate.equals(senderKey))
    } catch (error) {
      return plain(403, error instanceof PeerCryptoError ? error.message : "refused")
    }
    const peer = sender
    // Sealed under a fresh nonce each time (peer-crypto.ts), so answering one request id more than once
    // — the replay refusal below — reuses no keystream.
    const reply = (head: unknown, blob?: Buffer) => new Response(new Uint8Array(opened.sealResponse(frameMessage(head, blob))), { status: 200, headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } })
    let message: { op?: unknown; id?: unknown; ts?: unknown; args?: unknown }
    let blob: Buffer
    try {
      const framed = unframeMessage(opened.plaintext)
      message = framed.head as typeof message
      blob = framed.blob
    } catch {
      return reply({ ok: false, error: "malformed request" })
    }
    const now = Date.now()
    if (typeof message.ts !== "number" || Math.abs(now - message.ts) > REPLAY_WINDOW_MS) {
      return reply({ ok: false, error: `the two machines' clocks disagree by more than ${REPLAY_WINDOW_MS / 60_000}m` })
    }
    if (typeof message.id !== "string" || message.id.length > 200) return reply({ ok: false, error: "malformed request" })
    // Recorded on disk before anything is acted on, so a restart cannot answer it twice (peer-store.ts).
    let replayed: boolean
    try {
      replayed = seen.seenOrRecord(message.id, now + REPLAY_WINDOW_MS * 2, now)
    } catch (error) {
      log.warn("peer", `could not record a request id: ${error instanceof Error ? error.message : String(error)}`)
      return reply({ ok: false, error: `${name} could not save its state; try again` })
    }
    if (replayed) return reply({ ok: false, error: "replayed request" })
    store.update(peer.id, { lastSeenAt: new Date(now).toISOString() })
    const args = (message.args && typeof message.args === "object" ? message.args : {}) as Record<string, unknown>
    try {
      switch (message.op) {
        case "ping":
          return reply({ ok: true, result: { name, protocol: PROTOCOL } })
        case "prepare":
          return reply({ ok: true, result: await onPrepare(peer, args) })
        case "import":
          return reply({ ok: true, result: await onImport(peer, args, blob) })
        case "recall": {
          const handed = await onRecall(peer, args)
          return reply({ ok: true, result: handed.result }, handed.blob)
        }
        case "recall-done":
          return reply({ ok: true, result: await onRecallDone(peer, args) })
        case "recall-abort":
          return reply({ ok: true, result: await onRecallAbort(peer, args) })
        case "prepare-handoff":
          return reply({ ok: true, result: await onPrepareHandoff(peer, args) })
        case "spinoff":
          return reply({ ok: true, result: await onSpinoff(peer, args) })
        case "handoff-status":
          return reply({ ok: true, result: await onHandoffStatus(peer, args) })
        case "handoff-update":
          return reply({ ok: true, result: await onHandoffUpdate(peer, args) })
        case "sync-catalog":
          return reply({ ok: true, result: await onSyncCatalog(peer, args) })
        case "sync-have":
          return reply({ ok: true, result: await onSyncHave(peer, args) })
        case "sync-pull": {
          const pulled = await onSyncPull(peer, args)
          return reply({ ok: true, result: pulled.result }, pulled.blob)
        }
        case "sync-push":
          return reply({ ok: true, result: await onSyncPush(peer, args, blob) })
        case "sync-tombstones":
          return reply({ ok: true, result: await onSyncTombstones(peer, args) })
        case "sync-claim":
          return reply({ ok: true, result: await onSyncClaim(peer, args) })
        case "sync-handover":
          return reply({ ok: true, result: await onSyncHandover(peer, args, blob) })
        case "unpair":
          store.remove(peer.id)
          syncRuntime.delete(peer.id)
          syncStore.clearRemoteActiveForPeer(peer.id)
          syncStore.clearPeerThreads(peer.id)
          ensureSyncLoop()
          notifyPeersChanged()
          audit("peerUnpair", "ok", { detail: { peer: peerRef(peer), by: "peer" } })
          return reply({ ok: true, result: {} })
        default:
          return reply({ ok: false, error: `${name}'s ntwine does not understand this request; update it` })
      }
    } catch (error) {
      const unconfirmed = (error as { unconfirmed?: unknown } | null)?.unconfirmed === true
      const code = error instanceof PeerRefusal && error.code ? error.code : undefined
      return reply({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(unconfirmed ? { unconfirmed: true } : {}),
        ...(code ? { code } : {}),
      })
    }
  }

  interface Hello { v: 1; name: string; publicKey: string; nonce: string; addresses: string[] }

  function parseHello(text: unknown): Hello | undefined {
    if (typeof text !== "string" || text.length > 8_000) return undefined
    try {
      const hello = JSON.parse(text) as Partial<Hello>
      if (hello.v !== 1 || typeof hello.name !== "string" || typeof hello.publicKey !== "string" || typeof hello.nonce !== "string" || !Array.isArray(hello.addresses)) return undefined
      publicKeyObject(Buffer.from(hello.publicKey, "base64url"))
      return { v: 1, name: hello.name.slice(0, 80), publicKey: hello.publicKey, nonce: hello.nonce, addresses: hello.addresses.filter((a): a is string => typeof a === "string").slice(0, 8) }
    } catch {
      return undefined
    }
  }

  async function handlePair(request: Request): Promise<Response> {
    // Nothing to check a pairing against until a code is showing, so nothing is read until one is.
    if (!codes.live().length) return plain(403, `${name} is not showing a pairing code. Show one in Settings → Other machines`)
    const body = await bodyReader(request, MAX_PAIR_BYTES).readAll()
    if (!body) return plain(413, "too large")
    let parsed: { hello?: unknown; mac?: unknown }
    try {
      parsed = JSON.parse(body.toString("utf8"))
    } catch {
      return plain(400, "malformed")
    }
    const hello = parseHello(parsed.hello)
    if (!hello || typeof parsed.mac !== "string") return plain(400, "malformed")
    const live = codes.live()
    if (!live.length) return plain(403, `${name} is not showing a pairing code. Show one in Settings → Other machines`)
    const code = live.find((candidate) => macsMatch(pairMac(candidate, "request", parsed.hello as string), parsed.mac as string))
    if (!code || !codes.consume(code)) {
      codes.fail()
      audit("peerPair", "refused", { error: "wrong pairing code", detail: { claimedName: hello.name } })
      return plain(403, "That code does not match the one this machine is showing")
    }
    if (Buffer.from(hello.publicKey, "base64url").equals(key.publicKey)) return plain(403, "A machine cannot pair with itself")
    let url = ""
    for (const address of hello.addresses) {
      try {
        url = normalizeUrl(address)
        break
      } catch { /* next */ }
    }
    const record = store.upsert({ name: hello.name, url, publicKey: hello.publicKey, pairedAt: new Date().toISOString() })
    notifyPeersChanged()
    const welcome = JSON.stringify({ v: 1, name, publicKey: key.publicKey.toString("base64url"), nonce: randomBytes(16).toString("hex"), addresses: selfAddresses(store.listener(), name) } satisfies Hello)
    audit("peerPair", "ok", { detail: { peer: peerRef(record), role: "showed-code", address: url || null } })
    return new Response(JSON.stringify({ welcome, mac: pairMac(code, "response", parsed.hello as string, welcome) }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
  }

  async function handle(request: Request, origin: RequestOrigin): Promise<Response> {
    if (request.method !== "POST") return plain(405, "method not allowed")
    const path = new URL(request.url).pathname
    // Attributed like any request, so each audit line says which way it came in.
    return withRequestOrigin(origin, async () => {
      if (path === `${PEER_ROUTE_PREFIX}pair`) return handlePair(request)
      if (path === `${PEER_ROUTE_PREFIX}call`) return handleCall(request)
      return plain(404, "not found")
    })
  }

  // ---- the network listener ----

  async function startListener(port: number): Promise<void> {
    await stopListener()
    const server = createServer((req, res) => void serveNode(req, res))
    await new Promise<void>((done) => {
      server.once("error", (error) => {
        listenerError = `Could not listen on port ${port}: ${(error as NodeJS.ErrnoException).code ?? error.message}`
        log.warn("peer", listenerError)
        done()
      })
      server.listen(port, () => {
        listenerError = undefined
        listener = { server, port }
        log.info("peer", `listening for other machines on port ${port}`)
        done()
      })
    })
  }

  async function stopListener(): Promise<void> {
    const current = listener
    listener = undefined
    if (current) await new Promise<void>((done) => current.server.close(() => done()))
  }

  async function serveNode(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // ONLY the peer routes: the listener exists so another machine can reach this one without the board
    // ever being exposed. Everything else is a 404 from a server that has nothing else.
    const url = req.url ?? "/"
    if (!url.startsWith(PEER_ROUTE_PREFIX) || req.method !== "POST") {
      res.writeHead(404, { "content-type": "text/plain" })
      res.end("not found")
      return
    }
    try {
      const request = new Request(`http://peer${url}`, {
        method: "POST",
        headers: Object.entries(req.headers).flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as [string, string]] : [])),
        body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
        duplex: "half",
      } as RequestInit & { duplex: "half" })
      const device = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 80) : "ntwine"
      const response = await handle(request, { via: "network", remote: req.socket.remoteAddress ?? null, session: null, device })
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" })
      res.end(error instanceof Error ? error.message : "error")
    }
  }

  const saved = store.listener()
  if (deps.startListener !== false && saved.enabled) void startListener(saved.port)
  ensureSyncLoop()
  if (deps.startSync !== false && store.list().some((peer) => peer.syncThreads && peer.url)) {
    // Brief warm-up before first automatic sync so initial boot finishes first.
    const bootTimer = setTimeout(() => syncAllEnabledPeers(), 2_000)
    bootTimer.unref?.()
  }

  const paired = (): PairedMachines => ({ self: name, peers: store.list().map((record) => record.name) })
  livePaired = paired

  return {
    state: () => {
      const config = store.listener()
      return {
        self: { name, id: selfId, fingerprint: peerFingerprint(selfId), addresses: selfAddresses(config, name) },
        listener: { enabled: config.enabled, port: config.port, ...(config.enabled && listenerError ? { error: listenerError } : {}) },
        peers: store.list().map((record) => peerView(record, syncStatusOf(record))),
      }
    },
    mintPairCode: () => {
      const minted = codes.mint()
      return { code: minted.code, expiresAt: new Date(minted.expiresAt).toISOString(), addresses: selfAddresses(store.listener(), name) }
    },
    join: async (rawUrl, typedCode) => {
      const url = normalizeUrl(rawUrl)
      const code = normalizePairCode(typedCode)
      if (!code) throw new Error("A pairing code is 12 letters and digits, like 7K3M-9QWT-X2PB")
      const hello = JSON.stringify({ v: 1, name, publicKey: key.publicKey.toString("base64url"), nonce: randomBytes(16).toString("hex"), addresses: selfAddresses(store.listener(), name) } satisfies Hello)
      let response: Response
      try {
        response = await fetchImpl(`${url}${PEER_ROUTE_PREFIX}pair`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hello, mac: pairMac(code, "request", hello) }),
          signal: AbortSignal.timeout(15_000),
        })
      } catch (error) {
        throw new Error(`Nothing answered at ${url} (${error instanceof Error ? error.message : String(error)})`)
      }
      const text = await response.text()
      if (response.status !== 200) {
        audit("peerPair", "refused", { error: text.slice(0, 200), detail: { address: url, role: "entered-code" } })
        throw new Error(text.slice(0, 300) || `${url} answered ${response.status}`)
      }
      let parsed: { welcome?: unknown; mac?: unknown }
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error(`${url} did not answer like ntwine`)
      }
      const welcome = parseHello(parsed.welcome)
      // The answer must carry the same code over BOTH messages: only the machine showing it can make it.
      if (!welcome || typeof parsed.mac !== "string" || !macsMatch(pairMac(code, "response", hello, parsed.welcome as string), parsed.mac)) {
        audit("peerPair", "refused", { error: "the other machine's answer did not match the code", detail: { address: url, role: "entered-code" } })
        throw new Error(`The machine at ${url} could not prove it showed that code`)
      }
      const record = store.upsert({ name: welcome.name, url, publicKey: welcome.publicKey, pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() })
      notifyPeersChanged()
      audit("peerPair", "ok", { detail: { peer: peerRef(record), role: "entered-code", address: url } })
      return peerView(record, syncStatusOf(record))
    },
    unpair: async (id) => {
      const record = store.get(id)
      if (!record) return
      // Tell the other machine, best effort: either way this one forgets it.
      if (record.url) await call(record, "unpair", {}, { timeoutMs: 5_000 }).catch(() => {})
      store.remove(id)
      syncRuntime.delete(id)
      syncStore.clearRemoteActiveForPeer(id)
      syncStore.clearPeerThreads(id)
      ensureSyncLoop()
      notifyPeersChanged()
      audit("peerUnpair", "ok", { detail: { peer: peerRef(record), by: "this machine" } })
    },
    setAddress: (id, url) => {
      const record = store.update(id, { url: normalizeUrl(url), lastError: undefined })
      if (!record) throw new Error("That machine is not paired with this one")
      notifyPeersChanged()
      if (record.syncThreads && deps.startSync !== false) void syncWithPeer(id)
      return peerView(record, syncStatusOf(record))
    },
    setSync: (id, enabled) => {
      const record = store.update(id, { syncThreads: enabled })
      if (!record) throw new Error("That machine is not paired with this one")
      if (!enabled) {
        syncRuntime.delete(id)
        resyncWanted.delete(id)
        syncStore.clearRemoteActiveForPeer(id)
        syncStore.clearPeerThreads(id)
      } else {
        syncRuntime.set(id, { enabled: true, state: record.url ? "syncing" : "error", ...(record.url ? {} : { lastError: `No address is saved for ${record.name}` }) })
      }
      ensureSyncLoop()
      notifyPeersChanged()
      if (enabled && record.url && deps.startSync !== false) void syncWithPeer(id)
      return peerView(record, syncStatusOf(record))
    },
    syncNow: async (id) => {
      const record = store.get(id)
      if (!record) throw new Error("That machine is not paired with this one")
      if (!record.syncThreads) throw new Error(`Turn on Sync threads for ${record.name} first`)
      return syncWithPeer(id)
    },
    notifyChange,
    isRemoteThreadActive: (slug, sessionId) => syncStore.isRemoteActive(slug, sessionId),
    syncedMachinesFor: (slug, sessionId, localActive = false) => {
      const recorded = syncStore.listSyncedPeers(slug, sessionId)
      if (recorded.length === 0) return undefined
      const livePeers: { id: string; name: string }[] = []
      const seen = new Set<string>([selfId])
      for (const entry of recorded) {
        if (seen.has(entry.peerId)) continue
        const live = store.get(entry.peerId)
        if (!live || !live.syncThreads) continue
        seen.add(live.id)
        livePeers.push({ id: live.id, name: live.name })
      }
      if (livePeers.length === 0) return undefined
      const owner = syncStore.getThreadOwner(slug, sessionId)
      const activeId = localActive
        ? selfId
        : owner && (owner.ownerPeerId === selfId || livePeers.some((p) => p.id === owner.ownerPeerId))
          ? owner.ownerPeerId
          : selfId
      const machines: ThreadSyncMachine[] = [
        { id: selfId, name, local: true, ...(activeId === selfId ? { active: true } : {}) },
        ...livePeers.map((peer) => ({
          id: peer.id,
          name: peer.name,
          ...(activeId === peer.id ? { active: true } : {}),
        })),
      ]
      machines.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id))
      return machines
    },
    claimForRun,
    setListener: async (enabled, port) => {
      const config = { enabled, port: port ?? store.listener().port ?? DEFAULT_PEER_PORT }
      store.setListener(config)
      if (enabled) await startListener(config.port)
      else {
        listenerError = undefined
        await stopListener()
      }
      notifyPeersChanged()
      return { enabled, port: config.port, ...(enabled && listenerError ? { error: listenerError } : {}) }
    },
    ping: async (id) => {
      const record = requirePeer(id)
      const started = performance.now()
      const result = await call(record, "ping", {}, { timeoutMs: 10_000 }) as { name?: string }
      if (typeof result?.name === "string" && result.name !== record.name) {
        store.update(id, { name: result.name })
        notifyPeersChanged()
      }
      return { name: typeof result?.name === "string" ? result.name : record.name, ms: Math.round(performance.now() - started) }
    },
    preview,
    move,
    previewHandoff,
    handoff,
    pollHandoffStatus,
    pushHandoffUpdate,
    applyRemoteHandoffUpdate,
    recall,
    keepHere,
    blocked,
    handle,
    close: async () => {
      closed = true
      if (syncInterval) {
        clearInterval(syncInterval)
        syncInterval = undefined
      }
      if (syncNudgeTimer) {
        clearTimeout(syncNudgeTimer)
        syncNudgeTimer = undefined
      }
      if (livePaired === paired) livePaired = undefined
      await stopListener()
      syncStore.close()
    },
  }
}
