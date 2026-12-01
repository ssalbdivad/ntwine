import { useEffect } from "react"
import { useSnapshot } from "valtio"
import { Loader2 } from "lucide-react"
import { peerTakeoverStore, registerPeerTakeoverHost } from "../lib/peerTakeover.ts"
import { Dialog } from "./ui/Dialog.tsx"

/** Standing host mounted once by App: confirms interrupting an actively running agent on a synced
 *  peer before taking over a thread locally. */
export function PeerTakeoverHost() {
  useEffect(() => registerPeerTakeoverHost(), [])
  const active = useSnapshot(peerTakeoverStore).active
  if (!active) return null

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !active.pending) active.cancel()
      }}
      title={`Interrupt agent on ${active.peerName}?`}
      className="w-[400px] max-w-[92vw]"
      footer={
        <>
          <button
            type="button"
            data-peer-takeover-cancel
            disabled={active.pending}
            onClick={() => active.cancel()}
            className="button-outline rounded-md px-3 py-1.5 text-[12px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-45"
          >
            Cancel
          </button>
          <button
            type="button"
            data-peer-takeover-confirm
            disabled={active.pending}
            onClick={() => active.confirm()}
            className="button-outline flex items-center gap-1.5 rounded-md bg-danger-button/90 px-3 py-1.5 text-[12px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-45"
          >
            {active.pending && <Loader2 size={12} className="animate-spin" />}
            Interrupt &amp; take over
          </button>
        </>
      }
    >
      <p className="m-0 px-4 py-3.5 text-[12.5px] leading-relaxed text-muted">
        An agent is actively running on <span className="font-medium text-fg">{active.peerName}</span>. Interrupt it and take over this thread here?
      </p>
    </Dialog>
  )
}
