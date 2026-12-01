import { proxy, ref } from "valtio"

export type PeerTakeoverRequest = {
  peerName: string
  runTakeover: () => Promise<void>
}

export type ActivePeerTakeover = {
  peerName: string
  pending: boolean
  confirm: () => void
  cancel: () => void
}

type QueuedTakeover = PeerTakeoverRequest & {
  resolve: () => void
  reject: (error: unknown) => void
}

/** Raised when the human dismisses the interrupt-and-takeover confirmation prompt. Callers roll back
 *  their optimistic UI cleanly without treating cancellation as an error toast. */
export class PeerTakeoverCancelledError extends Error {
  readonly peerTakeoverCancelled = true
  constructor() {
    super("Takeover cancelled")
    this.name = "PeerTakeoverCancelledError"
  }
}

export function isPeerTakeoverCancelledError(error: unknown): boolean {
  return (error as { peerTakeoverCancelled?: unknown } | null)?.peerTakeoverCancelled === true
}

export const peerTakeoverStore = proxy<{ active: ActivePeerTakeover | null }>({
  active: null,
})

let hostCount = 0
const queue: QueuedTakeover[] = []

export function hasPeerTakeoverHost(): boolean {
  return hostCount > 0
}

export function registerPeerTakeoverHost(): () => void {
  hostCount += 1
  return () => {
    hostCount = Math.max(0, hostCount - 1)
  }
}

function advanceQueue(): void {
  if (peerTakeoverStore.active || queue.length === 0) return
  const next = queue.shift()!
  let settled = false

  const finish = (outcome: { ok: true } | { ok: false; error: unknown }) => {
    if (settled) return
    settled = true
    peerTakeoverStore.active = null
    if (outcome.ok) next.resolve()
    else next.reject(outcome.error)
    advanceQueue()
  }

  const active: ActivePeerTakeover = {
    peerName: next.peerName,
    pending: false,
    confirm: ref(() => {
      if (settled || peerTakeoverStore.active?.pending) return
      if (peerTakeoverStore.active) peerTakeoverStore.active.pending = true
      void next.runTakeover().then(
        () => finish({ ok: true }),
        (error: unknown) => finish({ ok: false, error }),
      )
    }),
    cancel: ref(() => {
      if (settled || peerTakeoverStore.active?.pending) return
      finish({ ok: false, error: new PeerTakeoverCancelledError() })
    }),
  }

  peerTakeoverStore.active = active
}

export function confirmPeerTakeover(request: PeerTakeoverRequest): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    queue.push({ ...request, resolve, reject })
    advanceQueue()
  })
}
