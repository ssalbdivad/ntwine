import assert from "node:assert/strict"
import test from "node:test"
import {
  queuedTerminalInputBytes,
  terminalCloseKind,
  terminalKeyAction,
  terminalReconnectDelay,
  TERMINAL_PENDING_INPUT_MAX_BYTES,
  type TerminalKeyInput,
} from "./terminalConnection.ts"

test("terminalCloseKind only treats an actual attach PTY exit as a dead session", () => {
  assert.equal(terminalCloseKind(1000, "pty exit 0"), "exited")
  assert.equal(terminalCloseKind(1000, "pty exit 1"), "exited")
  assert.equal(terminalCloseKind(1006, ""), "reconnect")
  assert.equal(terminalCloseKind(1012, "service restart"), "reconnect")
  assert.equal(terminalCloseKind(1000, "server closing"), "reconnect")
})

test("terminalReconnectDelay backs off quickly and caps at five seconds", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(terminalReconnectDelay), [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000])
})

test("queuedTerminalInputBytes caps offline input by UTF-8 bytes", () => {
  assert.equal(queuedTerminalInputBytes(0, "x".repeat(TERMINAL_PENDING_INPUT_MAX_BYTES)), TERMINAL_PENDING_INPUT_MAX_BYTES)
  assert.equal(queuedTerminalInputBytes(TERMINAL_PENDING_INPUT_MAX_BYTES, "x"), null)
  assert.equal(queuedTerminalInputBytes(TERMINAL_PENDING_INPUT_MAX_BYTES - 3, "é"), TERMINAL_PENDING_INPUT_MAX_BYTES - 1)
  assert.equal(queuedTerminalInputBytes(TERMINAL_PENDING_INPUT_MAX_BYTES - 3, "😀"), null)
})

function keyEvent(overrides: Partial<TerminalKeyInput> = {}): TerminalKeyInput {
  return {
    type: "keydown",
    key: "c",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  }
}

test("terminalKeyAction copies on Cmd/Ctrl+C with selection and sends SIGINT on bare Cmd+C without selection", () => {
  assert.equal(terminalKeyAction(keyEvent({ metaKey: true }), true), "native-browser")
  assert.equal(terminalKeyAction(keyEvent({ ctrlKey: true }), true), "native-browser")
  assert.equal(terminalKeyAction(keyEvent({ metaKey: true }), false), "send-sigint")
  assert.equal(terminalKeyAction(keyEvent({ metaKey: true, key: "C" }), false), "send-sigint")
  assert.equal(terminalKeyAction(keyEvent({ ctrlKey: true }), false), "pass-to-xterm")
  assert.equal(terminalKeyAction(keyEvent({ metaKey: true, shiftKey: true }), false), "pass-to-xterm")
  assert.equal(terminalKeyAction(keyEvent({ type: "keyup", metaKey: true }), false), "pass-to-xterm")
  assert.equal(terminalKeyAction(keyEvent({ key: "v", metaKey: true }), false), "native-browser")
  assert.equal(terminalKeyAction(keyEvent({ key: "v", ctrlKey: true, shiftKey: true }), false), "native-browser")
})
