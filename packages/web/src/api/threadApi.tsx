import { createContext, useContext, type ReactNode } from "react"
import type { ThreadView } from "@ntwine/shared"
import { useProjectDir } from "../lib/drafts.ts"
import { projectApiBase, projectRpc, rpc, type Api } from "./rpc.ts"
import { apiBase } from "../lib/base-path.ts"

// WHICH PROJECT A SHARED THREAD CONTROL ACTS ON.
//
// The lifecycle verbs — Snooze, Mark as done — are one component each, drawn on the queue card, the
// thread drawer. Each called `rpc`, which addresses whatever project the ADDRESS names; in a drawer
// that is the thread's own project by construction (a drawer's address is
// `/all/<its slug>/thread/<t>`). The cross-project page's queue draws threads of EVERY project while the
// page is focused on one, where `rpc` means the FOCUSED project — so the same button on a card there
// would snooze the focus's `fix-auth` instead of the one on the card.
//
// A control reads its client from here. Absent a provider it is `rpc`, so the drawer behaves
// exactly as before without knowing this exists; the cross-project page wraps each card in a provider
// naming the card's project.

interface ThreadScope {
  api: Api
  projectId: string
  projectDir: string | undefined
  thread?: ThreadView
}

type ThreadProjectScopeProps = {
  projectId: string
  projectDir: string | undefined
  thread?: ThreadView
  children: ReactNode
}

const ThreadScopeContext = createContext<ThreadScope | null>(null)

export function ThreadProjectScope({ projectId, projectDir, thread, children }: ThreadProjectScopeProps) {
  return <ThreadScopeContext.Provider value={{ api: projectRpc(projectId), projectId, projectDir, thread }}>{children}</ThreadScopeContext.Provider>
}

/**
 * The directory a thread control files its DRAFTS under (lib/drafts.ts keys them by project directory):
 * its thread's project's, or the page's. The page's is the board in the store, which on the cross-project
 * page is the FOCUS — so a line typed into another project's card was filed under whichever project was
 * focused, and vanished from the box the moment the focus moved.
 */
export function useThreadProjectDir(): string | undefined {
  const scope = useContext(ThreadScopeContext)
  const pageDir = useProjectDir()
  return scope ? scope.projectDir : pageDir
}

/** The client a thread control must use: its thread's own project's, or the page's. */
export function useThreadApi(): Api {
  return useContext(ThreadScopeContext)?.api ?? rpc
}

/** The scoped project's id, or undefined on the page's own project — for keying per-project caches. */
export function useThreadProjectId(): string | undefined {
  return useContext(ThreadScopeContext)?.projectId
}

/** The same choice for a control that opens its own connection — a terminal's `/term/<slug>` socket. */
export function useThreadApiBase(): string {
  const scope = useContext(ThreadScopeContext)
  return scope ? projectApiBase(scope.projectId) : apiBase()
}

/** The scoped thread view when rendered inside a cross-project card, or undefined on the page's board. */
export function useScopedThread(): ThreadView | undefined {
  return useContext(ThreadScopeContext)?.thread
}

/**
 * True when the control sits on a page showing ANOTHER project's thread.
 *
 * The page-level optimistic overlays (lib/optimisticArchive.ts, lib/steering.ts) are keyed by bare slug
 * and read by the page's own rail, so a scoped control must not write them: marking another project's
 * `fix-auth` archived would hide the page project's `fix-auth` from its rail until the overlay expired.
 */
export function useThreadIsForeignToPage(): boolean {
  return useContext(ThreadScopeContext) !== null
}
