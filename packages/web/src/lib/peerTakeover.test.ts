import test from "node:test"
import assert from "node:assert/strict"
import {
  confirmPeerTakeover,
  hasPeerTakeoverHost,
  isPeerTakeoverCancelledError,
  peerTakeoverStore,
  registerPeerTakeoverHost,
} from "./peerTakeover.ts"

test("confirmPeerTakeover tracks host presence, confirms, cancels, and serializes concurrent prompts", async () => {
  assert.equal(hasPeerTakeoverHost(), false)
  const unregister = registerPeerTakeoverHost()
  assert.equal(hasPeerTakeoverHost(), true)

  try {
    // 1. Confirm runs the takeover callback and resolves once it finishes.
    let ran = 0
    const first = confirmPeerTakeover({
      peerName: "Davids-MacBook-Pro",
      runTakeover: async () => {
        ran += 1
      },
    })
    assert.equal(peerTakeoverStore.active?.peerName, "Davids-MacBook-Pro")
    assert.equal(peerTakeoverStore.active?.pending, false)

    // 2. A second concurrent request queues behind the active dialog.
    const second = confirmPeerTakeover({
      peerName: "ssalb-xps",
      runTakeover: async () => {
        ran += 10
      },
    })
    assert.equal(peerTakeoverStore.active?.peerName, "Davids-MacBook-Pro")

    peerTakeoverStore.active!.confirm()
    await first
    assert.equal(ran, 1)

    // Second prompt becomes active after the first settles; cancelling rejects with PeerTakeoverCancelledError.
    assert.equal(peerTakeoverStore.active?.peerName, "ssalb-xps")
    peerTakeoverStore.active!.cancel()
    await assert.rejects(second, (err: unknown) => isPeerTakeoverCancelledError(err))
    assert.equal(ran, 1)
    assert.equal(peerTakeoverStore.active, null)
  } finally {
    unregister()
    assert.equal(hasPeerTakeoverHost(), false)
  }
})
