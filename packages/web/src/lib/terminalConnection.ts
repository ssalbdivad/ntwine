export type TerminalCloseKind = "exited" | "reconnect"
export const TERMINAL_PENDING_INPUT_MAX_BYTES = 1_048_576

// node-pty reports a pty that has exited as a clean websocket close whose reason names the PTY
// exit. Everything else (server replacement, network loss, laptop sleep, proxy reset) is transport
// failure and should reconnect without throwing away the xterm buffer.
export function terminalCloseKind(code: number, reason: string): TerminalCloseKind {
  return code === 1000 && /^pty exit\s+-?\d+$/.test(reason.trim()) ? "exited" : "reconnect"
}

// The exit code the server named in an "exited" close reason, or null when it named none.
export function terminalExitCode(reason: string): number | null {
  const match = /^pty exit\s+(-?\d+)$/.exec(reason.trim())
  return match ? Number(match[1]) : null
}

// Fast first recovery, capped so an offline server never becomes a reconnect storm.
export function terminalReconnectDelay(failures: number): number {
  return Math.min(250 * 2 ** Math.max(0, failures - 1), 5_000)
}

// Returns the new queued byte count, or null when accepting the input would exceed the offline
// bound. Byte accounting matches the server's UTF-8 validation rather than JavaScript code units.
export function queuedTerminalInputBytes(currentBytes: number, input: string): number | null {
  const next = currentBytes + new TextEncoder().encode(input).byteLength
  return next <= TERMINAL_PENDING_INPUT_MAX_BYTES ? next : null
}

export type TerminalKeyDecision = "pass-to-xterm" | "native-browser" | "send-sigint"

export type TerminalKeyInput = {
  type: string
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

// Browser/app chords must not steal native TUI keys. Copy remains native only when xterm has a
// selection; paste uses the browser's paste event so bracketed/multiline paste reaches xterm.
// On macOS with a Ctrl↔Cmd swap, physical Ctrl+C arrives as Meta+C: with a selection it copies,
// without one xterm ignores Meta+C and Electron's Edit menu claims it, so emit ^C (SIGINT) directly
// to match Windows Terminal's selection-aware Ctrl+C.
export function terminalKeyAction(event: TerminalKeyInput, hasSelection: boolean): TerminalKeyDecision {
  if (event.type !== "keydown") return "pass-to-xterm"
  const key = event.key.toLowerCase()
  if ((event.metaKey || (event.ctrlKey && event.shiftKey)) && key === "v") return "native-browser"
  if ((event.metaKey || event.ctrlKey) && key === "c" && hasSelection) return "native-browser"
  if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "c") return "send-sigint"
  return "pass-to-xterm"
}
