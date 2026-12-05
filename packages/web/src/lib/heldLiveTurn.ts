import type { ChatMessage } from "../hooks.ts"
import { lastHumanTurnIndex } from "./messagePresentation.ts"
import type { HeldReply } from "./queueHold.ts"

/** How far the transcript's stamp on a reply may run behind the sending browser's clock and still be that
 *  reply (`sent`); the text match is what settles it in the ordinary case. */
const SENT_CLOCK_SLACK_MS = 2_000
const SENT_TEXT_WINDOW_MS = 60_000

/**
 * Pure turn slice for a held card. Checks ALL user messages in `latest` — not just `latest[0]` — so
 * a follow-up queued behind an already-running turn (where `lastHumanTurnIndex` skips `queued: true`
 * to keep the active turn's tools in view) still marks `sent` as seen instead of discarding the live
 * tools and drawing the queued send as a solid delivered bubble. While a queued follow-up is still
 * in flight before the next poll lands on a running turn, it appends optimistically as `queued: true`
 * beneath the live work rather than replacing it.
 */
export function heldLiveTurnView(
  messages: readonly ChatMessage[] | undefined,
  threadRunning: boolean,
  sent: HeldReply | undefined,
): { turn: ChatMessage[]; running: boolean } {
  // From the human's last message on — where the card's handoff opens too (server handoffOf).
  const latest = messages ? messages.slice(lastHumanTurnIndex(messages)) : []
  const trimmed = sent?.text.trim() ?? ""
  const sentSeen = sent !== undefined && latest.some((m) => {
    if (m.role !== "user") return false
    const at = Date.parse(m.at ?? "")
    if (Number.isFinite(at) && at >= sent.at - SENT_CLOCK_SLACK_MS) return true
    if (trimmed !== "" && m.text.includes(trimmed)) {
      return m.queued === true || !Number.isFinite(at) || at >= sent.at - SENT_TEXT_WINDOW_MS
    }
    return false
  })
  // Working from the send on, not from when the board first reads the thread as running.
  const running = threadRunning || (sent !== undefined && !sentSeen)
  let turn: ChatMessage[]
  if (sent && !sentSeen) {
    if (threadRunning && latest.length > 0) {
      turn = [...latest, { role: "user", text: sent.text, tools: [], parts: [], at: new Date(sent.at).toISOString(), queued: true }]
    } else {
      turn = [{ role: "user", text: sent.text, tools: [], parts: [], at: new Date(sent.at).toISOString() }]
    }
  } else {
    turn = latest
  }
  return { turn, running }
}
