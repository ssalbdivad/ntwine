import assert from "node:assert/strict"
import { test } from "node:test"
import type { ChatMessage } from "../hooks.ts"
import { heldLiveTurnView } from "./heldLiveTurn.ts"

const T0 = Date.parse("2026-12-05T00:00:00.000Z")
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString()

function user(text: string, offsetMs: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { sourceId: `u:${offsetMs}`, role: "user", text, tools: [], parts: [], at: iso(offsetMs), ...extra }
}

function toolTurn(offsetMs: number, count: number): ChatMessage {
  const tools = Array.from({ length: count }, (_, i) => ({ name: "Edit", detail: `f${i}.ts`, status: "done" as const }))
  return { sourceId: `a:${offsetMs}`, role: "assistant", text: "", tools, parts: [], at: iso(offsetMs) }
}

test("heldLiveTurnView keeps live tools and queued styling when a sent follow-up lands queued behind an active turn", () => {
  const messages: ChatMessage[] = [
    user("start working", 0),
    toolTurn(1_000, 5),
    user("???", 60_000, { queued: true, deliveryId: "d-1", deliveryState: "enqueued" }),
  ]

  const view = heldLiveTurnView(messages, true, { text: "???", at: T0 + 60_000 })
  assert.equal(view.running, true)
  assert.equal(view.turn.length, 3, "does not discard the running turn's prompt and live tools")
  assert.equal(view.turn[1]!.tools.length, 5)
  assert.equal(view.turn[2]!.queued, true, "preserves queued: true instead of rendering a solid delivered bubble")
  assert.equal(view.turn[2]!.deliveryId, "d-1")
})

test("heldLiveTurnView appends an optimistic queued bubble beneath a running turn before the poll lands", () => {
  const messages: ChatMessage[] = [
    user("start working", 0),
    toolTurn(1_000, 3),
  ]

  const view = heldLiveTurnView(messages, true, { text: "status?", at: T0 + 30_000 })
  assert.equal(view.running, true)
  assert.equal(view.turn.length, 3)
  assert.equal(view.turn[1]!.tools.length, 3, "keeps live tools visible while the follow-up is in flight")
  assert.equal(view.turn[2]!.text, "status?")
  assert.equal(view.turn[2]!.queued, true)
})

test("heldLiveTurnView replaces a finished turn with the new solid bubble until the new turn arrives", () => {
  const messages: ChatMessage[] = [
    user("continue", 0),
    { sourceId: "a:1", role: "assistant", text: "Done.", tools: [], parts: [], at: iso(5_000) },
  ]

  // Same text "continue" 5 minutes later must NOT match the old finished turn.
  const waiting = heldLiveTurnView(messages, false, { text: "continue", at: T0 + 300_000 })
  assert.equal(waiting.running, true)
  assert.equal(waiting.turn.length, 1)
  assert.equal(waiting.turn[0]!.text, "continue")
  assert.equal(waiting.turn[0]!.queued, undefined)

  // Once the new turn lands at the tail of the transcript, switch to the transcript itself.
  const landed = heldLiveTurnView([...messages, user("continue", 300_200)], true, { text: "continue", at: T0 + 300_000 })
  assert.equal(landed.running, true)
  assert.equal(landed.turn.length, 1)
  assert.equal(landed.turn[0]!.sourceId, `u:${300_200}`)
})
