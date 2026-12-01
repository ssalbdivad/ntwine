import { useCallback, useMemo, useState } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { QuestionAnswer } from "@ntwine/shared"
import { isKeptDeliveryError, isRetryableRpcError, peerRunningErrorInfo, rpc, rpcAtBase } from "../api/rpc.ts"
import { confirmPeerTakeover, hasPeerTakeoverHost, isPeerTakeoverCancelledError } from "./peerTakeover.ts"
import { appendQueuedMessage, removeQueuedMessage } from "../hooks.ts"
import { showToast, store, threadBySlug } from "../store.ts"
import { apiBase } from "./base-path.ts"
import { draftKey, draftStore } from "./drafts.ts"
import { PENDING_SEND_MAX_AGE_MS, pageUnloading, pendingSends, type PendingSend } from "./pendingSends.ts"
import { markSteered, clearSteered } from "./steering.ts"

let fallbackDeliverySequence = 0

function newDeliveryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  fallbackDeliverySequence += 1
  return `browser-${Date.now()}-${fallbackDeliverySequence}`
}

// The message surfaces all obey the same ordering: make the local UI truthful before beginning
// network work.  In particular, `onOptimistic` clears the controlled draft before the mutation
// starts, so an Enter cannot feel gated on an RPC round-trip.  Failure reverses that local work and
// lets the caller restore its exact draft — merged with, never dropped for, any newer text.
//
// `onRollback` says which send failed and whether the SERVER kept it (`kept` — it is now a failed
// bubble in the thread, see lib/failedDelivery.ts). A caller may ignore both; the composer uses them to
// make its next send of the restored words replace that bubble rather than stand beside it.
export type SendFailure = { deliveryId: string; text: string; kept: boolean }
export type EagerFollowUpCallbacks = {
  onOptimistic?: () => void
  onSuccess?: () => void
  onRollback?: (failure: SendFailure) => void
  // The deliveryId of a failed send this one re-sends (FollowUpInput.supersedes).
  supersedes?: string
  // THE PROMPT BOX'S ONE SEND (ThreadComposerBox). Staged answers to registered questions travel in
  // this same message — the server settles them and composes them above the text — so the text may be
  // EMPTY when they ride. `displayText` is what the optimistic bubble shows meanwhile: the answers in
  // their wire form with the text under them, which the server's own copy then replaces by deliveryId.
  answers?: QuestionAnswer[]
  displayText?: string
  // "Send to queue": ntwine holds the message until the agent rests (FollowUpInput.hold).
  hold?: boolean
}
type FollowUpExtras = { answers?: QuestionAnswer[]; hold?: boolean; forceTakeover?: boolean }
// Only the fields that are set, so a plain follow-up's request body is byte-for-byte what it was.
function followUpExtras(extras: FollowUpExtras): FollowUpExtras {
  return {
    ...(extras.answers?.length ? { answers: extras.answers } : {}),
    ...(extras.hold ? { hold: true } : {}),
    ...(extras.forceTakeover ? { forceTakeover: true } : {}),
  }
}

export function beginEagerSubmission({
  optimistic,
  request,
  success,
  failure,
}: {
  optimistic: () => void
  request: () => Promise<unknown>
  success?: () => void
  failure: (error: Error) => void
}): void {
  // Do not make this function async: callers need `optimistic` to finish before the first awaitable
  // operation is even started. That ordering is the entire perceived-latency contract.
  optimistic()
  void request().then(
    () => success?.(),
    (error: unknown) => failure(error instanceof Error ? error : new Error(String(error))),
  )
}

// ── per-thread send serialization ────────────────────────────────────────────────────────────────
// The composer no longer locks while a send is in flight (a steer must feel instant, and half a
// second of dead textarea is the single biggest reason it did not — see Composer's `busy`). That
// removes the accidental serialization the lock used to provide, and TWO things depended on it:
//
//   · ORDER. Two follow-ups fired 200ms apart are two independent HTTP requests; nothing but arrival
//     order decides which reaches the worker's stdin first. The operator typed them in an order and
//     means it.
//   · The server's runtime-control CAS. `resumeThread` claims the row (beginRuntimeControl) for the
//     duration of the injection; a second follow-up arriving inside that window loses the CAS
//     and comes back "another runtime control is in progress" — a hard failure for a message the
//     human already watched appear in the transcript.
//
// So the QUEUE moves from the UI to the network: every surface bound to a slug shares one FIFO chain,
// keyed at module scope because the same thread is steerable from several mounted composers at once
// (queue card + drawer + a second tab's board). Each link runs regardless of its predecessor's
// outcome — a failed send rolls back only its own bubble and must not strand the sends behind it.
//
// Keyed by PROJECT and slug: a slug names a thread only within its project, and the cross-project page
// holds several projects' threads at once — two same-named threads in different projects are two queues.
//
// AN IDLE CHAIN SENDS AT ONCE, in the caller's own tick (2026-10-20). Chaining onto a resolved tail still
// deferred the request a microtask, and the optimistic step queues its own work ahead of it: the steer
// mark's store notification re-renders the open thread synchronously in an earlier microtask. On
// @precompile-design (8,648 messages, at 4x CPU) that render held the request in the page for 470-650ms
// before it left; only after it did the server even see the send.
const sendChains = new Map<string, { tail: Promise<void>; pending: number }>()

export function enqueueThreadSend(slug: string, run: () => Promise<void>, base: string = apiBase()): Promise<void> {
  const key = `${base} ${slug}`
  const chain = sendChains.get(key)
  const runNow = (): Promise<void> => {
    try {
      return run()
    } catch (error) {
      return Promise.reject(error)
    }
  }
  const next = chain && chain.pending > 0 ? chain.tail.then(run, run) : runNow()
  // The stored tail must never reject, or every later `.then(run, run)` would still run but leave an
  // unhandled rejection behind it. The RETURNED promise keeps its rejection for the caller's failure path.
  const entry = { tail: next.then(() => {}, () => {}), pending: (chain?.pending ?? 0) + 1 }
  sendChains.set(key, entry)
  void entry.tail.then(() => {
    const current = sendChains.get(key)
    if (!current) return
    current.pending--
    if (current.pending === 0) sendChains.delete(key)
  })
  return next
}

// ── where a send goes ────────────────────────────────────────────────────────────────────────────
// Captured when the operator COMMITS the send, never when it goes out. A send can wait — behind the
// FIFO, through a retry's backoff — and on the cross-project page the page project changes whenever a
// thread of another project is opened, so resolving the project at send time delivered a message typed
// into project A's drawer to project B's thread of the same name.
export type SendTarget = { base: string; project: string | undefined; sessionId: string }

export function sendTarget(slug: string): SendTarget {
  return { base: apiBase(), project: store.board?.projectSlug, sessionId: threadBySlug(store.board, slug)?.sessionId ?? "" }
}

// The session to bind a send to. The live board's, when the store still holds the send's project — a
// thread re-dispatched mid-retry must bind to its CURRENT session — and otherwise the one it had when it
// was committed: another project's board saying nothing about this thread's session.
function sessionIdFor(target: SendTarget, slug: string): string {
  const live = store.board && apiBase() === target.base && store.board.projectSlug === target.project
  return live ? threadBySlug(store.board, slug)?.sessionId ?? target.sessionId : target.sessionId
}

// ── delivery retry ───────────────────────────────────────────────────────────────────────────────
// A follow-up used to get exactly ONE attempt: any rejection handed the operator's message straight
// back to the composer under "Steer failed". But what actually fires here is CONTENTION, not refusal —
// resumeThread owns the row for the 300-830ms its synchronous injection takes, and a second writer
// arriving inside that window (the wakers scheduler, another tab, the submit-confirmer) loses the
// runtime-control CAS. The per-slug FIFO above only orders THIS tab's sends; it cannot see those. A
// build promotion is the same story from the other end: the mutation is refused before it is ever put
// on the wire while the control plane restarts.
//
// So a refusal that provably took NO EFFECT is now waited out instead of surfaced. Only errors the
// transport marked replayable are retried (isRetryableRpcError); an ambiguous failure — where the text
// may already have reached the worker — is never re-sent. The server independently dedups a replayed
// deliveryId against its delivery ledger, so even a misclassification here cannot paste a second copy.
//
// The retry deliberately runs INSIDE the FIFO link: a later send must not overtake the one being
// retried, because the operator typed them in an order and means it.
export const DELIVERY_RETRY_BACKOFF_MS = [300, 800, 1_800, 3_500] as const

// ── the send deadline ────────────────────────────────────────────────────────────────────────────
// A follow-up is a bare `fetch` with no deadline of its own, and it runs INSIDE the per-slug FIFO
// above whose links are `tail.then(run, run)`. So a request the server never answers does not merely
// lose its own message: it wedges the chain, and every steer typed into that thread afterwards waits
// behind it forever — optimistic bubble painted, no toast, no rollback, nothing on the wire. Only a
// reload clears it, and nothing on screen suggests one.
//
// Measured 2026-09-05 on `design-nub-static-server`: one `turn/start` blocked server-side for 1h 18m
// (see codex-app-server.ts `ensureCurrentAuth`), and from the operator's side every later steer was
// swallowed in silence — "my steers that I was typing into the box were not reopening the thread".
//
// The deadline is deliberately far longer than any healthy send: a cold session resume plus a turn
// start is seconds, and codex sends were measured at p50 3.3s with tails into the minutes. This is not
// a latency budget, it is the difference between one lost message and a permanently dead composer. An
// abort is AMBIGUOUS — the text may already have reached the worker — so it is never marked
// retryable; it rolls back one bubble, and the server's deliveryId ledger dedups a manual re-send.
export const DELIVERY_SEND_TIMEOUT_MS = 120_000

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

// `reanchor` runs on every attempt boundary — after a landed send, and again before each backoff.
// It re-stamps the optimistic steer so a card steered under load asserts "working" continuously:
// the hint's window must cover the wait for the TAILER to observe the turn, and that wait starts when
// delivery lands, not when the operator hit Enter, which under contention can be seconds and several
// attempts earlier. Without it a queue card leaves, reappears when the hint expires mid-flight, and
// leaves again once truth arrives — the exact flicker the operator reported.
export async function withDeliveryRetry(
  send: () => Promise<void>,
  reanchor: () => void,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await send()
    } catch (error) {
      // Only a REFUSAL the transport proved took no effect is replayable; an ambiguous failure
      // (the text may already have reached the worker) falls straight through to the caller's rollback.
      if (attempt >= DELIVERY_RETRY_BACKOFF_MS.length || !isRetryableRpcError(error)) throw error
      reanchor()
      await sleep(DELIVERY_RETRY_BACKOFF_MS[attempt])
      continue
    }
    // Re-anchor ONLY on the success path, and OUTSIDE the try: a delivered send must never be
    // reclassified as a failure just because re-stamping the optimism threw. `send()` has returned,
    // so the message is in — nothing after this may undo that.
    reanchor()
    return
  }
}

/** One attempt, under DELIVERY_SEND_TIMEOUT_MS — so a request the server never answers cannot hold the
 *  per-slug FIFO open behind it. Exported for the test that pins exactly that. */
export function sendFollowUpAttempt(
  slug: string,
  message: string,
  deliveryId: string,
  freshProcess?: boolean,
  interrupt?: boolean,
  timeoutMs: number = DELIVERY_SEND_TIMEOUT_MS,
  target: SendTarget = sendTarget(slug),
  supersedes?: string,
  extras: FollowUpExtras = {},
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("ntwine did not answer this send")), timeoutMs)
  // Resolve the session id per ATTEMPT (sessionIdFor): a thread re-dispatched mid-retry must bind to
  // its CURRENT session, and the guarded followUp is what turns a stale id into a clean refusal instead
  // of a misdelivery. The PROJECT is the one the send was committed in (see SendTarget).
  return (rpcAtBase(target.base).followUp(
    { slug, sessionId: sessionIdFor(target, slug), message, deliveryId, freshProcess, interrupt, ...(supersedes ? { supersedes } : {}), ...followUpExtras(extras) },
    { signal: controller.signal },
  ) as Promise<void>).finally(() => clearTimeout(timer))
}

function deliverFollowUp(
  target: SendTarget,
  slug: string,
  message: string,
  deliveryId: string,
  freshProcess?: boolean,
  interrupt?: boolean,
  supersedes?: string,
  extras?: FollowUpExtras,
  pendingEntry?: PendingSend,
): Promise<void> {
  const reanchor = () => { if (apiBase() === target.base) markSteered(slug) }
  const attemptWith = (attemptExtras?: FollowUpExtras) =>
    withDeliveryRetry(
      () => sendFollowUpAttempt(slug, message, deliveryId, freshProcess, interrupt, DELIVERY_SEND_TIMEOUT_MS, target, supersedes, attemptExtras),
      reanchor,
    )
  return attemptWith(extras).catch(async (error: unknown) => {
    const running = peerRunningErrorInfo(error)
    if (!running || extras?.forceTakeover || !hasPeerTakeoverHost()) throw error
    // Do not auto-replay an unconfirmed takeover across a page reload while the dialog is open.
    if (pendingEntry) pendingSends.remove(deliveryId)
    await confirmPeerTakeover({
      peerName: running.peerName,
      runTakeover: () => {
        if (pendingEntry) pendingSends.add(pendingEntry)
        return attemptWith({ ...extras, forceTakeover: true })
      },
    })
  })
}

// THE follow-up send, hook-free so that EVERY surface which starts a turn goes through it — including
// the ones that aren't a composer. A caller that reaches for `rpc.followUp` directly silently opts out
// of all four things below, and the operator sees the difference immediately: no optimistic bubble, no
// working spinner, no rail reorder, and no place in the per-slug FIFO chain (so it can lose the
// server's runtime-control CAS to a concurrent composer send and fail outright). Retry did exactly
// that and read as a dead button for ~2.2s — see lib/retrySession.ts.
//
// `failureToast` lets a non-composer caller name its own verb ("Retry failed: …"); everything else,
// including the rollback, is identical by construction. `freshProcess` rides along for the one verb
// that needs the message to land in a just-started worker (lib/restartWorker.ts) — it changes only
// what the SERVER does with the delivery, so the optimistic bubble, the FIFO chain and the rollback
// are unchanged and shared.
export function sendEagerFollowUp(
  queryClient: QueryClient,
  slug: string,
  text: string,
  callbacks: EagerFollowUpCallbacks & { failureToast?: (message: string) => string; freshProcess?: boolean; interrupt?: boolean } = {},
): boolean {
  const message = text.trim()
  const answers = callbacks.answers?.length ? callbacks.answers : undefined
  // Staged answers alone are a message; an empty box with nothing staged is not.
  if (!message && !answers) return false
  const shown = callbacks.displayText?.trim() || message
  // Held only while a turn is running — at rest the server sends it at once, and the bubble must not
  // claim a wait that is not going to happen.
  const held = callbacks.hold === true && !callbacks.interrupt && threadBySlug(store.board, slug)?.runtime === "running"
  const deliveryId = newDeliveryId()
  const target = sendTarget(slug)
  const pendingEntry: PendingSend = {
    deliveryId, apiBase: target.base, projectDir: store.board?.projectDir, slug,
    sessionId: target.sessionId, message,
    freshProcess: callbacks.freshProcess, interrupt: callbacks.interrupt, at: Date.now(),
    // A replay must carry what the send carried: the staged answers it settles, and a held send's hold.
    ...followUpExtras({ answers, hold: callbacks.hold }),
  }
  beginEagerSubmission({
    optimistic: () => {
      pendingSends.add(pendingEntry)
      callbacks.onOptimistic?.()
      appendQueuedMessage(queryClient, slug, shown, { deliveryId, held })
      // The row is working again the instant the operator commits, not when the injection
      // returns ~half a second later — see lib/steering.ts.
      markSteered(slug)
      rpc.markRead({ slug }).catch(() => {})
    },
    // Resolve the session id at SEND time from the live board (not render time), so a re-dispatch
    // between mount and send still binds the guarded followUp to the current session. Contention
    // refusals are retried in place — the composer only gets the message back once they are exhausted.
    request: () => enqueueThreadSend(slug, () => deliverFollowUp(target, slug, message, deliveryId, callbacks.freshProcess, callbacks.interrupt, callbacks.supersedes, { answers, hold: callbacks.hold }, pendingEntry), target.base),
    success: () => { pendingSends.remove(deliveryId); callbacks.onSuccess?.() },
    failure: (error) => {
      // A reload aborting the request is not a failure: the entry stays for the next page to replay.
      if (pageUnloading()) return
      // The draft rollback below (drafts persist) is what carries a failed send across a reload.
      pendingSends.remove(deliveryId)
      // The optimistic copy goes either way. When the server KEPT the send, its own failed bubble (same
      // deliveryId) is what the thread shows from here; when it did not, nothing should claim the
      // message is on its way.
      removeQueuedMessage(queryClient, slug, shown, deliveryId)
      clearSteered(slug)
      callbacks.onRollback?.({ deliveryId, text: message, kept: isKeptDeliveryError(error) })
      if (isPeerTakeoverCancelledError(error)) return
      // A transport rejection is not enough evidence to expose terminal-recovery machinery.
      // Restore the draft and leave the provider untouched.
      showToast(callbacks.failureToast?.(error.message) ?? `Steer failed — ${error.message.slice(0, 160)}`)
    },
  })
  return true
}

export function useEagerFollowUp(slug: string): {
  submit: (text: string, callbacks?: EagerFollowUpCallbacks & { interrupt?: boolean }) => boolean
  pending: boolean
} {
  const queryClient = useQueryClient()
  // Retained for surfaces that want a spinner on their own send BUTTON. It is deliberately NOT wired
  // into any composer's `busy` anymore: an optimistic send has already committed locally, so gating
  // the textarea on the round-trip only made the box go dead (and lose the caret) for the exact half
  // second the operator wanted to keep typing.
  const [pending, setPending] = useState(0)

  const submit = useCallback((text: string, callbacks: EagerFollowUpCallbacks & { interrupt?: boolean } = {}) =>
    sendEagerFollowUp(queryClient, slug, text, {
      ...callbacks,
      // The counter rides the same three edges the send already has, so an empty (rejected) submit
      // never touches it and every started send is balanced by exactly one settle.
      onOptimistic: () => { setPending((n) => n + 1); callbacks.onOptimistic?.() },
      onSuccess: () => { setPending((n) => Math.max(0, n - 1)); callbacks.onSuccess?.() },
      onRollback: (failure) => { setPending((n) => Math.max(0, n - 1)); callbacks.onRollback?.(failure) },
    }), [queryClient, slug])

  // One object per value, so a caller that keys a callback on it (useLiveAnswering's sendMessage) keeps
  // that callback across renders that changed neither.
  const busy = pending > 0
  return useMemo(() => ({ submit, pending: busy }), [submit, busy])
}

/** Record a send in the in-flight ledger (lib/pendingSends.ts) for exactly as long as `run` is
 *  unsettled — for a send path that is not `sendEagerFollowUp` (the All queues reply box). */
export function trackPendingSend(send: PendingSend, run: () => Promise<void>): Promise<void> {
  pendingSends.add(send)
  return run().then(
    () => pendingSends.remove(send.deliveryId),
    (error: unknown) => {
      if (!pageUnloading()) pendingSends.remove(send.deliveryId)
      throw error
    },
  )
}

// ── replay after a reload ────────────────────────────────────────────────────────────────────────
// Whatever lib/pendingSends.ts still holds at boot was on the wire when the last page went away, so
// nobody knows whether it landed. Replay it under its ORIGINAL deliveryId, to the project it was sent
// to: the server's delivery ledger turns an already-delivered id into a no-op. The delay lets a request
// the reload orphaned finish server-side (and write its ledger row) before the replay asks.
//
// A replay that fails — or an entry too old to send unannounced — goes back into its thread's
// composer draft, the same place a failed live send lands, rather than being dropped.
export const PENDING_SEND_REPLAY_DELAY_MS = 2_000

export function replayPendingSends(now: number = Date.now(), attempt: (send: PendingSend) => Promise<void> = replayAttempt): Promise<void> {
  return Promise.all(pendingSends.list().map((send) => {
    if (now - send.at > PENDING_SEND_MAX_AGE_MS) {
      restorePendingSend(send, "was not confirmed before the page reloaded")
      return Promise.resolve()
    }
    return enqueueThreadSend(send.slug, () => withDeliveryRetry(() => attempt(send), () => {}), send.apiBase).then(
      () => pendingSends.remove(send.deliveryId),
      (error: unknown) => restorePendingSend(send, `could not be re-sent: ${error instanceof Error ? error.message : String(error)}`),
    )
  })).then(() => {})
}

function replayAttempt(send: PendingSend): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("ntwine did not answer this send")), DELIVERY_SEND_TIMEOUT_MS)
  const { slug, sessionId, message, deliveryId, freshProcess, interrupt } = send
  return (rpcAtBase(send.apiBase).followUp(
    { slug, sessionId, message, deliveryId, freshProcess, interrupt, ...followUpExtras(send) },
    { signal: controller.signal },
  ) as Promise<void>).finally(() => clearTimeout(timer))
}

function restorePendingSend(send: PendingSend, reason: string): void {
  pendingSends.remove(send.deliveryId)
  const key = draftKey.followUp(send.projectDir, send.slug, send.sessionId)
  const existing = draftStore.get(key)
  if (!existing.includes(send.message)) draftStore.set(key, existing ? `${send.message}\n\n${existing}` : send.message)
  showToast(`A reply to ${send.slug} ${reason.slice(0, 160)} — it is back in that thread's prompt box`)
}
