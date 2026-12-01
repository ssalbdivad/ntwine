import { readFileSync, realpathSync, statSync, type Stats } from "node:fs"

import { join, resolve } from "node:path"
import { randomBytes, randomUUID } from "node:crypto"
import { z } from "zod"
import { query, mutation } from "@ntwine/rpc/server"
import {
  BoardSnapshot,
  terminalOutcome,
  DispatchInput,
  SetThreadDeadlineInput,
  SetRunningDeadlinesInput,
  SetRunningDeadlinesResult,
  OwnDeadlineInput,
  OwnDeadlineResult,
  ThreadDeadlineView,
  DEADLINE_MAX_MS,
  DEADLINE_MIN_MS,
  childDeadlineMs,
  parseDeadlineInput,
  FollowUpInput,
  questionAnswerMessage,
  withAnswersNote,
  type QuestionAnswer,
  UnqueueFollowUpInput,
  DismissFailedFollowUpInput,
  DismissFailedFollowUpResult,
  UnqueueFollowUpResult,
  DeliverQueuedNowInput,
  CompactThreadInput,
  DeliverQueuedNowResult,
  SetThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptResult,
  GetOwnThreadRecurringPromptInput,
  OwnThreadRecurringPromptResult,
  SetOwnThreadStopHookInput,
  SetOwnThreadHeartbeatInput,
  SetOwnThreadTimerInput,
  SetOwnThreadTimerResult,
  CancelOwnThreadTimerInput,
  CancelOwnThreadTimerResult,
  ListOwnThreadTimersInput,
  ListOwnThreadActivityInput,
  OwnThreadActivityResult,
  UpsertOwnLinkInput,
  UpsertOwnLinkResult,
  DropOwnLinkInput,
  DropOwnLinkResult,
  OwnThreadTimersResult,
  TIMER_MAX_ARMED,
  type ThreadTimerView,
  SetThreadPinnedInput,
  SetThreadSnoozeInput,
  GithubStatus,
  GithubRefPreviewInput,
  GithubRefPreviewResult,
  Settings,
  StartHeldThreadInput,
  UpdateHeldPromptInput,
  CreateHeldThreadInput,
  TranscriptMessage,
  WorkflowAgentView,
  TranscriptPage,
  TranscriptEarlierInput,
  ClaudeModel,
  CodexModel,
  QuotaSnapshot,
  QuotaProvider,
  AuthSnapshot,
  AccountLogoutInput,
  AccountLogoutResult,
  StartTerminalInput,
  StartTerminalThreadInput,
  TerminalFolder,
  RunTerminalInput,
  TerminalInput,
  StartTerminalResult,
  ThreadWorkingDir,
  ThreadStats,
  BackgroundShellOutputInput,
  BackgroundShellOutputResult,
  RenameThreadInput,
  SetThreadPermissionInput,
  SetThreadPermissionResult,
  ThreadProfileOptionsInput,
  ThreadProfileOptionsResult,
  ThreadSkillsInput,
  UserCommandsResult,
  SaveUserCommandInput,
  DeleteUserCommandInput,
  ThreadSkillsResult,
  type ThreadSkill,
  SetThreadProfileInput,
  SetThreadProfileResult,
  UpgradeThreadModelInput,
  UpgradeThreadModelResult,
  DispatchPreferences,
  SetDispatchPreferenceInput,
  ListInteractionsInput,
  ListInteractionsResult,
  GetInteractionInput,
  GetInteractionResult,
  ResolveInteractionInput,
  ResolveInteractionResult,
  CancelInteractionInput,
  CancelInteractionResult,
  CompletionHold,
  type InteractionRecord,
  type ThreadView,
  ThreadSlug,
  splitFilePosition,
  isDirectSubAgent,
  DirectoryPickResult,
  ProjectAddResult,
  ProjectPickResult,
  ThreadLocation,
  parseAwaitingDurationRaw,
  AWAITING_FOR_MAX_MS,
  AddOwnPrWatchInput,
  AddOwnCommandWatchInput,
  AddOwnCommandWatchResult,
  DropOwnCommandWatchInput,
  DropOwnCommandWatchResult,
  ListOwnCommandWatchesInput,
  OwnCommandWatchesResult,
  type CommandWatchView,
  type CommandWatchRun,
  COMMAND_WATCH_EVERY_MIN_MS,
  COMMAND_WATCH_EVERY_MAX_MS,
  COMMAND_WATCH_FOR_MAX_MS,
  COMMAND_WATCH_MAX_ARMED,
  formatElapsed as formatCommandWatchDuration,
  AddOwnPrWatchResult,
  WatchDoneRefInput,
  WatchDoneRefResult,
  DropOwnPrWatchInput,
  DropOwnPrWatchResult,
  ListOwnPrWatchesInput,
  MarkOwnDoneInput,
  MarkOwnDoneResult,
  OwnPrWatchesResult,
  PR_WATCH_MAX_ARMED,
  PR_WATCH_DEFAULT_FOR_MS,
  PR_WATCH_FOR_MAX_MS,
  type PrWatchView,
  AddOwnWatchInput,
  AddOwnTerminalWatchInput,
  AddOwnTerminalWatchResult,
  DropOwnTerminalWatchInput,
  OwnTerminalInput,
  OwnTerminalResult,
  TerminalControlInput,
  terminalControlWakeMessage,
  OWN_TERMINAL_WATCH_ID_PREFIX,
  ExtendOwnShellInput,
  ExtendOwnShellResult,
  AddOwnWatchResult,
  AskInput,
  AskResult,
  UnaskInput,
  UnaskResult,
  AnswerQuestionsInput,
  AnswerQuestionsResult,
  DismissQuestionsInput,
  DismissQuestionsResult,
  HoldQuestionDefaultInput,
  HoldQuestionDefaultResult,
  ThreadSettledQuestionsResult,
  QuestionAnswerSchema,
  type SettledQuestionView,
  AskedQuestionSchema,
  askedQuestionFaults,
  secretAnswerText,
  type AskedQuestion,
  type RegisteredQuestionView,
  DropOwnWatchInput,
  DropOwnWatchResult,
  OWN_WATCH_MAX_ARMED,
  type OwnWatchView,
  humanGapNote,
  reactionsNote,
  verbosityNote,
  SetReactionInput,
  SetReactionResult,
  SetOwnReactionInput,
  SetOwnReactionResult,
  ListOwnReactionsInput,
  ListOwnReactionsResult,
  questionPassedOver,
  SetOwnThreadTitleInput,
  SetOwnThreadTitleResult,
  ReadThreadInput,
  ReadThreadResult,
  ResolveThreadInput,
  ResolveThreadResult,
  ControlThreadInput,
  ControlThreadResult,
  SubAgentDirectory,
  addressSegments,
  subAgentAddress,
  subAgentChain,
  threadHandle,
  subAgentHandle,
  MessageThreadInput,
  MessageThreadResult,
  AcpAgent,
  acpAgentIdFromModel,
  acpModelIdFromModel,
  acpModelPreset,
  AcpAgentModels,
  AcpAgentModelsInput,
  Backend,
  SpinoffInput,
  SpinoffResult,
  spinoffChildPrompt,
  spinoffContext,
  spinoffForkPrompt,
  spinoffNameSource,
  parseRecurringPrompt,
  isNtwineOwnTool,
  isWrittenReply,
  silentSignoffIndexes,
} from "@ntwine/shared"
import { type AppContext } from "./context.ts"
import { listAcpAgentsCached } from "./backend/acp-agents.ts"
import { releaseThreadSecrets, secretFilePath, serveSecret } from "./secret-files.ts"
import { grantMcpToProject, mcpGrantOf, mcpRequestQuestion, threadMcpGrants } from "./mcp-requests.ts"
import { requestableMcpServers, userScopeStdioServers } from "./backend/project-mcp-servers.ts"
import { resolveClaudeExecutableAbsolute } from "./backend/claude-broker-host.ts"
import { sessionTitleLocked } from "./storage.ts"
import { createThreadNamer, openThreadsElsewhere, projectTerminalNames, rowThreadName, threadNameProblem, type NamedThread, type ThreadNamer } from "./thread-names.ts"
import { formatCompletionHold, formatThreadInfo, formatThreadList, parseControlDurationMs, threadBandOf, type ThreadListEntry } from "./thread-control.ts"
import { handleOf, isReplyWaitFor, knownHandles, replyWaitOf, replyWaitPrompt, resolveSubAgent, resolveThreadHandle, subAgentAddresses, THREAD_MESSAGE_HOURLY_CAP, threadMessageBody } from "./thread-mentions.ts"
import { enqueueDeadlineNoticeWake, enqueueThreadMessageWake } from "./scheduler.ts"
import { deadlineNoticeMessage, deadlineSection, deadlineViewOf, rowDeadline } from "./deadline.ts"
import { editedFilesOf } from "./edited-files.ts"
import { mayHaveLiveBackgroundWork, needsFreshProcessForLimit } from "./backend/usage-limit.ts"
import { appServerTurnStalled, registeredDoneFence, resolveLiveWatchTarget, resolveRecurringPrompt } from "./board.ts"
import { runThreadUpdate } from "./ntwine.ts"
import { repairThreadFile } from "./repair.ts"
import { reopenArchivedThreadForFollowUp, resumeThread, wakeParkedThreadForFollowUp } from "./resume.ts"
import { pairedMachines } from "./peer-service.ts"
import { appendDelivery, beginDelivery, cancelDelivery, deliverOutstandingDeliveries, deliveryItem, dismissFailedDelivery, dropHeldDelivery, heldDeliveries, holdDelivery, parseDeliveryLedger, recordDeliveryFailure, retireOutstandingDeliveries, type DeliveryState } from "./delivery-ledger.ts"
import { noteSubAgentsEndedByInterrupt, runningSubAgentsOf } from "./interrupt-ended.ts"
import {
  readEarlierThreadTranscriptPage,
  readLatestThreadTranscriptPage,
  readTranscript,
  readTranscriptFile,
  readCodexTranscriptFile,
  readThreadTranscript,
  projectTranscriptPageAgentLifecycles,
  threadTranscriptSource,
} from "./transcript.ts"
import { readThreadStats, unrecordedStats } from "./thread-stats.ts"
import { readAgyTranscriptFile } from "./backend/agy-transcript.ts"
import { isAgySwarmMemberId } from "./agy-swarm.ts"

// A sub-agent's "output file" is a transcript in its OWN runtime's schema: a codex child's is a codex
// rollout, an agy swarm member's is agy's own transcript.jsonl, and anything else is Claude JSONL.
function subAgentReader(format: "codex" | "agy" | undefined): (path: string) => TranscriptMessage[] {
  return format === "codex" ? readCodexTranscriptFile : format === "agy" ? readAgyTranscriptFile : readTranscriptFile
}
import { terminalControllerOf, terminalNotesOf, terminalThreadView } from "./thread-terminals.ts"
import { liftCheckout, resolveThreadWorkingDir, subAgentFolders, terminalFolder, terminalFolders } from "./thread-cwd.ts"
import { isDirectory } from "./path-probe.ts"
import { reviewTargetOf } from "./review-target.ts"
import { openExternalUrl } from "./open-external.ts"
import { editorKindsForOpener, folderEditor, mainCheckoutCopy, openLocalFile, openLocalFolder, readLocalMarkdown, resolveLocalFileAt, resolveOpenableFile, readLocalTextFile } from "./local-file.ts"
import { openableFileRoots, workDirOf } from "./project.ts"
import { projectsNamedIn, resolveSpawnProject, spawnProjectList, type SpawnProject } from "./spawn-project.ts"
import { dispatchCaller } from "./dispatch-caller.ts"
import { spawnModelFor } from "./spawn-model.ts"
import { resolveThreadLink, threadLinkView } from "./thread-links.ts"
import { humanMessageText, isHumanMessage, reactionExcerpt, reactionLine, threadReactionViews } from "./thread-reactions.ts"
import { ghInstalled, ghAuthed, ghRepo, gitGithubRemote } from "./github.ts"
import { createGithubHovercardService } from "./github-hovercard.ts"
import { resolveLegacyThreadFile, loadWorkerPrompt, workerCapabilities, scratchpadOrientation, ntwineConfigBlock, coldResumePermission, workerDispatchPermission, scratchDirRelPath, workerScratchPath } from "./dispatch.ts"
import { verbosityPromptBlock } from "./workerPrompt.ts"
import { backgroundOpStoppable, claudeShellLabel, noticeClaudeShellStopped, stopBackgroundShell } from "./shell-stop.ts"
import { liveShellBudget, SHELL_BUDGET_MAX_MS } from "./shell-budget.ts"
import { readCodexModels } from "./backend/codex-models.ts"
import { peekClaudeModels, readClaudeModels } from "./backend/claude-models.ts"
import { claudeModelStanding, claudeModelUpgradeBlock, claudeModelUpgradeDue, claudeModelUpgradeRefusal, claudeUpgradeCandidate, SERVER_STARTED_AT_MS } from "./backend/claude-model-upgrade.ts"
import { log as ntwineLog } from "./logging.ts"
import { expiredDoneThreads } from "./thread-retention.ts"
import type { FolderInUse } from "./worktree-sweep.ts"
import { readProjectInstructions, writeProjectInstructions } from "./project-instructions.ts"
import { audited, currentRequestOrigin, textDigest, type AuditAction, type AuditFields } from "./audit.ts"
import {
  PeerIdInput,
  PeerListener,
  PeerListenerInput,
  PeerPairCode,
  PeerPairJoinInput,
  PeerPingResult,
  PeerSetAddressInput,
  PeerSetSyncInput,
  PeersState,
  PeerSyncNowInput,
  PeerSyncStatus,
  PeerView,
  peersAvailableNote,
  ThreadHandoffInput,
  ThreadHandoffPreview,
  ThreadHandoffPreviewInput,
  ThreadHandoffResult,
  ThreadMoveInput,
  ThreadMovePreview,
  ThreadMoveResult,
  ThreadMoveSlugInput,
} from "@ntwine/shared"
import { markMoveNoteTold, movedAwayBlock, takePendingMoveArrivalNote, untoldMoveNote } from "./thread-move.ts"
import { codexSandbox } from "./backend/codex.ts"
import type { CodexSandboxMode } from "./backend/codex-app-server.ts"
import { readQuota } from "./quota.ts"
import { readAuthSnapshot } from "./backend/auth-status.ts"
import { liveThreadsForBackend, runProviderLogout } from "./backend/account-actions.ts"
import type { BackendKind } from "./backend/types.ts"
import { threadProfileOptions, validateThreadProfile } from "./backend/thread-profiles.ts"
import { parsePrRef, readGithubIssueStatusBook, readGithubStatusBook, GITHUB_ISSUE_STATUS_SETTING, GITHUB_STATUS_SETTING } from "./awaiting.ts"
import { isBrokerClaudeRow, isHeldRow, isScheduleHeldRow, TODO_HOLDER, type CommandWatchRow, type RecurringWrite, type SessionRow, type Storage, type SubAgentSteerRow, type ThreadQuestionRow } from "./storage.ts"
import { COMMAND_WATCH_FALLBACK } from "./command-watch.ts"
import { createHeldThreadStarter, type HeldStartProfile } from "./held-start.ts"
import { scheduleProcedures } from "./schedule-router.ts"
import { parseSignalFence, unwrapShellCommand, type SessionTelemetry } from "./tailer.ts"
import { postToAgentInbox, setChildDeadline, workflowSessionDir } from "./agent-inbox.ts"
import { backgroundShellLineCount, readBackgroundShellOutput } from "./background-shell-output.ts"
import { projectRetiredBackgroundOps, retiredOpsFor } from "./transcript.ts"
import { clearProjectIcon, customIconPath, findById, forgetProject, listProjects, moveProjectDirectory, projectIconStatus, renameProject, resolveProjectIcon, setProjectIcon, type RegistryEntry } from "./project-registry.ts"
import { HOME_WORKSPACE_NAME, isHomeWorkspace, listWorkspaces, reorderWorkspaces } from "./home-workspace.ts"
import { basename, dirname, isAbsolute, relative } from "node:path"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { ProjectCard, ProjectQueue, ProjectRailCounts, ProjectsDoneInput, ProjectsDonePage, ThreadSearchEntry, ThreadsSearchInput, isActivelyRunning, isIndefiniteSnooze, SNOOZE_INDEFINITE, type ProjectThreadEntry, activeBandThread, agentParked, boardAskThread, PROJECT_ICON_EXTENSIONS, PROJECT_ICON_MAX_BASE64_CHARS, queuedThread, ThreadHandoff, BURIED_ANSWERS_HEADER, awaitingNeedsInput, parseParkWake, sectionOf, workingThread } from "@ntwine/shared"
import { EditorComposeInputSchema, EditorReviewTargetSchema, EditorSnapshotSchema, type EditorKind, type EditorReviewTarget, type EditorStateCheckout, type FilePosition } from "@ntwine/shared"
import { imageDimensions } from "./image-header.ts"
import { homedir } from "node:os"
import { chosenProjectRoot, ensureProjectIdFile, existingProjectId, isHomeDirectory, writeProjectIdFile } from "./project-root.ts"
import { resolveProjectLabel } from "./project-identity.ts"
import { findByPath, readRegistry, registerProject } from "./project-registry.ts"
import { detectProjectIcon } from "./project-icon.ts"
import { pickDirectory, pickImageFile, warmDirectoryPicker, warmImagePicker } from "./directory-picker.ts"
import { completePath } from "./path-complete.ts"
import Database from "./sqlite.ts"
import { projectStateDir } from "./ntwine-paths.ts"
import { deleteUserCommand, ntwineCommandsDir, listUserCommands, saveUserCommand } from "./user-commands.ts"

const SlugInput = z.object({ slug: ThreadSlug }).strict()

export function hasUnresolvedBackgroundOps(thread: {
  subAgents: readonly { state: string; depth?: number }[]
  bgShells: readonly { state: string }[]
}): boolean {
  // Direct children only — a descendant row is surfaced for rendering and never moves thread state
  // (see isDirectSubAgent). Its ancestor's row already represents the same unresolved work.
  return thread.subAgents.some((op) => isDirectSubAgent(op) && (op.state === "running" || op.state === "stale")) ||
    thread.bgShells.some((op) => op.state === "running" || op.state === "stale")
}

export function hasPendingPermissionChange(row: { permission_pending?: unknown } | undefined): boolean {
  return row?.permission_pending !== null && row?.permission_pending !== undefined
}

interface RegisteredRuntimeTerminator {
  killSession(slug: string): void
  isLive(slug: string): boolean
}

// The terminator completeThread runs on, and today it answers nothing. Every live row is headless and
// is handled by the codex/claude branches in stopThreadRuntime; a pre-cutover row's worker is long gone,
// so there is nothing left here to probe or to stop, and every lookup is simply absent.
//
// It stays a seam rather than an inlined `false` because of what it used to carry and because the
// invariant that shape defended still binds. Liveness was once a per-request probe of an external
// process table, and the naive form — one uncached exec before AND after the kill — is exactly what
// starved the event loop and pushed Mark-as-done latency to seconds while an agent streamed (see the
// liveness cache in `tmux.ts`, deleted 2026-08-02 in 05996657). The fix was to trust a BATCHED cache
// (one query answered every session) for a "live" verdict — the common resting-shell path — and to
// CONFIRM a "dead" one with a single fresh uncached check, because that cache latched an all-dead map
// for its 900ms TTL after a transient throw and archiving a still-live worker without stopping it would
// orphan it. So live→fast, dead→verified; killSession invalidated the cache so the post-kill re-check
// read fresh too. What survives all of it is the rule the branches below still keep: prove the runtime
// stopped before recording Done.
const cachedLivenessTerminator: RegisteredRuntimeTerminator = {
  killSession: () => {},
  isLive: () => false,
}

// The other terminator. An app-server Codex thread has NO runtime of its own to kill: its worker is a
// TURN running inside the shared codex app-server, which now lives in a DETACHED daemon that
// deliberately outlives the ntwine runtime. Routed through the registered-runtime terminator it reaches
// stopRegisteredRuntime, kills a session that never existed, and reports "stopped" —
// while the turn keeps running, burning tokens and touching the repo with no ntwine-side owner and no UI
// trace. Before the daemon worked this was masked, because the app-server died with the runtime.
// `turn/interrupt` over the bridge is the only thing that actually stops it. (Subset of
// CodexAppServerBridge so the router does not depend on the whole bridge and a test can substitute a
// stub.)
export interface CodexTurnTerminator {
  turnLiveness(threadSlug: string, sessionId: string): { bridgeTurn: boolean } | undefined
  interruptTurn(threadSlug: string, sessionId: string): Promise<{ interrupted: boolean }>
}

// The ACP bridge's slice of the same contract: a turn is live only while its `session/prompt` is in
// flight, and interruptTurn resolves once that prompt has returned (or the child was killed).
export interface AcpTurnTerminator {
  turnLiveness(threadSlug: string, sessionId: string): { turnActive: boolean } | undefined
  interruptTurn(threadSlug: string, sessionId: string): Promise<{ interrupted: boolean }>
  /** End the agent itself — its daemon outlives ntwine (acp-host.ts), so a stop that only cancelled
   *  the turn would leave the agent running for nobody. */
  releaseSession(threadSlug: string, sessionId: string, reason: "session-replaced" | "session-deleted"): void
  /** Whether an agent process exists for this session at all — attached or not, mid-turn or idle. The
   *  Claude broker's `isDaemonAlive` twin: an idle daemon is still a live worker to end. */
  isAgentAlive(threadSlug: string, sessionId: string): boolean
}

// Which rows the bridge owns. A LEGACY Codex row — dispatched pre-cutover, `codex_runtime` NULL,
// migrated only when a follow-up first touches it (see followUp) — was never an app-server thread, so it
// keeps the registered-runtime terminator, which finds nothing to stop because that row's pre-cutover
// worker is long gone. This is deliberately the OPPOSITE test from setThreadPermission /
// setThreadProfile: those branch on the BACKEND alone because the controller they avoided was Claude-only
// and would have parsed a legacy Codex TUI as a Claude composer, so a legacy row must not reach it. Here
// the legacy path is CORRECT for a legacy row and wrong only for a migrated app-server one, so the
// runtime column — the thing that actually says where the worker lives — is the right discriminator.
export function isAppServerCodexRow(row: Pick<SessionRow, "backend" | "codex_runtime">): boolean {
  return row.backend === "codex" && row.codex_runtime === "app-server"
}

// The Claude twin of the codex turn terminator. A broker-backed Claude row also has NO runtime of its
// own to kill: its worker is a Claude session owned by a DETACHED daemon that outlives ntwine. Routed
// through the registered-runtime terminator it would reach stopRegisteredRuntime, kill
// a session that never existed, and report "stopped" while the ownerless daemon keeps running — the same
// phantom-stop the codex terminator exists to prevent. releaseSession SIGTERMs the daemon by record
// (even when this ntwine process holds no live socket, e.g. after a restart); isDaemonAlive reports
// whether one was there to stop. (Subset of ClaudeAgentBrokerBridge so the router needn't depend on the
// whole bridge.)
export interface ClaudeBrokerTerminator {
  isDaemonAlive(sessionId: string): boolean
  releaseSession(threadSlug: string, sessionId: string, reason: "session-replaced" | "session-deleted"): boolean
}


// The bridge is already the board's authority on whether a codex turn is live (context.ts wires
// turnLiveness into createBoard for exactly that reason); make it the termination authority too, so the
// two can never disagree. `bridgeTurn` false means there is nothing to interrupt — a resting codex thread
// then costs no bridge round-trip and never spawns an app-server just to be told "nothing to stop".
export function appServerCodexTurnLive(
  codex: CodexTurnTerminator | undefined,
  row: Pick<SessionRow, "slug" | "session_id">,
): boolean {
  return codex?.turnLiveness(row.slug, row.session_id)?.bridgeTurn === true
}

// THE seam every "stop this thread's worker" verb goes through, so a new verb cannot silently
// reacquire the hole this closed: a stop that only knew how to kill a REGISTERED runtime, and so
// reported success for a headless row whose daemon it never touched. Returns "stopped" only for a
// termination that actually landed; an interrupt that could not be delivered THROWS rather than
// degrading to "stopped", because the caller's next act is to record the worker as exited/done and that
// record must not outrun the truth.
export async function stopThreadRuntime(
  row: SessionRow,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
): Promise<"absent" | "stopped"> {
  if (row.backend === "acp") {
    // The bridge answers both questions: is a turn running, and stop it (session/cancel, then wait for
    // the prompt to return). Then END the agent: it lives in a detached daemon that would otherwise sit
    // idle for hours after the thread is put away. A resting thread with no daemon costs nothing here.
    if (!acp) return "absent"
    const alive = acp.isAgentAlive(row.slug, row.session_id)
    const turnActive = acp.turnLiveness(row.slug, row.session_id)?.turnActive === true
    if (turnActive) await acp.interruptTurn(row.slug, row.session_id)
    acp.releaseSession(row.slug, row.session_id, "session-deleted")
    return alive ? "stopped" : "absent"
  }
  if (isAppServerCodexRow(row)) {
    if (!appServerCodexTurnLive(codex, row)) return "absent"
    if (!codex) throw new Error("The Codex app-server is unavailable; nothing was stopped")
    // interruptTurn resolves only once the turn is proved retired (see its contract), so by the time
    // this returns the caller may record the stop without racing the turn's own ending.
    return (await codex.interruptTurn(row.slug, row.session_id)).interrupted ? "stopped" : "absent"
  }
  if (isBrokerClaudeRow(row)) {
    if (!claudeBroker) throw new Error("The Claude session broker is unavailable; nothing was stopped")
    // Kill the ownerless daemon. Unlike a codex turn-interrupt (session survives), a broker daemon owns
    // exactly ONE session, so this terminates the worker outright — the same all-or-nothing stop a Claude
    // worker has always had, where ending the process ends the session with it. isDaemonAlive is read
    // FIRST so we report "absent" for an already-dead one.
    const wasAlive = claudeBroker.isDaemonAlive(row.session_id)
    claudeBroker.releaseSession(row.slug, row.session_id, "session-deleted")
    return wasAlive ? "stopped" : "absent"
  }
  return stopRegisteredRuntime(row, runtime)
}

// A pre-cutover row: its worker is long gone and the terminator it reaches answers nothing (see
// cachedLivenessTerminator), so this only keeps the seam a test can substitute.
function stopRegisteredRuntime(
  row: Pick<SessionRow, "slug">,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
): "absent" | "stopped" {
  runtime.killSession(row.slug)
  return "stopped"
}

// Whether `row` is still the registry's row for its slug — the same session at the same runtime
// generation. A destructive verb acting on a stale read (a resume or a replacement landed since) must
// refuse before it stops anything, rather than stop the worker that now owns the slug.
function isCurrentRow(
  storage: Pick<Storage, "getSession">,
  row: Pick<SessionRow, "slug" | "session_id" | "runtime_generation">,
): boolean {
  const current = storage.getSession(row.slug)
  return current !== undefined && current.session_id === row.session_id &&
    (current.runtime_generation ?? 0) === (row.runtime_generation ?? 0)
}

export async function stopRuntimeBySlug(
  storage: Pick<Storage, "getSession">,
  slug: string,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
): Promise<{ outcome: "absent" | "stopped"; row?: SessionRow }> {
  const row = storage.getSession(slug)
  if (row) return { outcome: await stopThreadRuntime(row, runtime, codex, claudeBroker, acp), row }
  // A rowless thread name has no durable owner identity. Even a DB lock cannot make a detached worker
  // crash-safe after this process dies, so never issue a reusable-name kill without a row.
  throw new Error("No registered runtime identity is available; nothing was stopped")
}

// A live provider shell is deliberately not synonymous with a live *turn*. Providers keep their
// session resident at an idle prompt so a later steer can reuse it. Marking that resting shell
// done is safe to perform immediately (and must still terminate it so it is not orphaned). We ask
// only when the server can see work still being executed. Missing telemetry is intentionally
// conservative: a live, unobservable runtime may still be in the middle of a turn.
// The evidence itself, not just the verdict: the dialog has to be able to say WHICH work it refused
// to kill silently. Returns undefined when the completion may proceed immediately.
export function completionConfirmationHold(telemetry: SessionTelemetry | undefined): CompletionHold | undefined {
  const empty = { turnInFlight: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
  if (!telemetry) return { ...empty, unobservable: true }

  // These are paused waiting for a person, not churning. They are safe to stop as part of an
  // immediate Done transition; neither is evidence of an executing model/tool turn.
  if (telemetry.permPrompt || telemetry.pendingAsk) return undefined

  // Only ACTIVELY-running work holds Done back. A `stale` sub-agent — its completion signal lost AND its
  // transcript silent 15 min past its last write, or past the deadline of a Bash wait it declared
  // (tailer `quietPastWindow`) — is far closer to finished/dead than to working, and counting it here
  // contradicted the queue:
  // hasLiveBackgroundWork (board.ts) holds a thread out of the queue on `running` ONLY, so a stale-only
  // parent read as at-rest in the rail yet Mark-as-done warned it was busy. The two must agree, so match
  // it — running only. (The parenthetical here read "bgShells have no stale state; this narrows
  // sub-agents, leaves shells unchanged" until 2026-08-27, and both halves have been false since
  // `shellIsGone` landed: BgShellView.state is `running | stale`, so this filter drops a stale SHELL
  // too — which is the behaviour that agrees with the queue, and the reason to say so accurately.
  // `isDirectSubAgent` reads `depth ?? 1`, and a shell carries no depth, so it passes that half
  // untouched — the narrowing a shell actually gets is the state check alone.)
  // The real orphan case that used to strand stale rows here now retires at its `stopped` recovery
  // notification (see trackCompletions), so those never reach this filter at all.
  // DIRECT children only, for the same reason hasLiveBackgroundWork reads only those: the two must
  // agree, and a descendant (a sub-agent's own sub-agent) is surfaced for RENDERING. A running
  // descendant always sits under a running-or-rested direct child, so the work it represents is
  // already held by that child's row.
  // A type guard, so the filtered lists carry "running" into holdOps below rather than the wider view
  // union (a sub-agent can also read `rested` — its run over, its own fan-out still going — which is not
  // work this hold may claim is running).
  const busy = <T extends { state: string; depth?: number }>(op: T): op is T & { state: "running" } =>
    op.state === "running" && isDirectSubAgent(op)
  const subAgents = telemetry.subAgents.filter(busy)
  // A worker that SIGNED OFF DONE has already said its shells are not work: the contract tells it to fence
  // done over a watcher or dev server it has moved on from, and name it in the body. Asking again made
  // Done a two-step for exactly the threads that are finished — and a dialog left unconfirmed meant the
  // thread was never archived, so when the shell ended (another agent killed a hung test run, 2026-09-30)
  // the worker woke and its card came back to the queue the human had cleared it from. The shell goes
  // down with the daemon. Sub-agents and an executing turn still ask; the human's own terminals too.
  const bgShells = telemetry.lastFence?.kind === "done" ? [] : telemetry.bgShells.filter(busy)
  const turnInFlight = telemetry.turn === "in-flight"
  if (!turnInFlight && subAgents.length === 0 && bgShells.length === 0) return undefined
  return {
    turnInFlight,
    unobservable: false,
    subAgents: holdOps(subAgents),
    subAgentCount: subAgents.length,
    bgShells: holdOps(bgShells),
    bgShellCount: bgShells.length,
  }
}

// A MESSAGE THE WORKER HAS NOT READ YET holds Done back exactly as a running turn does, because it is one
// that has not shown up on disk. The telemetry above is the tailer's fold of the transcript, and a
// follow-up into a rested thread is invisible to it until the CLI writes the user record and the next
// tick folds it: ~1.7s on a cold resume of a large session, plus up to a tick. Inside that window the
// thread read as resting, so Mark as done ended the session with no dialog, and the message reached the
// transcript with nothing ever answering it. Observed twice on @precompile-design (arktype, 2026-10-16
// 21:53Z and 2026-10-18 13:19Z): a phone send, then ~2.6s later the server itself killed the freshly
// cold-resumed daemon `session-deleted` before its first token, with no stop verb in the audit log. A
// completion is the one human verb that reaches that kill without asking, and the phone bar's Done takes
// the Send button's place the moment the box empties. The thread then sat idle until the operator's next message, whose arrival made Claude Code
// write a `<synthetic>` "No response requested." in place of the reply that never ran.
//
// The delivery ledger is the server's own record of that window: router.followUp writes the entry before
// it hands the words over, and the tailer retires it in the SAME fold that moves `turn` to in-flight
// (delivery-ledger.ts ageDeliveries / correlateDeliveryRecord), so between them there is no gap. The
// states are the hibernation sweep's undelivered-input set plus `delivered` — a send into a rested thread
// opens `delivered` because it starts the next turn, and that turn is the one Done would kill. `failed`,
// `cancelled` and `held` are not in any process: ending the session loses none of them.
const UNREAD_SEND_STATES: ReadonlySet<DeliveryState> = new Set(["sending", "pending", "enqueued", "delivered", "unconfirmed"])
export function withUnreadSendHold(
  hold: CompletionHold | undefined,
  row: Pick<SessionRow, "delivery_ledger">,
): CompletionHold | undefined {
  if (!parseDeliveryLedger(row.delivery_ledger).some((item) => UNREAD_SEND_STATES.has(item.state))) return hold
  const base = hold ?? { turnInFlight: false, unobservable: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
  return { ...base, turnInFlight: true, unreadMessage: true }
}

// Worker-authored labels, so cap both the list and each string before they cross the wire — the same
// defensive discipline every other foreign-payload surface here follows. The untruncated counts ride
// alongside (see CompletionHold), so a capped list is reported as "+N more", never silently shortened.
/** How long a worker's `terminal start` waits for the command to die before answering (ownTerminal). */
const TERMINAL_START_SETTLE_MS = 1_500
const HOLD_OPS_MAX = 8
const HOLD_LABEL_MAX = 100
function holdOps(ops: readonly { label: string; state: "running" | "stale" }[]): CompletionHold["subAgents"] {
  return ops.slice(0, HOLD_OPS_MAX).map((op) => ({
    label: op.label.trim().slice(0, HOLD_LABEL_MAX) || "(unnamed)",
    state: op.state,
  }))
}

export function completionNeedsConfirmation(telemetry: SessionTelemetry | undefined): boolean {
  return !!completionConfirmationHold(telemetry)
}

// The other half of the live guard above. A worker that is DEAD but whose recorded turn never ended was
// CUT OFF — a reboot, a SIGTERM, a crash mid-tool-call — and its thread reads exactly like the executing
// one: the same half-finished transcript, the same trailing tool call. `live` is false there, so the
// live hold was never consulted and Mark-as-done archived it in ONE click with no dialog: the queue's
// Stalled card, whose verb is Retry, became a ✓ Done row. Observed 2026-09-03: a reboot cut eight nub
// workers off mid-turn and one was filed under Done with its last Bash call still open (maintainer:
// "a lot of cancelled sessions got incorrectly marked as Done").
//
// The hold says only that the turn never finished. It names no ops, because a dead daemon's children
// cannot be running and listing them as such would be a lie; and nothing is terminated on this path,
// because there is nothing left to terminate — `terminateLive` is simply the human's confirmation, the
// same word it is for the live case. `turn` is the transcript's own reading (computeTurn): a tool call
// with no result, or a user record nothing answered, stays in-flight indefinitely — which is exactly the
// evidence that the worker did not finish. A dead worker at REST (end_turn) holds nothing and archives
// as before.
export function cutOffHold(telemetry: SessionTelemetry | undefined): CompletionHold | undefined {
  if (telemetry?.turn !== "in-flight") return undefined
  return { turnInFlight: true, cutOff: true, unobservable: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
}

// A completion is intentionally stronger than an archive toggle. It first establishes whether the
// *registered* runtime is still executing, and it only records Done after any necessary termination
// has been proved. A live resting shell is stopped and archived in one click; an executing or
// unobservable runtime requires explicit confirmation.
/** The live TERMINAL THREADS a thread started, as its completion sees them (thread-terminals.ts), and how
 *  to stop the ones the human ticked. Marking the thread done no longer stops them by itself: a dev server
 *  is meant to outlive the effort that started it (plans/terminal-threads.md § Lifecycle). */
export interface CompletionTerminals {
  live: readonly { id: string; command: string; shell?: boolean; startedBy?: string }[]
  /** The terminals the human ticked in the dialog — stopped before Done is recorded. */
  stop: () => Promise<void>
}

// Fold a thread's live terminals into a hold the agent's own state already raised, so that dialog can list
// them with a stop checkbox each, unticked. They never raise it on their own: Done detaches them, and they
// keep running on their own rows (maintainer 2026-10-15: a dev server "should just detach from the thread
// once I mark it as done").
function withTerminalHold(hold: CompletionHold | undefined, terminals: CompletionTerminals["live"]): CompletionHold | undefined {
  if (terminals.length === 0 || !hold) return hold
  const base: CompletionHold = hold ?? { turnInFlight: false, unobservable: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
  return {
    ...base,
    // Every one, not holdOps' first few: each is a checkbox, and a box the dialog cannot show cannot be ticked.
    terminals: terminals.map((terminal) => ({
      id: terminal.id,
      label: terminal.shell ? `${terminal.command} (shell)` : terminal.command,
      state: "running" as const,
      owner: terminal.startedBy && terminal.startedBy !== "human" ? "agent" as const : "human" as const,
    })),
    terminalCount: terminals.length,
  }
}

export async function completeRegisteredThread(
  storage: Pick<Storage, "getSession" | "completeIfCurrent">,
  row: SessionRow,
  terminateLive: boolean,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  telemetry?: SessionTelemetry,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
  terminals?: CompletionTerminals,
): Promise<{ needsConfirmation: boolean; hold?: CompletionHold }> {
  if (!isCurrentRow(storage, row)) {
    throw new Error("This thread resumed or was replaced while it was being completed; nothing was changed")
  }
  // An app-server Codex row is never "live" to the registered-runtime probe — it has no runtime of its
  // own — so asking that probe made Mark-as-done on a RUNNING codex thread archive it silently: no
  // confirmation dialog (live was false, so the hold was never computed) and no termination. The bridge
  // answers for it instead, which restores BOTH halves: an executing turn now earns the same "End this
  // session?" confirmation a Claude shell does, and confirming it actually interrupts the turn.
  const appServerCodex = isAppServerCodexRow(row)
  const brokerClaude = isBrokerClaudeRow(row)
  // A broker Claude row is "live" iff its ownerless daemon is running — never a registered runtime.
  // Without this, Mark-as-done on a running broker thread would archive it silently (live=false → no
  // confirmation, no termination) and orphan the daemon, the exact codex bug this branch mirrors.
  // A pre-cutover row has no transport left, so it can never be live; every current row is one of the
  // two headless kinds above.
  // An ACP row is live while its prompt is in flight — the bridge's own reading, same as codex.
  const live = brokerClaude
    ? (claudeBroker?.isDaemonAlive(row.session_id) ?? false)
    : appServerCodex
    ? appServerCodexTurnLive(codex, row)
    // An ACP row is live while its agent's daemon exists — idle or mid-turn — exactly as a broker Claude
    // row is. Reading only the TURN here left Mark as done on an idle ACP thread skipping the stop, so
    // the daemon and its agent outlived the archived thread (found on the promoted-artifact run,
    // 2026-09-24: two `opencode acp` processes still up after both threads were marked done).
    : row.backend === "acp"
    ? (acp?.isAgentAlive(row.slug, row.session_id) ?? false)
    : false

  // A live runtime is asked about when it is still working; a dead one when it never finished. The
  // human's confirmation (`terminateLive`) clears both.
  // Running TERMINALS ride along on that dialog when it is raised, and are never a reason to raise it.
  const hold = terminateLive
    ? undefined
    : withTerminalHold(live ? withUnreadSendHold(completionConfirmationHold(telemetry), row) : cutOffHold(telemetry), terminals?.live ?? [])
  if (hold) return { needsConfirmation: true, hold }
  if (live) {
    // Ordering, both paths: TERMINATE FIRST, record Done only after. A stop that throws must leave the
    // row exactly as it was — an archived row whose worker is still running is the failure this whole
    // change exists to remove, and for codex it is unrecoverable from the UI (the daemon outlives us
    // and an archived thread has no card left to act on).
    await stopThreadRuntime(row, runtime, codex, claudeBroker, acp)
    // For a registered-runtime session this is the postcondition that turns an idempotent kill into a
    // safe completion operation. An app-server codex turn is verified by interruptTurn's own proof that
    // the turn retired, and a broker Claude session by releaseSession's SIGTERM-by-record (there is no
    // separate runtime left to re-probe).
    if (!appServerCodex && !brokerClaude && runtime.isLive(row.slug)) {
      throw new Error("The session could not be confirmed stopped; it was not marked done")
    }
  }

  // The terminals the human ticked go down before Done is recorded; the rest keep running, on their own rows.
  await terminals?.stop()
  const generation = row.runtime_generation ?? 0
  if (!storage.completeIfCurrent(row.slug, row.session_id, generation)) {
    throw new Error("This thread resumed or was replaced while it was being completed; the new worker was preserved")
  }
  return { needsConfirmation: false }
}

export async function stopAndForgetRegisteredRuntime(
  storage: Pick<Storage, "getSession" | "forgetSessionIfCurrent">,
  row: SessionRow,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
): Promise<SessionRow> {
  if (!isCurrentRow(storage, row)) {
    throw new Error("This thread changed while it was being dismissed; nothing was removed")
  }
  const expected = { sessionId: row.session_id, runtimeGeneration: row.runtime_generation ?? 0 }
  await stopThreadRuntime(row, runtime, codex, claudeBroker, acp)
  const forgotten = storage.forgetSessionIfCurrent(row.slug, expected)
  if (!forgotten) {
    throw new Error("This thread resumed or was replaced while it was being dismissed; the new worker was preserved")
  }
  return forgotten
}

/**
 * DELETE ONE THREAD — the one body behind the ⋯ menu's Delete, the Settings drawer's bulk delete and the
 * retention sweep (thread-retention.ts). Stops its worker if one is still running (the same stop Mark as
 * done performs), then drops every row ntwine keeps for it (storage `forgetOwnedRow`) and tombstones its
 * transcript so discovery cannot bring it back, stops its terminals, drops the tailer's state and removes
 * its scratch directory. Its slug and `@handle` are free the moment this returns: the next thread named
 * like it gets the bare slug, and a mention no longer finds it.
 *
 * The provider's own transcript is left where the provider wrote it — it belongs to Claude or Codex,
 * not to ntwine. The caller refreshes the board, so a bulk delete rebuilds it once.
 */
export async function deleteOwnedThread(
  ctx: Pick<AppContext, "storage" | "tailer" | "terminalRunner" | "project" | "codexAppServer" | "claudeBroker" | "acpBridge">,
  slug: string,
): Promise<boolean> {
  const row = ctx.storage.getSession(slug)
  if (!row) return false // already gone — idempotent
  const forgotten = await stopAndForgetRegisteredRuntime(ctx.storage, row, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, ctx.acpBridge)
  // The terminal threads it started are threads of their own, and stay (plans/terminal-threads.md).
  ctx.tailer.forget(slug)
  // The worker's notes (dispatch writeScratchDir): nothing can reach them once the thread is gone. The id
  // is checked before it is spliced into a path, as writeScratchDir checks it.
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(forgotten.session_id)) {
    try {
      rmSync(join(ctx.project.dir, scratchDirRelPath(forgotten.session_id)), { recursive: true, force: true })
    } catch {
      // A scratch directory that will not go is litter, not a failed delete.
    }
  }
  return true
}

/** Delete every done thread in one project nobody has interacted with for more than `days` days (thread-retention.ts picks
 *  them). Per-thread and forgiving: one that will not stop must not strand the rest. Returns how many went. */
export async function deleteExpiredDoneThreads(
  ctx: Pick<AppContext, "storage" | "tailer" | "terminalRunner" | "project" | "codexAppServer" | "claudeBroker" | "acpBridge" | "board">,
  days: number,
  now = Date.now(),
): Promise<number> {
  let deleted = 0
  for (const row of expiredDoneThreads(ctx.storage.allSessions(), days, now)) {
    try {
      if (await deleteOwnedThread(ctx, row.slug)) deleted++
    } catch (error) {
      ntwineLog.warn("thread-retention", `${ctx.project.name}: ${row.slug} was not deleted: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (deleted) ctx.board.refresh()
  return deleted
}

/**
 * Every folder a thread that is still open work in this project is working in — for the idle-worktree
 * sweep's in-use check (worktree-sweep.ts check 3). Open work is every thread but an unpinned Done one
 * at rest: Running, Queue, Pinned, Waiting and Snoozed, plus a Done thread whose worker is still finishing (which
 * the board files under Running). A thread with no section (an external session) counts too: it can
 * only keep a worktree.
 *
 * Each thread contributes the checkout its agent works in, read the way the terminal reads it (the
 * tailer's `workingDir`, else its transcript — router threadWorkingDir), its board `checkout`, its
 * background shells' folders and its recent sub-agents' folders. Over-reporting only keeps a worktree.
 */
export async function threadFoldersInUse(
  ctx: Pick<AppContext, "project" | "storage" | "tailer" | "board" | "backendFor" | "codexAppServer">,
): Promise<FolderInUse[]> {
  const workDir = workDirOf(ctx.project)
  const out: FolderInUse[] = []
  const snapshot = await ctx.board.snapshot()
  for (const t of snapshot.threads) {
    if (sectionOf(t) === "inactive" && !t.pinnedAt) continue
    const by = `${ctx.project.name}/${t.id}`
    const add = (dir: string | undefined) => {
      if (dir) out.push({ dir, by })
    }
    const folded = ctx.tailer.get(t.id)?.workingDir
    add(folded)
    add(t.checkout?.dir)
    for (const shell of t.bgShells ?? []) {
      add(shell.cwd)
      add(shell.checkout?.dir)
    }
    const row = ctx.storage.getSession(t.id)
    if (!row) continue
    try {
      const backend = row.backend === "codex" ? "codex" : row.backend === "acp" ? "acp" : "claude"
      const source = threadTranscriptSource(ctx.project, ctx.storage, t.id, ctx.backendFor)
      if (!folded) {
        add(
          resolveThreadWorkingDir({
            projectDir: workDir,
            backend,
            transcriptPath: source?.path,
            codexMessages: source && backend === "codex" ? () => readCodexTranscriptFile(source.path, source.nativeId) : undefined,
            sessionCwd: backend === "codex" ? ctx.codexAppServer?.binding(t.id, row.session_id)?.cwd : undefined,
          }).dir,
        )
      }
      if (source && backend === "claude") for (const folder of subAgentFolders(source.path, workDir)) add(folder.dir)
    } catch (error) {
      // An unreadable transcript is no reading; the project root, where every thread starts, is not a worktree.
      ntwineLog.debug("worktrees", `${ctx.project.name}/${t.id}: could not read its working folder: ${String(error)}`)
    }
  }
  return out
}

// The typed RPC surface. Every handler is thin: state mutations go through ntwine scripts
// (thread files) or a worker daemon's bridge (agents), then rebuild the board so a fresh snapshot fans
// out on SSE.
/**
 * Register a folder as a project: the one implementation behind both the picker and a typed path.
 *
 * Almost everything it does is what the CLI already does on every launch — mint or adopt
 * `.ntwine/.id`, write the index — and it dispatches nothing, which is what makes it a strictly
 * smaller authority than running `ntwine` in that directory. The one deliberate divergence is the
 * root: an explicit choice resolves through chosenProjectRoot, not the launcher's cwd walk-up.
 */
// A place in a file as `openLocalFile` takes it (shared file-position.ts): 1-based, whole numbers.
const FileLine = z.number().int().positive()

/** The position an `openLocalFile` call names, or none. A column or end with no line means nothing. */
function requestedPosition(input: { line?: number; column?: number; endLine?: number }): FilePosition | undefined {
  if (input.line === undefined) return undefined
  return {
    line: input.line,
    ...(input.column !== undefined ? { column: input.column } : {}),
    ...(input.endLine !== undefined && input.endLine > input.line ? { endLine: input.endLine } : {}),
  }
}

// The editor bridge's page-facing shapes (shared editor-protocol.ts). Output only — the server builds
// these values itself — and rpc-contract.ts pins each to the type contract.ts declares.
const EditorWindowSummaryOutput = z.object({ app: z.string(), kind: z.enum(["vscode", "cursor", "windsurf", "other"]), acceptsOpens: z.boolean(), reviews: z.literal(true).optional() })
const EditorComposeItemOutput = EditorComposeInputSchema.extend({ id: z.string(), app: z.string(), at: z.string() })
const EditorStateCheckoutOutput = z.object({ dir: z.string(), root: z.string(), kind: z.enum(["worktree", "folder"]) })
const EditorFrontOutput = z.object({
  app: z.string(),
  kind: z.enum(["vscode", "cursor", "windsurf", "other"]),
  path: z.string(),
  untitled: z.literal(true).optional(),
  dirty: z.literal(true).optional(),
  cursorLine: z.number(),
  selection: z.object({ startLine: z.number(), endLine: z.number() }).optional(),
  withheld: z.literal(true).optional(),
})
const EditorStateOutput = z.object({
  windows: z.array(z.object({
    app: z.string(),
    kind: z.enum(["vscode", "cursor", "windsurf", "other"]),
    focused: z.boolean(),
    focusedAgoMs: z.number().optional(),
    folders: z.array(z.string()),
    editor: EditorSnapshotSchema.omit({ t: true }).extend({ reportedAgoMs: z.number() }).optional(),
  })),
  connected: z.number(),
  checkout: EditorStateCheckoutOutput.optional(),
})

/**
 * A registry entry as the project list and the rail see it.
 *
 * One mapper for all four routes that return a card (`projectsList`, `projectAdd`, `projectPick`, and
 * both icon mutations): they went out of sync the moment the icon fields arrived, and a card whose
 * `iconVersion` is missing is a square that silently keeps showing the icon it just replaced.
 */
function projectCard(entry: RegistryEntry, stale: boolean): ProjectCard {
  return {
    id: entry.id,
    slug: entry.slug,
    name: entry.name ?? basename(entry.path) ?? entry.path,
    path: entry.path,
    lastOpenedAt: entry.lastOpenedAt,
    ...(entry.lastLaunchedAt ? { lastLaunchedAt: entry.lastLaunchedAt } : {}),
    stale,
    iconVersion: entry.iconScannedAt,
    // `iconScannedAt` alone cannot answer this: it is stamped whenever a scan RAN, found or not. See
    // ProjectCard.iconStatus for why the never-scanned case has to stay distinguishable.
    //
    // AND a miss is only `none` while the server would itself still trust it — from the CURRENT
    // scanner, and recent. The client suppresses the icon request for a `none`, and the server can only
    // rescan when a request arrives, so a `none` the server no longer trusts is a miss that is never
    // re-asked. Twice measured on the real registry: nub's `site/public/icon.svg` behind a
    // pre-versioning miss (2026-08-08), and three projects' new `logo.svg` behind a miss from that
    // morning (2026-10-11). `projectIconStatus` shares its predicate with the route's for that reason.
    // Home has no folder of its own to scan — it draws a house, and asking for its icon is a 404.
    iconStatus: isHomeWorkspace(entry.id) ? "none" : projectIconStatus(entry),
    iconIsCustom: entry.iconSource === "custom" ? true : undefined,
    ...(entry.backburner ? { backburner: true as const } : {}),
    ...(isHomeWorkspace(entry.id) ? { home: true as const } : {}),
  }
}

/** The nearest registered project strictly above `dir`, if any — the one the operator already calls it part of. */
function enclosingProject(dir: string, home: string): RegistryEntry | undefined {
  const canonical = canonicalDir(dir)
  let best: RegistryEntry | undefined
  for (const entry of readRegistry(home).projects) {
    if (isHomeWorkspace(entry.id)) continue
    const rel = relative(entry.path, canonical)
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue
    if (!best || entry.path.length > best.path.length) best = entry
  }
  return best
}

export function addProjectAtPath(
  input: string,
  home = homedir(),
  options: { exact?: boolean } = {},
): ProjectAddResult {
  const typed = input.trim()
  if (!typed) throw new Error("Enter a folder path.")
  // `~` is what a person types; it is not a path any filesystem call understands.
  const expanded = typed === "~" || typed.startsWith("~/") ? join(home, typed.slice(1)) : typed
  const absolute = resolve(expanded)
  let stats: Stats
  try {
    stats = statSync(absolute)
  } catch {
    throw new Error(`No folder at ${absolute}`)
  }
  if (!stats.isDirectory()) throw new Error(`That is a file, not a folder: ${absolute}`)
  // A folder INSIDE a checkout still adds the checkout, but an explicitly chosen folder is otherwise
  // the project itself — an adopted plain-directory ancestor does not capture it (chosenProjectRoot).
  const enclosing = chosenProjectRoot(absolute, home)
  // Never swap in the enclosing root WITHOUT SAYING SO: that reopened ~/app for a pick of ~/app/yes and
  // navigated to a board the operator already had, which read as the add silently failing (2026-09-28).
  // The page asks instead, and `exact` is its "add this folder on its own" answer.
  if (enclosing !== absolute && !options.exact) {
    // Name the PROJECT the folder already belongs to, not the nearest root: ~/app/action/yes sits under
    // ~/app/action's manifest, but the operator knows it as part of their `app` project, and "open
    // action" would add a project they never asked for. The nearest root is the fallback only when no
    // registered project encloses the folder at all.
    const project = enclosingProject(absolute, home)
    const root = project?.path ?? canonicalDir(enclosing)
    return {
      kind: "enclosed",
      path: canonicalDir(absolute),
      root,
      rootName: project?.name ?? basename(root),
      rootRegistered: project !== undefined || findByPath(root, home) !== undefined,
    }
  }
  const root = options.exact ? absolute : enclosing
  // Minting an id in $HOME writes a project into ~/.ntwine — ntwine's own state root — and every
  // unmarked directory under home then resolves to it. The launcher refuses this; so does the add-project dialog.
  if (isHomeDirectory(root, home)) throw new Error("The home folder cannot be a project — choose a folder inside it.")
  // SEEDED, exactly as the launcher seeds it: an established repository whose id lives only in
  // `git config ntwine.id` keeps that id, so adding it from the page finds its existing board instead
  // of minting a fresh one and orphaning every thread on it. NOT for a folder adopted inside another
  // root: `git config` there answers for the ENCLOSING repository, and seeding from it would hand the
  // subfolder the checkout's id — and with it, the checkout's board.
  const id = ensureProjectIdFile(root, home, root === enclosing ? existingProjectId(root) : undefined)
  const remoteOwner = resolveProjectLabel(root)?.split("/")[0]
  let registered = registerProject({ dir: root, id, remoteOwner }, home)
  if (registered.action === "duplicate") {
    // A copied checkout brought another project's `.ntwine/.id` with it; give it one of its own
    // rather than letting it adopt the original's threads.
    registered = registerProject({ dir: root, id: writeProjectIdFile(root, randomUUID()), remoteOwner }, home)
  }
  if (!registered.entry) throw new Error("Could not register that folder.")
  return { kind: "added", project: projectCard(registered.entry, false) }
}

function canonicalDir(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

/** The audit fields for a project the add or the pick registered: the card names the real root. */
function addedProject(card: ProjectCard): AuditFields {
  return { project: { id: card.id, dir: card.path } }
}

// …and for an add that can come back `enclosed` instead (addProjectAtPath): nothing was added then, and
// the record says so rather than naming a project.
function addedProjectResult(result: ProjectAddResult): AuditFields {
  return result.kind === "added" ? addedProject(result.project) : { detail: { outcome: result.kind } }
}

/**
 * Store an icon's BYTES for a project, whatever chose them.
 *
 * Shared by the browser file input (projectIconSet) and the native picker (projectIconPick) so the
 * validation cannot drift between the two ways in — the magic-byte check especially, which is what
 * keeps a file the browser will not render from becoming a permanently broken square.
 */
function storeProjectIcon(id: string, name: string, bytes: Buffer): ProjectCard {
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1]
  if (!extension || !(PROJECT_ICON_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new Error(`Choose a ${PROJECT_ICON_EXTENSIONS.join(", ")} image.`)
  }
  const entry = listProjects().find((project) => project.id === id)
  if (!entry) throw new Error("No such project.")
  if (bytes.length === 0) throw new Error("That file is empty.")
  const path = customIconPath(id, `.${extension}`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  if (!imageDimensions(path)) {
    rmSync(path, { force: true })
    throw new Error("That file does not look like an image ntwine can draw.")
  }
  // A previous upload in a DIFFERENT format would otherwise sit beside this one and win nothing, but
  // it would linger forever; the registry only ever points at the newest.
  for (const stale of PROJECT_ICON_EXTENSIONS) {
    const other = customIconPath(id, `.${stale}`)
    if (other !== path) rmSync(other, { force: true })
  }
  const updated = setProjectIcon(id, path)
  if (!updated) throw new Error("No such project.")
  return projectCard(updated, entry.stale)
}

/**
 * Where a project's icon picker opens, and what it asks. Shared by the pick and the build ahead of it,
 * because a panel built in any other directory is not the one the pick shows.
 */
function iconPicker(id: string): { startIn: string | undefined; prompt: string } {
  const entry = listProjects().find((project) => project.id === id)
  if (!entry) throw new Error("No such project.")
  // A directory that has since been moved or deleted is not a reason to refuse the dialog — it just
  // opens wherever the OS would have opened it anyway.
  return { startIn: entry.stale ? undefined : entry.path, prompt: `Choose an icon for ${entry.name ?? entry.slug}` }
}

/** The picked FILE's bytes, read from disk — the native picker hands back a path, not an upload. */
function setProjectIconFromFile(id: string, file: string): ProjectCard {
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch {
    throw new Error("That file could not be read.")
  }
  // The upload path's cap is in base64 CHARS; 4 of those encode 3 bytes, so the same ceiling in
  // raw bytes keeps the two entry points on one limit rather than two that drift.
  if (bytes.length > (PROJECT_ICON_MAX_BASE64_CHARS / 4) * 3) throw new Error("That image is too large.")
  return storeProjectIcon(id, file, bytes)
}

// MODULE level, not per-router: one ntwine serves N projects, each with its own router instance, and
// every cache key here is a fully-qualified `owner/repo#N` — so sharing the cache across tenants is
// both safe and the point (a monorepo's threads and a sibling project's threads referencing the same
// upstream issue pay for it once).
const githubHovercards = createGithubHovercardService()

function mergeSubAgentSteers(messages: TranscriptMessage[], steers: SubAgentSteerRow[]): TranscriptMessage[] {
  if (!steers.length) return messages
  const merged = [...messages]
  for (const steer of steers) {
    const at = new Date(steer.sent_at).toISOString()
    // Future broker versions may start persisting addressed input. Prefer the provider's native record
    // when the same text appears at the same instant rather than rendering ntwine's journal copy too.
    const duplicate = messages.some((message) => {
      if (message.role !== "user" || message.text.trim() !== steer.message.trim() || !message.at) return false
      return Math.abs(Date.parse(message.at) - steer.sent_at) <= 5_000
    })
    if (duplicate) continue
    const message: TranscriptMessage = {
      sourceId: `subagent-steer:${steer.delivery_id}`,
      role: "user",
      text: steer.message,
      agentInstruction: true,
      tools: [],
      parts: [{ kind: "text", text: steer.message }],
      at,
    }
    const next = merged.findIndex((candidate) => candidate.at !== undefined && Date.parse(candidate.at) > steer.sent_at)
    if (next === -1) merged.push(message)
    else merged.splice(next, 0, message)
  }
  return merged
}

/** The longest human message a handoff carries back. A card shows a line or two of it, and the first
 *  message of a thread is the whole dispatch prompt, which can run to pages. */
const HANDOFF_ASKED_MAX = 1200

/**
 * What a queue card is built from, out of a transcript window: the human's LAST TURN, every rest after
 * it (below), and the last assistant message AFTER it that says anything — the board card's own anchor
 * (web lib/messagePresentation.ts `lastHumanTurnIndex`), so the card on All queues and the card on the
 * board open on the same exchange.
 *
 * "The human" skips everything ntwine or another agent put in the worker's composer — a wake, a
 * sub-agent steer, a peer's report, a queued send not yet delivered — because a card that answered
 * "what did you ask for?" with a PR-watcher status line would be quoting the wrong author. EXCEPT the one
 * wake the human wrote: the answer to a registered question, which ntwine delivers as a wake because the
 * worker may have been down when it was given. Skipping it anchored the card on the message BEFORE the
 * answer, so a card answered on All queues came back quoting the original task.
 *
 * "Says anything" skips a tools-only step and the transcript's own punctuation (sub-agent events,
 * reasoning summaries). No reply after the human's turn — a worker that stalled on it — is a handoff
 * with an ask and no text, never the reply to an earlier turn.
 */
export function handoffOf(messages: readonly TranscriptMessage[]): ThreadHandoff {
  let anchor = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isHumanTurn(messages[i]!)) { anchor = i; break }
  }
  // A nudge answered with nothing but `done` and "Signed off." is not on the card: the answer before it is.
  const silent = new Set([...silentSignoffIndexes(messages)].map((i) => messages[i]!))
  const says = (m: TranscriptMessage) => m.role === "assistant" && !m.kind && m.text.trim() !== "" && !silent.has(m)
  const isNudge = (m: TranscriptMessage) => parseRecurringPrompt(m.displayText ?? m.text)?.kind === "signoff"
  // A REPLY TO THE SIGN-OFF NUDGE IS THE TAIL OF THE MESSAGE IT SIGNS OFF, not a handoff of its own. The
  // nudge tells the worker not to repeat itself — "the human reads both together" — so its answer is
  // routinely a fence alone or "Nothing to add; my previous message has the full answer". Taken on its
  // own, that line WAS the card: the real answer sat one message up, reachable only by opening the
  // thread (David 2026-09-30). So walk back over every nudge-and-reply pair and carry the earlier
  // text too, oldest first. Only the nudge bridges: any other wake is new input with its own answer.
  //
  // AN ANSWER WRITTEN BEFORE THE WORK IT STARTS IS PART OF THE REST TOO. A worker answers the human,
  // dispatches a sub-agent or a build, and rests on a fence whose body is a one-line status, so the card
  // showed "building it" over the human's question and the answer sat behind "Show earlier messages"
  // (@disk-usage, 2026-10-07). So an earlier message in the SAME turn joins the rest when it runs to more
  // than one paragraph. A one-paragraph line ("Looking.", "Reading the cursor.") is the narration a
  // worker writes between tool calls, and stays off the card as before. The turn ends, walking back, at
  // the human's or any other non-nudge user message, and at a rest, wake or compaction line — a wake line
  // only where no rest is marked, as below.
  const marksRests = messages.some((m) => m.boundary === "rest")
  const restEndingAt = (end: number): { texts: string[]; sourceId?: string; start: number } => {
    const restMsgs: TranscriptMessage[] = [messages[end]!]
    let start = end
    for (let i = end - 1, bridged = false; i > anchor; i--) {
      const m = messages[i]!
      if (says(m)) {
        if (bridged || isParagraphs(m.text)) {
          restMsgs.unshift(m)
          start = i
        }
        bridged = false
      } else if (m.role === "user") {
        if (!isNudge(m)) break
        bridged = true
      } else if (m.boundary && !bridged && !(m.boundary === "wake" && marksRests)) break
    }
    // Key the rest to the last message that carries prose (falling back to the last message with an id)
    // so a prose message bridged with a bare trailing signal fence (```done / ```awaiting) shares the
    // exact sourceId the human sees and reacts to in ChatView, where a suppressed awaiting fence renders null.
    const sourceId =
      restMsgs.findLast((m) => typeof m.sourceId === "string" && !isSignalFenceOnly(m.text))?.sourceId
      ?? restMsgs.findLast((m) => typeof m.sourceId === "string")?.sourceId
    return { texts: restMsgs.map((m) => m.text), ...(sourceId ? { sourceId } : {}), start }
  }
  let replyAt = -1
  for (let i = messages.length - 1; i > anchor; i--) {
    if (says(messages[i]!)) { replyAt = i; break }
  }
  const reply = replyAt === -1 ? undefined : messages[replyAt]!
  const latest = reply ? restEndingAt(replyAt) : undefined
  // EVERY REST SINCE THE HUMAN'S TURN THAT THE CARD COULD HAVE SHOWN, oldest first, before the newest.
  // THE CARD ONLY GROWS until the human speaks again: a later rest never takes back prose an earlier one
  // put in front of them. Every rule that picked ONE earlier rest to keep — the first, "unless a done
  // follows", "unless that answer signed off done" — eventually dropped the one that mattered: on
  // @yes-0-1-0 (2026-10-01) the answer sat behind a CI status line, on @project-filter (2026-10-14)
  // behind "Stopped the disposable stack", and on @precompile-design (2026-10-16) the examples the human
  // had just read vanished when the worker signed off done (maintainer: "an updated status clobbers
  // something useful that is being displayed"). So nothing here judges which rest is useful.
  //
  // What is left out is only what never queued: a QUIET PARK (`status: working`/`watching`) kept the
  // thread off the queue, so no card ever showed it — except the FIRST rest, which is the reply to what
  // the human asked and may park on work still running. Fences are state, not content: the card draws
  // only the newest rest's (web allQueues `handoffParts`), and these carry their text whole for it to
  // strip. A turn ends at its `rest` boundary — unless the sign-off nudge follows it, whose reply is the
  // same rest — or at the next wake, which a shell or sub-agent wake marks only as a `wake` boundary.
  //
  // A WAKE LINE ENDS THE TURN ONLY WHERE NO REST IS MARKED. A background shell that finishes while the
  // turn is still running draws its wake line mid-turn, and taking that as the turn's end made the
  // answer a line of narration from before it: on @project-filter (2026-10-14) the card showed "I'm
  // dropping it: bright when selected" and the write-up after the wake was nowhere on it. Wherever the
  // projection marks rests, the rest is the turn's end and a wake before it is part of the turn.
  const nextSpoken = (from: number) => messages.slice(from).find((m) => !m.kind)
  // A rest the nudge bridges into its reply queued if EITHER half did: a bare rest is on the queue
  // before the nudge's reply parks quietly.
  const earlier: { text: string; at?: string; sourceId?: string }[] = []
  for (let i = anchor + 1, end = -1, queued = false; i < (latest?.start ?? 0); i++) {
    const m = messages[i]!
    if (says(m)) { end = i; continue }
    if (end === -1) continue
    const next = m.boundary === "rest" ? nextSpoken(i + 1) : undefined
    const turnEnds = (m.boundary === "rest" && !(next && next.role === "user" && isNudge(next))) ||
      (m.boundary === "wake" && !marksRests) || (m.role === "user" && !isNudge(m))
    if ((m.boundary === "rest" || turnEnds) && !isQuietPark(messages[end]!.text)) queued = true
    if (!turnEnds) continue
    if (earlier.length === 0 || queued) {
      const at = messages[end]!.at
      const rest = restEndingAt(end)
      earlier.push({ text: rest.texts.join("\n\n"), ...(at ? { at } : {}), ...(rest.sourceId ? { sourceId: rest.sourceId } : {}) })
    }
    end = -1
    queued = false
  }
  const asked = anchor === -1 ? undefined : messages[anchor]!
  const askedRaw = asked ? (asked.displayText ?? asked.text).trim() : undefined
  // An update request quotes its head line only: the rest is the worker's instructions, and the card
  // draws the click as a marker (web UpdateRequestedMarker) off that line, never as words they typed.
  const askedText = askedRaw && isUpdateRequest(askedRaw) ? askedRaw.split("\n")[0]! : askedRaw
  return {
    ...(reply ? { text: latest!.texts.join("\n\n"), at: reply.at, ...(latest!.sourceId ? { sourceId: latest!.sourceId } : {}) } : {}),
    ...(earlier.length ? { earlier } : {}),
    ...(askedText ? {
      asked: askedText.length > HANDOFF_ASKED_MAX ? `${askedText.slice(0, HANDOFF_ASKED_MAX - 1)}…` : askedText,
      askedAt: asked!.at,
      ...(typeof asked!.sourceId === "string" ? { askedSourceId: asked!.sourceId } : {}),
    } : {}),
  }
}

/** True when a message holds only signal fences (```done / ```awaiting) and no prose. */
const isSignalFenceOnly = (text: string): boolean =>
  text.replace(/\r\n/g, "\n").replace(/^```(?:done|awaiting)[ \t]*\n[\s\S]*?^```[ \t]*$/gm, "").trim() === ""

/** A rest that kept its thread off the queue: an awaiting fence answering `working` or `watching` — the
 *  board's own reading of the same fence, so "the card could have shown it" means what the queue meant. */
const isQuietPark = (text: string): boolean => {
  const fence = parseSignalFence(text)
  return fence?.kind === "awaiting" && awaitingNeedsInput(fence) === false
}

/** More than one paragraph: an answer or a write-up, as against a line of narration between tool calls. */
const isParagraphs = (text: string): boolean => /\S\s*\n\s*\n\s*\S/.test(text.trim())

/** Is this `done` the WHOLE reply to the sign-off nudge: since the nudge, no prose and no tool but ntwine's
 *  own, after a rest that said something? Then the message before the nudge is the reply, and `done`
 *  tells the worker to end its turn rather than inviting another message. Asking for one there, however
 *  it was worded, got "The LRU cache explanation is in my previous reply, and no files were changed."
 *  (@lru-cache, 2026-10-16) — a second message that only points at the first. */
export function signedOffInPlace(messages: readonly TranscriptMessage[]): boolean {
  let nudge = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== "user" || m.kind) continue
    if (parseRecurringPrompt(m.displayText ?? m.text)?.kind === "signoff") nudge = i
    break
  }
  if (nudge === -1) return false
  const after = messages.slice(nudge + 1).filter((m) => m.role === "assistant" && !m.kind)
  if (after.some((m) => m.text.trim() !== "" || !m.tools.every(isNtwineOwnTool))) return false
  return messages.slice(0, nudge).some((m) => m.role === "assistant" && !m.kind && m.text.trim() !== "")
}

/** Has the worker written NOTHING the human can read since their last message — no prose but fences and
 *  one-line narration between tool calls? Asked at `done`, whose reply then demands the result outright.
 *
 *  WHY (@thread-addressing, 2026-10-15): asked a question mid-task, a worker fixed it with two others, wrote
 *  its summary in the same message as `ntwinectl done`, and ended on "The details on all three fixes are
 *  above." The human saw no details: the transcript held that summary as a non-empty `thinking` block, not
 *  as text. Opus 5.5 does this to prose that shares a message with a tool call (460 of 13,753 messages
 *  over 2026-10-12..15, every one a tool call with no text block), never to a message with no tool call.
 *  The worker cannot see the loss, so it is told here, from what was actually recorded. */
export function nothingWrittenSinceHuman(messages: readonly TranscriptMessage[]): boolean {
  let anchor = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isHumanTurn(messages[i]!)) { anchor = i; break }
  }
  return !messages.slice(anchor + 1).some((m) => m.role === "assistant" && !m.kind && isWrittenReply(m.text))
}

/** What a transcript message SAID, as the chat shows it. */
const saidOf = (m: TranscriptMessage): string => (m.displayText ?? m.text).trim()

/** Text cut to `max` characters, saying so. */
const clipText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text)

/** A thread's opening request: its first user turn with words in it — never a spinoff request (see
 *  isHumanTurn), which asks for ANOTHER thread. What `read_thread` quotes and a summary spinoff carries. */
function openingRequestOf(messages: readonly TranscriptMessage[]): TranscriptMessage | undefined {
  return messages.find((m) => m.role === "user" && !m.kind && !m.spinoff && saidOf(m))
}

/** Is this the human's turn, for the question "what did the human last SAY that this handoff answers"?
 *
 *  An answers delivery COUNTS here, and it differs on purpose from the two readings that no longer count
 *  it — the tailer's `lastHumanAt` (the clock questionPassedOver reads) and the web's questionAnchor,
 *  where only a typed turn is the human moving the conversation and an answer to one card must not
 *  release or strand the others (2026-09-29). This one pairs the queue card's quoted ask with the reply
 *  under it. Answers now arrive one question at a time and the worker rests after acting on each, so
 *  the newest handoff is usually the reply TO an answer; skipping the answer would quote the typed
 *  message before it, over a reply about something else.
 *
 *  A spinoff request does NOT count (2026-09-30), though the human asked for it: it asks for another
 *  thread, so nothing this thread says afterwards answers it. Anchoring on it would quote the spinoff's
 *  instructions over a reply about something else.
 *
 *  Nor does a Keep working (shared KEEP_WORKING_MESSAGE): it sends the worker back to a wait, so the
 *  handoff that eventually queues answers the ask before it, which is the one the card should quote. */
function isHumanTurn(m: TranscriptMessage): boolean {
  if (m.role !== "user" || m.kind || m.queued || m.peerFrom || m.sessionPeer || m.agentInstruction || m.spinoff || m.keepWorking) return false
  const said = (m.displayText ?? m.text).trim()
  if (!said) return false
  // questionAnswerMessage's form; the wake token rides outside `displayText`.
  return !m.wake || said.startsWith(BURIED_ANSWERS_HEADER) || isUpdateRequest(said)
}

/** THE HUMAN'S "Ask for update" click, delivered as a park wake (router.requestParkCheckIn). It counts as
 *  their turn for the same reason an answer does: the progress note under it is the reply TO the click.
 *  Skipped, the card quoted whatever they last typed — on 2026-10-06 a "Continue exactly where you left
 *  off." retry from hours before, over a weekly-limit line and then the progress note, which read as
 *  though the retry had produced the note. */
function isUpdateRequest(said: string): boolean {
  return parseParkWake(said)?.kind === "requested"
}

/** How many Done threads per project the machine-wide poll carries: the recent ones an `@` mention from
 *  another project plausibly means — the typeahead's own bound (web threadMentions.ts DONE_CANDIDATES). */
const RECENT_DONE_THREADS = 20

/** The newest-rested Done threads, capped. Keyed on the rest instant, the at-rest listing key the web
 *  orders a finished row by (groups.ts lastActiveAt); an ISO string sorts as its instant. */
function recentDoneThreads(done: readonly ThreadView[]): ThreadView[] {
  const at = (t: ThreadView) => t.lastAssistantAt ?? t.lastActivityAt ?? t.spawnedAt ?? ""
  return [...done].sort((a, b) => at(b).localeCompare(at(a))).slice(0, RECENT_DONE_THREADS)
}

/** A thread's rest instant — `recentDoneThreads`'s key, the one every Done listing orders by. */
const restAt = (t: ThreadView): string => t.lastAssistantAt ?? t.lastActivityAt ?? t.spawnedAt ?? ""

/** Where a merged cross-project row sits in History's order: its rest instant, then (for a tie) its
 *  project id and thread id, so the order is total and a page boundary can name an exact position. */
type DoneKey = { at: string; projectId: string; threadId: string }

/** Newest first; a tie on the instant goes by project id, then thread id, ascending. */
function compareDoneKeys(a: DoneKey, b: DoneKey): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1
  if (a.projectId !== b.projectId) return a.projectId < b.projectId ? -1 : 1
  return a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0
}

/** `projectsDone`'s cursor: the last row's key, each part URI-encoded and joined by `|` (an ISO instant
 *  has no `|`, and encoding keeps an id that does from splitting). A bare instant — no `|` — is the
 *  documented "rested strictly before this" form, and sorts after every id at that instant. */
export function encodeDoneCursor(key: DoneKey): string {
  return [key.at, key.projectId, key.threadId].map(encodeURIComponent).join("|")
}
export function decodeDoneCursor(cursor: string): DoneKey {
  const [at = "", projectId, threadId] = cursor.split("|").map((part) => decodeURIComponent(part))
  // A bare instant puts the cursor after every row AT that instant (a project id above any real one), so
  // the next page starts strictly before it.
  if (projectId === undefined || threadId === undefined) return { at, projectId: "\uffff", threadId: "" }
  return { at, projectId, threadId }
}

/** Whether a thread belongs in History: a Done session ntwine started, or — when External is on — a
 *  foreign session (one ntwine did not start) that is at rest. A foreign row never carries a state, so it
 *  is never `inactive`; at rest is all History can say about it. */
function historyThread(thread: ThreadView, external: boolean): boolean {
  if (thread.kind === "terminal") return !external && sectionOf(thread) === "inactive"
  if (thread.kind !== "session") return false
  if (thread.foreign) return external && !isActivelyRunning(thread)
  return sectionOf(thread) === "inactive"
}

/** Whether a thread's name or slug contains the (already lower-cased) query. Every name it has had
 *  counts: an old name still finds it, the way an old `@handle` still resolves. */
function threadMatches(thread: ThreadView, needle: string): boolean {
  const names = [thread.title, thread.aiTitle, thread.id, ...(thread.formerTitles ?? [])]
  return names.some((name) => typeof name === "string" && name.toLowerCase().includes(needle))
}

// Each project's router, by its context — so a handle another project answers (resolveElsewhere) is read
// or controlled by THAT project's own router, over its own transcripts, tailer, storage and sub-agent directory.
// Typed by the cross-project procedures read through it: the whole router's type is inferred from this
// function's own return, so naming it here would be circular.
type RoutedPeer = {
  readThread: { handler: (args: { input: ReadThreadInput }) => Promise<ReadThreadResult> }
  resolveThread: { handler: (args: { input: ResolveThreadInput }) => Promise<ResolveThreadResult> }
  controlThread: { handler: (args: { input: ControlThreadInput }) => Promise<ControlThreadResult> }
  ownTerminal: { handler: (args: { input: OwnTerminalInput }) => Promise<OwnTerminalResult> }
}
const routersByContext = new WeakMap<AppContext, RoutedPeer>()

export function createRouter(ctx: AppContext) {
  // The name registry every title writer checks (thread-names.ts). A hand-built test context may carry
  // none; uniqueness then reads storage and the tailer directly, which is all it ever needs — only the
  // mint and the AI rename need the model.
  const fallbackNamer = createThreadNamer({
    storage: ctx.storage,
    elsewhere: () => openThreadsElsewhere(ctx.activeTenants?.() ?? [], ctx.project.id),
  })
  const threadNamer = (): ThreadNamer => ctx.threadNamer ?? fallbackNamer
  // A THREAD'S SUB-AGENTS BY ADDRESS (shared thread-handle.ts): the tailer's directory — every child the
  // thread ever dispatched, live first — with each row's `thread.subAgent` address filled in from the
  // thread's own handle, which only the name registry knows.
  const subAgentDirectoryOf = (slug: string): SubAgentDirectory => {
    const named = threadNamer().threads().find((t) => t.slug === slug)
    const threadHandle = named ? handleOf(named) : undefined
    const rows = ctx.tailer.subAgentDirectory?.(slug) ?? []
    return {
      ...(threadHandle ? { threadHandle } : {}),
      agents: rows.map((row) => {
        const chain = threadHandle ? subAgentChain(rows, row.id) : undefined
        return chain ? { ...row, address: subAgentAddress(threadHandle!, chain) } : row
      }),
    }
  }

  // THE NEW THREAD'S `@handle`, for `spawn_thread` (David 2026-10-06: "threads should refer to other
  // threads using the standard @ syntax"). The caller is told how to name what it spawned, and a link to
  // a slug is not that: the board shows the thread by its handle, and the human and every other thread
  // type that. A dispatch with no caller title is named by the mint, a short model call off the dispatch
  // path, so this waits for it — bounded, because a slow or failed mint must not hold the caller's tool
  // call: past the bound, or for a thread nothing will name, the answer carries no handle and the caller
  // falls back to the link.
  const SPAWNED_NAME_WAIT_MS = 10_000
  // `on` is the project the thread started in — another one's when `spawn_thread` named a project, whose
  // own namer mints the name and whose own storage holds the row.
  async function spawnedHandle(slug: string, on: AppContext = ctx): Promise<string | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      (on === ctx ? threadNamer() : on.threadNamer ?? fallbackNamer).named(slug),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, SPAWNED_NAME_WAIT_MS) }),
    ])
    clearTimeout(timer)
    const row = on.storage.getSession(slug)
    const name = row ? rowThreadName(row) : undefined
    return name ? threadHandle(name) : undefined
  }

  // `read_thread` on a SUB-AGENT's address: the answer a thread gives, off the child's OWN transcript —
  // its dispatch prompt as the request, its newest words as the latest (its report, once it has
  // returned), and the three before them. Live or finished alike: the directory reaches back through the
  // session's own sidecars. A Workflow run is not a conversation, so its latest is its agents and where
  // each one stands.
  const readSubAgent = (slug: string, threadHandle: string, path: readonly string[], clip: (text: string, max: number) => string) => {
    const { agents } = subAgentDirectoryOf(slug)
    const child = resolveSubAgent(path, agents)
    if (!child) return { found: false, subAgentOf: threadHandle, known: subAgentAddresses(threadHandle, agents) }
    const address = agents.find((a) => a.id === child.id)?.address ?? subAgentAddress(threadHandle, path)
    const info = ctx.tailer.subAgent(slug, child.id)
    // An agy swarm member parked on its board (`waiting`) or not running (`stopped`) is at rest, as a rested
    // child is: its latest words are what it last said, and nothing is coming until something wakes it.
    const state = child.state === "done" ? "done" as const : child.state === "rested" || child.state === "waiting" || child.state === "stopped" ? "resting" as const : "running" as const
    const outcome = child.outcome ?? info?.outcome
    const base = { found: true, handle: address, slug, state, subAgentOf: threadHandle, ...(outcome ? { outcome } : {}) }
    if (info?.workflow) {
      const runAgents = agents.filter((a) => a.parentId === child.id)
      const lines = runAgents.map((a) => `- @${a.address ?? a.label} — ${a.state === "done" ? a.outcome === "failed" ? "failed" : "finished" : a.state}`)
      return { ...base, ...(lines.length ? { latest: lines.join("\n") } : {}) }
    }
    const read = subAgentReader(info?.outputFormat)
    const messages = info?.outputFile ? read(info.outputFile) : []
    const said = (m: (typeof messages)[number]) => (m.displayText ?? m.text).trim()
    const opening = messages.find((m) => m.role === "user" && !m.kind && said(m))
    // The dispatch prompt as the WORKER wrote it: the transcript projection already cut ntwine's helper
    // epilogue off it (transcript.ts subAgentDispatchDisplayText), the same cut the drawer reads.
    const request = opening ? said(opening) : ""
    const spoken = messages.filter((m) => m.role === "assistant" && !m.kind && said(m))
    const latest = spoken.at(-1)
    const earlier = spoken.slice(-4, -1).map((m) => clip(said(m), 2_000))
    return {
      ...base,
      ...(request ? { request: clip(request, 4_000) } : {}),
      ...(earlier.length ? { earlier } : {}),
      ...(latest ? { latest: clip(said(latest), 8_000), ...(latest.at ? { latestAt: latest.at } : {}) } : {}),
    }
  }

  // ANOTHER PROJECT'S THREAD, BY HANDLE (David 2026-09-30: "tagging threads with @ should work cross
  // project in cross project mode"). All projects' prompt box offers every open project's threads, so a
  // handle this project's threads do not answer is looked for in every OTHER project this server has open
  // — never by opening one. This project always wins: names are unique only within a project, so a handle
  // both carry means the one here. Across the others, an open thread beats a finished one and then the
  // most recent does, the rule resolveThreadHandle applies inside one project. A TERMINAL thread is one of
  // them (`hit.terminal`): listed after the project's sessions, so an open thread of the same name wins, as it
  // does here (readThread); that project's own router reads it.
  const resolveElsewhere = (handle: string) => {
    let best: { tenant: AppContext; hit: NamedThread } | undefined
    for (const { project, ctx: tenant } of ctx.activeTenants?.() ?? []) {
      if (!tenant || project.id === ctx.project.id) continue
      const namer = tenant.threadNamer ?? createThreadNamer({ storage: tenant.storage })
      const hit = resolveThreadHandle(handle, [...namer.threads(), ...projectTerminalNames(tenant.storage.listThreadTerminals?.() ?? [])])
      if (hit && (!best || (hit.open !== best.hit.open ? hit.open : hit.at > best.hit.at))) best = { tenant, hit }
    }
    return best
  }

  // Messages one thread sent another, by ordered (from, to) pair — the hourly cap on `messageThread`.
  // In memory: a restart forgets it, which only ever loosens a cap that exists to stop a runaway loop.
  const threadMessageLog = new Map<string, number[]>()
  // ONE DELIVERY PER deliveryId. The ledger guard inside `followUp` (`hasDelivery`) is not enough for a
  // broker thread, on two counts, both measured 2026-09-24 against a real broker worker with the
  // page-reload replay (web lib/pendingSends.ts) as the repeat:
  //
  //   · it only sees a send once the handler has RETURNED, and a cold resume holds the handler open for
  //     seconds after the text is already in the worker;
  //   · the tailer PRUNES a delivered item from the ledger as soon as its JSONL record lands, so a
  //     repeat after that finds nothing either.
  //
  // Either way the daemon got the same SDK input uuid twice, refused the second as "already
  // outstanding", and that refusal came back as a "dropped" diagnostic that TOMBSTONED the delivery —
  // the agent had read the message and the transcript hid it. So a repeat of an id still in flight
  // joins the first attempt, and one this process already delivered is a no-op. The memory is bounded
  // and dies with the process; a repeat across a server restart still has the ledger's own guard.
  const inflightFollowUps = new Map<string, Promise<void>>()
  // Each thread's last skill listing, for the `/` menu of a thread whose session is not running
  // (threadSkills). Bounded, oldest first out; a restart falls back to the project's persisted latest.
  const lastThreadSkills = new Map<string, ThreadSkill[]>()
  const LAST_THREAD_SKILLS_MEMORY = 500
  const deliveredFollowUps = new Set<string>()
  const DELIVERED_FOLLOW_UP_MEMORY = 1_000
  function joinInflightFollowUp(slug: string, deliveryId: string | undefined, run: () => Promise<void>): Promise<void> {
    if (!deliveryId) return run()
    const key = `${slug}\u0000${deliveryId}`
    if (deliveredFollowUps.has(key)) return Promise.resolve()
    const inflight = inflightFollowUps.get(key)
    if (inflight) return inflight
    const attempt = run()
      .then(() => {
        deliveredFollowUps.add(key)
        if (deliveredFollowUps.size > DELIVERED_FOLLOW_UP_MEMORY) deliveredFollowUps.delete(deliveredFollowUps.values().next().value!)
      })
      .finally(() => inflightFollowUps.delete(key))
    inflightFollowUps.set(key, attempt)
    return attempt
  }

  const ntwineDir = join(ctx.project.dir, ".ntwine")
  // Where this project's agents RUN — the checkout for every registered project, the configured folder
  // for the Home workspace (project.ts workDirOf). Every cwd below, and every path a worker wrote
  // relative to its cwd, goes through this; `ctx.project.dir` is kept for what lives on the board.
  const workDir = workDirOf(ctx.project)
  // Roots for the file-OPEN action + the inline-code path classifier (see openableFileRoots): shared so
  // a path the resolver blesses is exactly a path the open action will accept.
  const openRoots = openableFileRoots(ctx.project)

  // "Open in editor" on a folder: raise the editor window that already has it open (editor-bridge.ts),
  // else spawn the editor on it. The bridge is asked only for the family the spawn would launch —
  // folderEditor's choice, which is `$EDITOR` when the Local file links app is not an editor at all.
  async function openFolderInEditor(dir: string): Promise<{ path: string }> {
    const opener = ctx.getSettings().localFileOpener ?? "system"
    if (ctx.editors) {
      let kinds: EditorKind[] = []
      try { kinds = editorKindsForOpener(folderEditor(opener, process.env), process.env) } catch {}
      if (kinds.length > 0 && await ctx.editors.focusFolder(dir, kinds)) return { path: dir }
    }
    return openLocalFolder(dir, opener)
  }

  // A CODEX background exec, for the drawer that opens on its row. Scoped to this thread's own app-server
  // binding (backgroundExecs(slug, sessionId)), so another thread's process id finds nothing here either.
  function codexExecFor(slug: string, id: string): BackgroundShellOutputResult | undefined {
    const row = ctx.storage.getSession(slug)
    if (!row || row.backend !== "codex" || !ctx.codexAppServer) return undefined
    const exec = ctx.codexAppServer.backgroundExecs(slug, row.session_id).find((e) => e.processId === id)
    if (!exec) return undefined
    const checkout = liftCheckout(exec.cwd, workDir)
    return {
      command: unwrapShellCommand(exec.command) ?? null,
      output: "",
      truncated: false,
      state: "running",
      stoppable: true,
      stopNote: null,
      outputUnavailable: true,
      end: 0,
      ...(exec.cwd ? { cwd: exec.cwd } : {}),
      ...(checkout ? { checkout } : {}),
    }
  }

  // Where a thread's agent is working NOW (thread-cwd.ts) — the folder a terminal opened on it starts in.
  //
  // THE FOLD FIRST: the tailer already folds the agent's newest folder for the board (the header's and the
  // card's checkout token), so reading it here means the dialog's prefill, a `$ cmd` terminal and that
  // token can never name two different places. The transcript rescan below remains for a thread the
  // tailer has no reading for yet. `kind` says what the folder is, for the dialog's hint.
  /**
   * START A TERMINAL THREAD (plans/terminal-threads.md) — the one path every surface goes through: the prompt
   * box's top-level `$ cmd`, a thread's `t` / Open terminal / `$ cmd` line, and (next) an agent's
   * `ntwinectl terminal start`, which passes `parent` and `startedBy` as the calling thread's slug and its
   * working folder (`threadWorkingDir`). The handle avoids every open thread's name in EVERY open project, as
   * a thread's name does (thread-names.ts header), so `@pnpm-run-dev` names one thing wherever it is typed — a
   * second project's dev server is `@pnpm-run-dev-2`. `cwd` is already checked (terminalFolder) by the caller.
   */
  function startTerminalThread(input: { parent?: string; startedBy: string; command?: string; cwd: string }): Promise<{ id: string; handle: string }> {
    const elsewhere = openThreadsElsewhere(ctx.activeTenants?.() ?? [], ctx.project.id)
    const taken = [...threadNamer().threads().filter((t) => t.open), ...elsewhere].map((t) => handleOf(t))
    return ctx.terminalRunner.start({ ...input, takenHandles: taken })
  }

  /** The terminal thread a handle (or its slug) names: an open one before a Done one, then the newest. */
  function terminalByHandle(handle: string): ThreadView | undefined {
    const bare = handle.trim().replace(/^@/, "").toLowerCase()
    const views = (ctx.terminalRunner?.terminals?.() ?? []).map(({ row, terminal }) => terminalThreadView(row, terminal))
    const hits = views.filter((t) => t.id === bare || t.terminal?.handle?.toLowerCase() === bare)
    return hits.find((t) => t.state !== "archived") ?? hits.sort((a, b) => (b.spawnedAt ?? "").localeCompare(a.spawnedAt ?? ""))[0]
  }

  function readTerminal(t: ThreadView, caller?: string): ReadThreadResult {
    const terminal = t.terminal!
    const controller = terminal.controller ?? "human"
    const outcome = terminalOutcome(terminal)
    return {
      found: true,
      handle: terminal.handle ?? t.id,
      slug: t.id,
      state: t.state === "archived" ? "done" : outcome === "running" ? "running" : "resting",
      terminal: {
        command: terminal.command,
        cwd: terminal.cwd,
        outcome,
        ...(terminal.exitCode !== undefined ? { exitCode: terminal.exitCode } : {}),
        ...(terminal.startedBy ? { startedBy: terminal.startedBy === "human" ? "human" : threadHandleOf(terminal.startedBy) } : {}),
        controller: controller === "human" ? "human" : threadHandleOf(controller),
        ...(caller !== undefined && controller === caller ? { driving: true } : {}),
        ...(terminal.parent ? { parent: terminal.parent } : {}),
        screen: ctx.terminalRunner.screenTail(t.id, 8_000),
      },
    }
  }

  /** A thread's handle by slug, for a refusal that names whose terminal it is. */
  function threadHandleOf(slug: string): string {
    const named = threadNamer().threads().find((t) => t.slug === slug)
    return named ? handleOf(named) : slug
  }

  /** Who drives a terminal, as a worker reads it: `the user`, `you`, or `@thread`. */
  function controllerPhrase(controller: string, caller?: string): string {
    return controller === "human" ? "the user" : controller === caller ? "you" : `@${threadHandleOf(controller)}`
  }

  /** The refusal every control-gated call gives a thread that does not drive the terminal. */
  function notDrivingRefusal(handle: string, controller: string, verb: string): string {
    const who = controller === "human" ? "the user" : `@${threadHandleOf(controller)}`
    return `@${handle} is driven by ${who}, so you cannot ${verb} it. \`ntwinectl read-thread @${handle}\` still reads it; ask ${controller === "human" ? "the user" : who} to hand it to you.`
  }

  // MOVING CONTROL (plans/terminal-threads.md § Control). The one writer: the board's Take control, Hand back
  // and Let an agent drive; an agent's `ntwinectl terminal release`; and the human's own Stop and Mark as done,
  // which take control first. Each thread the move touched is owed one sentence (control_notes), which SOURCE
  // 17 delivers: at once when it is working, or waiting on the terminal, else riding its next wake. `how`:
  // `back` is a hand-back ("yours again"); `release` is the driver letting go, so it is told nothing.
  function moveTerminalControl(id: string, to: string, how: "take" | "back" | "give" | "release" = to === "human" ? "take" : "give"): boolean {
    const held = ctx.terminalRunner.terminals().find(({ row }) => row.slug === id)
    if (!held) throw new Error(`no terminal ${id}`)
    const from = terminalControllerOf(held.row)
    if (from === to) return false
    if (to !== "human" && !ctx.storage.getSession(to)) throw new Error(`no thread ${to} to hand it to`)
    if (!ctx.storage.setThreadTerminalController(id, to, Date.now())) return false
    const handle = held.row.handle ?? id
    const notes = terminalNotesOf(held.row).filter((n) => n.to !== from && n.to !== to)
    if (from !== "human" && how !== "release") {
      notes.push({ to: from, text: terminalControlWakeMessage(to === "human" ? { event: "taken", handle } : { event: "handed-away", handle, other: threadHandleOf(to) }) })
    }
    if (to !== "human") notes.push({ to, text: terminalControlWakeMessage({ event: how === "back" ? "returned" : "given", handle }) })
    ctx.storage.setThreadTerminalNotes(id, notes)
    ctx.board.refresh()
    ctx.scheduler?.kick?.()
    return true
  }

  /** The board's Stop, Restart and `$` line act as the human, who must drive the terminal to use them. */
  function requireHumanDrives(id: string): void {
    const held = ctx.terminalRunner.terminals().find(({ row }) => row.slug === id)?.row
    const controller = terminalControllerOf(held)
    if (held && controller !== "human") throw new Error(`@${threadHandleOf(controller)} is driving this terminal. Take control first.`)
  }

  /** The human marks a terminal done (which stops a running one) or reopens it. Stopping is theirs to do
   *  whoever drives it, so a running one is taken first and its driver told. */
  async function humanFiles(id: string, state: "open" | "archived"): Promise<void> {
    const running = ctx.terminalRunner.terminals().find(({ row }) => row.slug === id)?.terminal.state === "running"
    if (state === "archived" && running) moveTerminalControl(id, "human")
    await ctx.terminalRunner.setState(id, state)
  }

  /** The human stops terminals (Stop, Mark as done, the Done dialog's boxes): they outrank any driver. */
  async function humanStops(ids: readonly string[]): Promise<void> {
    for (const id of ids) if (ctx.terminalRunner.terminals().find(({ row }) => row.slug === id)?.terminal.state === "running") moveTerminalControl(id, "human")
    await ctx.terminalRunner.stopMany(ids)
  }

  /** Arm `slug`'s watch on a terminal (`ntwinectl watch terminal`, or `message-thread --await-reply` to one). */
  function armTerminalWatch(slug: string, handleIn: string, forValue: string, opts: { atPrompt?: boolean } = {}): AddOwnTerminalWatchResult {
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`thread ${slug} is not registered`)
    if (row.state === "archived" || row.archived === 1) throw new Error("Reopen this thread before registering a watch on it")
    const t = terminalByHandle(handleIn)
    if (!t?.terminal) return { refused: `No terminal is called ${handleIn}. \`ntwinectl activity\` lists the terminals you started or drive.` }
    const handle = t.terminal.handle ?? t.id
    const terminalRow = ctx.terminalRunner.terminals().find(({ row }) => row.slug === t.id)?.row
    const armed = terminalRow?.watch_id && (terminalRow.watch_expires_at ?? 0) > Date.now() ? terminalRow : undefined
    if (armed && armed.watch_slug === slug) {
      return { id: armed.watch_id!, handle, alreadyArmed: true, expiresAt: new Date(armed.watch_expires_at!).toISOString() }
    }
    if (armed) return { refused: `@${threadHandleOf(armed.watch_slug ?? "")} already watches @${handle}. Name it under \`threads:\` in your fence instead; that wakes you on the same events.`, handle }
    const outcome = terminalOutcome(t.terminal)
    // A line just typed at a prompt is answered by the NEXT prompt or the exit, which the watch counts from
    // its own arming (SOURCE 17), so `message-thread --await-reply` may arm one there.
    if (outcome !== "running" && !(outcome === "prompt" && opts.atPrompt)) {
      const now = outcome === "prompt" ? "is already waiting for input" : "is no longer running"
      return { refused: `@${handle} ${now}, so there is nothing to wait for. Read it with \`ntwinectl read-thread @${handle}\`.`, handle }
    }
    const asked = parseAwaitingDurationRaw(forValue)
    if (asked === null) throw new Error(`\`for: ${forValue}\` is not a duration — give one like \`30m\`, \`2h\` or \`3d\` (max 24h)`)
    const forMs = Math.min(asked, AWAITING_FOR_MAX_MS)
    const now = Date.now()
    const id = `${OWN_TERMINAL_WATCH_ID_PREFIX}${randomUUID().replace(/-/g, "").slice(0, 12)}`
    // A registration trumps a done — see setOwnThreadTimer.
    ctx.storage.clearThreadDone(slug)
    ctx.storage.setThreadTerminalWatch(t.id, { id, by: slug, armedAtMs: now, expiresAtMs: now + forMs })
    ctx.board.refresh()
    return { id, handle, alreadyArmed: false, expiresAt: new Date(now + forMs).toISOString(), ...(asked > AWAITING_FOR_MAX_MS ? { clampedFrom: forValue } : {}) }
  }

  /** `ntwinectl terminal`'s answer: the terminal and its last `tailLines` lines, escape sequences dropped. */
  function ownTerminalReading(t: ThreadView | undefined, caller: string, tailLines: number): OwnTerminalResult {
    if (!t?.terminal) return {}
    const terminal = t.terminal
    const lines = ctx.terminalRunner.screenTail(t.id, 256_000).split("\n")
    return {
      handle: terminal.handle ?? t.id,
      id: t.id,
      command: terminal.command,
      cwd: terminal.cwd,
      outcome: terminalOutcome(terminal),
      ...(terminal.exitCode !== undefined ? { exitCode: terminal.exitCode } : {}),
      ...(terminal.startedBy ? { startedBy: terminal.startedBy === "human" ? "human" : threadHandleOf(terminal.startedBy) } : {}),
      controller: (terminal.controller ?? "human") === "human" ? "human" : threadHandleOf(terminal.controller!),
      driving: terminal.controller === caller,
      screen: lines.slice(-tailLines).join("\n"),
    }
  }

  function threadWorkingDir(slug: string): ThreadWorkingDir {
    const withKind = (reading: ThreadWorkingDir): ThreadWorkingDir => {
      const checkout = reading.dir === workDir ? undefined : liftCheckout(reading.dir, workDir)
      return { ...reading, kind: checkout?.kind ?? "root" }
    }
    const folded = ctx.tailer.get(slug)?.workingDir
    if (folded && isDirectory(folded)) return withKind({ dir: folded, source: "transcript" })
    return withKind(threadWorkingDirFromTranscript(slug))
  }

  // WHAT "REVIEW CHANGES" SHOWS (review-target.ts): the checkouts the thread wrote in, from its edited
  // files (edited-files.ts) — the whole transcript, filtered to what git carries — and where its agent works now.
  // The title is the page's, which shows the thread by name; without one, the registry's.
  function reviewTarget(slug: string, title: string | undefined): EditorReviewTarget {
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`no session registered for ${slug}`)
    const page = readLatestThreadTranscriptPage(ctx.project, ctx.storage, slug, ctx.backendFor, { editedFiles: true })
    return reviewTargetOf({
      projectDir: workDir,
      title: (title?.trim() || row.title?.trim() || slug).slice(0, 200),
      edited: page.editedFiles ?? [],
      working: threadWorkingDir(slug),
    })
  }

  // Every folder "Open in editor" can offer: the thread's own first, then each other checkout its recent
  // sub-agents work in, newest first. Only a Claude thread has sub-agent transcripts to read.
  function threadFolderChoices(slug: string): { dir: string; thread: boolean; agents: number; newest?: string }[] {
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`no session registered for ${slug}`)
    const own = threadWorkingDir(slug).dir
    const choices: { dir: string; thread: boolean; agents: number; newest?: string }[] = [{ dir: own, thread: true, agents: 0 }]
    const source = row.backend === "codex" || row.backend === "acp" ? undefined : threadTranscriptSource(ctx.project, ctx.storage, slug, ctx.backendFor)
    for (const folder of source ? subAgentFolders(source.path, workDir) : []) {
      if (folder.dir === own) choices[0]!.agents = folder.agents
      else choices.push({ dir: folder.dir, thread: false, agents: folder.agents, ...(folder.newest ? { newest: folder.newest } : {}) })
    }
    return choices
  }

  function threadWorkingDirFromTranscript(slug: string): ThreadWorkingDir {
    const row = ctx.storage.getSession(slug)
    const backend = row?.backend === "codex" ? "codex" : row?.backend === "acp" ? "acp" : "claude"
    const source = row ? threadTranscriptSource(ctx.project, ctx.storage, slug, ctx.backendFor) : undefined
    return resolveThreadWorkingDir({
      projectDir: workDir,
      backend,
      transcriptPath: source?.path,
      codexMessages: source && backend === "codex" ? () => readCodexTranscriptFile(source.path, source.nativeId) : undefined,
      sessionCwd: row && backend === "codex" ? ctx.codexAppServer?.binding(slug, row.session_id)?.cwd : undefined,
    })
  }

  // THE AUDIT TRAIL (audit.ts): every procedure that adds or removes a project, starts a worker, or
  // puts words in front of one records who asked — through this, so each records the same way. This
  // project is the one whose board answered; an add or a remove names the project it acted on instead.
  const thisProject = { id: ctx.project.id, dir: ctx.project.dir }
  const audit = <T>(
    action: AuditAction,
    base: AuditFields | (() => AuditFields),
    run: () => T | Promise<T>,
    onResult?: (result: T) => AuditFields,
  ): Promise<T> => audited(ctx.audit, action, base, run, { onResult, servedBy: ctx.project.id })

  // An auto-titled registry row is session-first authority. A same-slug `.ntwine/<slug>.md` may have
  // been planted independently and is never a readable or writable extension of that session.
  function isAutoTitledSession(slug: string): boolean {
    return ctx.storage.getSession(slug)?.title_auto === 1
  }

  function assertLegacyMutationAllowed(slug: string): void {
    if (isAutoTitledSession(slug)) {
      throw new Error("session-first auto-titled threads do not own a legacy thread file")
    }
  }

  // Bind a mutation to the session the CALLER was looking at. A stale tab holding a replaced session
  // id fails closed rather than acting on whatever now owns the slug (merged from origin/main).
  /**
   * The checkout `slug` works in when it is not the project root, for the `editor` tool (EditorStateCheckout):
   * the thread's own reading (threadWorkingDir — the tailer's, else its transcript's), spelled through the
   * project folder when it lies inside it. The reading is a REAL path (thread-cwd.ts liftWorkingDir) while an
   * editor reports paths in its workspace folder's spelling, which is usually the project folder's; a
   * `/tmp` project on macOS is `/private/tmp` to realpath and `/tmp` to the window. Undefined for an
   * unknown slug and for a thread at the root.
   */
  function editorCheckoutOf(slug: string): EditorStateCheckout | undefined {
    if (!ctx.storage.getSession(slug)) return undefined
    const reading = threadWorkingDir(slug)
    if (reading.kind === "root") return undefined
    let dir = reading.dir
    try {
      const realRoot = realpathSync(workDir)
      const rel = relative(realRoot, dir)
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) dir = join(workDir, rel)
    } catch {}
    return { dir, root: workDir, kind: reading.kind === "worktree" ? "worktree" : "folder" }
  }

  // A LINK INTO A WORKTREE THAT IS GONE OPENS THE MAIN CHECKOUT'S COPY. An agent working in a worktree
  // names its files there — absolute paths in its tool calls and prose, relative ones the page resolves
  // against its worktree (lib/useMarkdown.ts CheckoutBaseContext) — and the worktree is usually removed
  // once its branch is merged. Only `<project>/.ntwine/worktrees/` is recognized: ntwine mandates no
  // worktree folder, and that is the one convention it already knows (board.ts ignores it too). Every
  // way the page opens a local file (the editor, the reader, inline-code links, the sidebar's own opener
  // through `settleLocalPath`) passes the path through here: as asked while it exists, else the main
  // checkout's copy when THAT exists (local-file.ts mainCheckoutCopy), else as asked, so the error a
  // missing file gets is unchanged. A trailing `:12` the opener strips later is carried along.
  function settleWorktreePath(path: string): string {
    if (!isAbsolute(path) || existsOrPositioned(path)) return path
    const copy = mainCheckoutCopy(path, workDir, join(workDir, ".ntwine", "worktrees"))
    return copy && existsOrPositioned(copy) ? copy : path
  }
  function existsOrPositioned(path: string): boolean {
    if (existsSync(path)) return true
    const split = splitFilePosition(path)
    return split.position !== undefined && existsSync(split.path)
  }

  // Starting a HELD thread goes through the project's ONE starter (held-start.ts), shared with the
  // scheduler so its one-launch-at-a-time guard sees every launch — and through the
  // schedule service, so a schedule's pending next run that the human sends early still opens with its run
  // header and still lands in the schedule's history (schedules.ts startHeldRow). A hand-built test context
  // carries neither and gets a starter of its own.
  const localHeldStarter = createHeldThreadStarter({ dispatcher: ctx.dispatcher, board: ctx.board })
  const startHeldThreadRow = (row: SessionRow, prompt: string, profile: HeldStartProfile = {}): Promise<{ slug: string; sessionId: string }> =>
    ctx.startHeldThread ? ctx.startHeldThread(row, prompt, profile) : localHeldStarter.start(row, prompt, profile)

  function currentOwnedSession(slug: string, sessionId: string) {
    const row = ctx.storage.getSession(slug)
    if (!row || row.session_id !== sessionId) {
      throw new Error("This thread was replaced; refresh before acting on its current session")
    }
    return row
  }

  type DeliverFollowUpOpts = {
    release?: boolean
    syncClaim?: { note?: string }
  }

  // THE FOLLOW-UP DELIVERY, shared by the operator's `followUp` (through sendFollowUp) and the release of a
  // message held for the thread's rest (releaseHeldFollowUps): both are a message into a thread's next
  // turn, and a second copy of this path would be a second set of runtime branches to keep in step.
  function deliverFollowUp(input: z.infer<typeof FollowUpInput>, opts: DeliverFollowUpOpts = {}): Promise<void> {
    return keepFailedFollowUp(input, opts, async (openWriteAhead) => {
      // Every follow-up crosses a TYPED CONTROL CHANNEL now, never a terminal: a codex row goes to the
      // app-server bridge and a claude row to the session broker, each of which owns its own
      // steer-vs-start decision and reconnects or cold-resumes a dead session itself. Nothing types
      // into a provider TUI any more, so the capture-gated atomic paste-and-key this used to open with
      // — which existed only because Codex's TUI dropped Enter when it followed literal text in the
      // same instant — went with the transport that needed it.
      //
      // A follow-up DISABLES any snooze on this row — see wakeParkedThreadForFollowUp, which owns the
      // rule and the reasoning. Short version: re-parking after the turn you just asked for would hide
      // its own answer from the queue, so the later instruction ("now") wins over the earlier park.
      //
      // The row is bound to the CALLER's session id (origin/main's staleness guard): a stale tab must
      // not deliver a follow-up into a thread that has since been re-dispatched.
      // An EXTERNAL session — one of the human's own terminals, listed apart from the bands — is read
      // only: it has no row, so there is nothing to deliver into. Said plainly rather than through the
      // ownership guard below, whose "replaced" would send the human hunting for a newer thread.
      // (Steering one used to promote it into an ordinary thread; removed 2026-10-14.)
      if (!ctx.storage.getSession(input.slug) && ctx.tailer.foreignIds().includes(input.slug)) {
        throw new Error("This session was started outside ntwine; continue it in its own terminal")
      }
      const row = currentOwnedSession(input.slug, input.sessionId)
      // A HELD THREAD HAS NO AGENT TO DELIVER TO: its first message is what starts one, through the dispatch
      // path (startHeldThreadRow). Every sender lands here — the drawer's prompt box, a snooze carrying a
      // prompt, another thread's message — so each of them starts the held thread rather than resuming a
      // session no provider has heard of.
      if (isHeldRow(row)) {
        await startHeldThreadRow(row, input.message)
        return
      }
      if (hasPendingPermissionChange(row)) {
        throw new Error("Wait for the current permission change to finish before sending a follow-up")
      }
      // If this thread arrived via full peer sync and was last run on another machine, claim ownership
      // before opening write-ahead or launching a turn: refuses with PeerRunningError if an agent is
      // actively running there (unless forceTakeover is set), takes over immediately when idle/waiting/
      // stalled, pulls any last-second delta, and carries a one-time path-mapping note on machine switch.
      const syncClaim = opts.syncClaim
        ?? (row && ctx.peers
          ? await ctx.peers.claimForRun(ctx, row, input.forceTakeover ? { forceTakeover: true } : undefined)
          : undefined)
      // The operator's "Restart worker" verb, enforced HERE and not only in the UI that offers it: a
      // stale tab holds a button whose preconditions may have expired since it rendered.
      //
      // Both refusals THROW rather than degrading to an ordinary follow-up, because a restart that
      // quietly becomes a plain message is the worst outcome — the operator believes their worker came
      // back on the new build when it is still the old process.
      if (input.freshProcess) {
        if (!(row?.backend === "claude" && row.claude_runtime === "broker")) {
          throw new Error("Only a broker-backed Claude worker can be restarted in place")
        }
        // Running sub-agents do NOT refuse this. They used to: the completion invariant says an agent
        // runs to its terminal return, and a restart kills the parent's in-memory children. But that
        // invariant binds ntwine's OWN initiative — needsFreshProcessForLimit below still declines to
        // kill a live child when NTWINE is the one deciding to restart — and `freshProcess` is not ntwine
        // deciding, it is the operator instructing. Refusing it made the recovery verb unavailable in
        // precisely the state that motivates it: a worker wedged behind background work that will not
        // finish (maintainer 2026-08-01: "do not disable the button when there are sub-agents
        // running"). The children die; that is what the operator asked for and already knows.
      }
      // Every refusal above is a send that never started. From here on the server holds the text —
      // the write-ahead entry opens BEFORE the reopen and un-park below (the reopen's CAS can throw a
      // RetryableDeliveryError) and before any transport. A deliveryId already accounted for is a
      // replay: answer success and deliver nothing (see beginDelivery for which states count).
      if (!openWriteAhead()) return
      // Reopen an archived thread HERE, above the runtime branches, because only the LEGACY
      // fall-through reaches resumeThread (where this used to live alone). A broker-backed Claude row
      // and an app-server Codex row both return from their own branch below, so sending them a
      // follow-up used to resume the WORKER while leaving the ROW archived: the thread executed away
      // while the board read Done, and — an archived thread having no lifecycle verbs — offered no
      // Mark-as-done button to stop it. That is the state the "send a message to reopen it" readout
      // promises against, so it has to hold for every runtime. Raised 2026-07-31 against a live broker
      // thread ("showing up as done… but it is actually running actively").
      // THE GAP THE HUMAN LEFT, appended to what the worker receives — and to that ONLY. A worker has no
      // clock of its own, so an answer arriving after four hours is indistinguishable from one arriving
      // after four seconds; it will resume on a stale premise and re-run work whose result went cold.
      //
      // The BUBBLE and the delivery LEDGER keep the human's text untouched (see the `input.message`
      // uses below): what the human typed is what the board shows. Only the copy handed to the worker
      // carries the note, and the note names ntwine as its author because the message it rides on is
      // not ntwine's.
      // No note about open questions rides it any more (2026-10-14): this message passes over every
      // question open when it lands (questionPassedOver), so there is nothing for the worker to name or
      // withdraw. The cards stay answerable where they were asked.
      const gapNote = humanGapNote(Date.now(), ctx.tailer.get(input.slug)?.lastAssistantAt)
      // THE HUMAN'S REACTIONS the agent has not heard of ride this message too, BEFORE the gap note (which
      // stays last, where its stripper anchors). Marked told here, ahead of the transport: a send that then
      // fails is retried by the human, and an emoji repeated on a retry is worth less than the bookkeeping.
      const untold = ctx.storage.untoldHumanReactions(input.slug)
      const reactNote = reactionsNote(untold)
      if (untold.length) ctx.storage.markHumanReactionsTold(input.slug, Date.now())
      // A THREAD THAT JUST ARRIVED FROM ANOTHER MACHINE (thread-move.ts): its first message here says where it
      // came from and how that machine's paths map onto this one's, once. Marked told before the transport
      // for the reason the reactions are.
      // …or, once the arrival turn is queued (peer-service takeIn), the note rides that wake: a human who
      // writes before it goes out withdraws it and takes the note back, since their words are the direction.
      const moveNote = untoldMoveNote(row?.moved_from) ?? takePendingMoveArrivalNote(ctx.storage.scope, input.slug)
      if (moveNote) markMoveNoteTold(ctx.storage.scope, input.slug)
      const machineNote = moveNote ?? syncClaim?.note
      // Mid-thread pairing: warm Claude daemons, Codex, and ACP never re-read the dispatch contract, so a
      // machine paired after this thread started rides the next follow-up once as a worker-only note.
      let peersNote: string | undefined
      const livePeers = pairedMachines()
      if (row && livePeers && livePeers.peers.length > 0) {
        let told: string[] = []
        try {
          const parsed = row.peers_told ? JSON.parse(row.peers_told) : []
          if (Array.isArray(parsed)) told = parsed.filter((p): p is string => typeof p === "string")
        } catch { /* treat as empty */ }
        const toldSet = new Set(told)
        if (livePeers.peers.some((p) => !toldSet.has(p))) {
          peersNote = peersAvailableNote(livePeers.self, livePeers.peers)
          ctx.storage.setPeersTold(input.slug, livePeers.peers)
        }
      }
      // Per-turn verbosity reminder (stripped by stripFollowUpRiders) so back-and-forth turns stay
      // concise across all backends and setting changes apply immediately to warm sessions.
      const verbNote = verbosityNote(ctx.getSettings().verbosity)
      const messageForWorker = [machineNote, peersNote, input.message, reactNote, gapNote, verbNote].filter((part) => part !== undefined).join("\n\n")
      if (row) reopenArchivedThreadForFollowUp(ctx, row)
      // Un-park HERE, above the runtime branches, for the same reason the reopen is here: a broker
      // Claude row and an app-server Codex row both return from their own branch below, so anything
      // that must hold for every runtime has to run before the split.
      if (row) wakeParkedThreadForFollowUp(ctx, row)
      // Every Codex follow-up flows through the app-server bridge — no terminal composer, no queue, no
      // stale-draft class. The bridge owns the steer-vs-start decision atomically and dedups on
      // deliveryId. A LEGACY Codex row (dispatched before the cutover) is migrated on its first
      // follow-up by adopting its rollout; from then on it is an ordinary app-server thread.
      // An ACP follow-up goes to the bridge, which delivers it now, queues it behind a running turn
      // (ACP has no steer), or re-opens the session first when the child is gone (a restart). The
      // ledger entry is `delivered` or `enqueued` accordingly; a fresh ACP session id is re-pinned.
      if (row?.backend === "acp") {
        const bridge = ctx.acpBridge
        if (!bridge) throw new Error("The ACP bridge is unavailable; cannot deliver this follow-up")
        const result = await bridge.followUp({
          threadSlug: input.slug, sessionId: row.session_id, cwd: workDir,
          agentId: row.acp_agent ?? "", modelId: acpModelIdFromModel(row.model), effort: row.effort, permissionMode: workerDispatchPermission("acp", ctx.getSettings()), acpSessionId: row.agent_session_id,
          text: messageForWorker, ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
        })
        if (result.acpSessionId !== row.agent_session_id) ctx.storage.setAgentSession(input.slug, result.acpSessionId)
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        // "Interrupt and send" (⌘⏎): the message is already queued in `live.queue`, so cancelling the
        // in-flight turn (`session/cancel`) drains the whole queue into the next turn immediately.
        let preempted = false
        if (input.interrupt === true && result.state === "queued") {
          preempted = (await bridge.interruptTurn(input.slug, row.session_id, { onlyIfQueued: true })).interrupted
        }
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: result.state === "queued" && !preempted ? "enqueued" : "delivered" })
        }
        if (preempted) deliverOutstandingDeliveries(ctx.storage, input.slug)
        if (input.deliveryId || preempted) ctx.transcriptChange.emit([input.slug])
        ctx.board.refresh()
        return
      }
      if (row?.backend === "codex") {
        const bridge = ctx.codexAppServer
        if (!bridge) throw new Error("Codex app-server is unavailable; cannot deliver this follow-up")
        if (row.codex_runtime !== "app-server") {
          if (!row.agent_session_id) throw new Error("This legacy Codex thread has no resumable rollout id yet")
          await bridge.adoptExternalRollout({ threadSlug: input.slug, sessionId: row.session_id, codexThreadId: row.agent_session_id, cwd: workDir })
          ctx.storage.setCodexRuntime(input.slug, "app-server")
        }
        const binding = bridge.binding(input.slug, row.session_id)
        // Writer-yield: if the rollout shows an in-flight turn the bridge does NOT hold (it has no
        // current turn of its own), someone is driving this thread in their own terminal via
        // `codex resume`. ntwine keeps MIRRORING that turn (the tailer follows the same rollout), but it
        // must not start/steer a second turn and race two writers. Yield until the external turn rests.
        // A turn the app-server opens on its own — a codex thread goal's continuation — is NOT this
        // case: the bridge adopts it from `turn/started` (codex-app-server.ts), so it holds a current
        // turn and the follow-up steers it like any other.
        //
        // "In flight" must mean the rollout is ACTUALLY ADVANCING, not merely that it stopped
        // mid-turn: a rollout frozen by a dead app-server looks identical to an external writer from
        // here, and yielding to it left the operator unable to answer their own stalled thread at all.
        // appServerTurnStalled tells the two apart — see board.ts.
        const stalled = appServerTurnStalled(
          bridge.turnLiveness(input.slug, row.session_id),
          ctx.tailer.get(input.slug)?.lastActivityAt,
          Date.now(),
        )
        const turnLive = ctx.tailer.get(input.slug)?.turn === "in-flight" && !stalled
        if (turnLive && (!binding || binding.currentTurnId === null)) {
          // Under 160 characters: sendEagerFollowUp toasts this after "Steer failed — " and cuts the rest.
          throw new Error("This thread is being driven outside ntwine. Wait for that turn to end, then resend.")
        }
        if (!binding || binding.state !== "active") {
          await bridge.resumeOwnedSession(input.slug, row.session_id)
        }
        await bridge.followUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          text: messageForWorker,
          deliveryId: input.deliveryId,
          model: row.model ?? undefined,
          effort: row.effort ?? undefined,
        })
        // Codex gets a ledger entry too — as SERVER TRUTH for the just-sent bubble, not as a delivery
        // guess: the bridge already dedups on deliveryId and its return IS the receipt. Without it the
        // ONLY thing rendering a just-sent codex steer is the client's optimistic bubble, and
        // mergeOptimistic's ghost floor retires that once the transcript advances 60s past it —
        // measured against ntwine's own delivery records, 8 of 75 codex sends took longer than that to
        // appear in the rollout (steers at 71s, 212s and 4.6h), so the message could vanish from the
        // drawer entirely. The tailer drops the item the moment the rollout materialises the message.
        //
        // `delivered`, not `enqueued`: the receipt names the turn this message steered or STARTED, so
        // by the time followUp returns the model is already working on it — codex has no queue for it
        // to sit in. Rendering it gray for the rollout's whole materialization window (p50 3.3s,
        // tails past an hour) is exactly the "still looks enqueued while the agent is answering it"
        // report. `delivered` also never ages into the amber "no receipt" warning, which would be
        // meaningless on a thread whose transport acknowledges every send.
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: "delivered" })
          // The ledger is not JSONL bytes, so nothing else pushes a transcript frame for it — emit one
          // now so the bubble (and its un-grayed state) reaches subscribed tabs immediately instead of
          // riding the next byte-driven refresh.
          ctx.transcriptChange.emit([input.slug])
        }
        ctx.board.refresh()
        return
      }
      // Claude session-broker follow-up: a broker-backed claude row owns a DETACHED daemon, so its
      // follow-up is a message on that daemon's own control channel and nothing else can reach it.
      // Route through the bridge — it reconnects the live daemon's socket (context intact) or
      // cold-resumes a dead one. Branch on the ROW's runtime (not the flag): a row dispatched via the
      // broker must always be served via the broker. The worker system prompt is rebuilt so a cold
      // resume re-applies it (ignored when the daemon is still alive).
      if (row?.backend === "claude" && row.claude_runtime === "broker") {
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot deliver this follow-up")
        // Replay guard: `openWriteAhead` above already answered success for a deliveryId the ledger
        // accounts for. This branch once had no guard at all — a replayed deliveryId sent the message
        // a SECOND time — and it matters more now that the deliveryId IS the SDK input uuid: the SDK
        // rejects an id that is still outstanding, so a replay would surface as an error on the
        // operator's send instead of the no-op it should be.
        const appendSystemPrompt = [
          loadWorkerPrompt("claude", workerCapabilities(ctx.editors, workDir)),
          scratchpadOrientation(row.session_id, "claude", workerScratchPath(ctx.project, row.session_id)),
          ntwineConfigBlock(ctx.project.dir),
          deadlineSection(row),
          verbosityPromptBlock(ctx.getSettings().verbosity),
        ].filter(Boolean).join("\n\n")
        // Is this thread MID-TURN right now? Sampled BEFORE the bridge call on purpose: a cold resume
        // takes seconds, and by the time it returns the turn this very message started reads as
        // in-flight — which would gray the one send that is provably being read. The tailer's `turn`
        // already folds in the runtime's own liveness. Unknown telemetry (a row not yet primed after a
        // server boot) defaults to mid-turn — the conservative direction, since the gray bubble is
        // honest for a queued send and merely late for a delivered one.
        const midTurn = (ctx.tailer.get(input.slug)?.turn ?? "in-flight") === "in-flight"
        // THE UPGRADE AT COMPACTION (claude-model-upgrade.ts): a thread that compacted on an edition its
        // family has since moved past takes this message in a fresh process, forked from the current pin.
        // Only at rest — the gate refuses a turn in flight, a sub-agent, a shell, an approval or an
        // undelivered send, so a steer never restarts anything.
        const upgradeCandidate = claudeUpgradeCandidate({ stateDir: ctx.project.stateDir, projectId: ctx.project.id, storage: ctx.storage, telemetry: ctx.tailer.get(input.slug) }, row)
        const upgrade = upgradeCandidate
          ? claudeModelUpgradeDue(upgradeCandidate, { catalogue: peekClaudeModels(), nowMs: Date.now(), serverStartedAtMs: SERVER_STARTED_AT_MS })
          : undefined
        if (upgrade?.due) ntwineLog.info("server", `${input.slug}: compacted on ${upgrade.from}; this follow-up starts a fresh worker on ${upgrade.to}`)
        await bridge.followUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          cwd: workDir,
          text: messageForWorker,
          // Rides through to the SDK as this input's uuid, which the SDK echoes back on the record
          // that delivers it — the ledger then correlates by identity rather than by text.
          deliveryId: input.deliveryId,
          // A persisted per-thread mode, or the dispatch floor for a row that has none — see
          // coldResumePermission for why a legacy row must not fall through to the bridge's `"default"`.
          permissionMode: coldResumePermission(row, ctx.getSettings()),
          appendSystemPrompt,
          model: row.model ?? undefined,
          effort: row.effort ?? undefined,
          // The pause card's "Continue now" is the same act as the scheduler's auto-resume, so it
          // needs the same treatment: while the process is still latched on its own 429, delivering
          // into it does nothing at all. Restart it instead — otherwise the button is a no-op and
          // reads as ntwine having ignored the click.
          //
          // `input.freshProcess` is the operator asking for it OUTRIGHT (the "Restart worker" verb),
          // which the server cannot derive: only the human knows they want the worker back on a newer
          // build. It is OR'd in rather than replacing the derivation, so a restart clicked on a
          // limit-latched thread still behaves. The live-sub-agent refusal above applies to both.
          freshProcess: input.freshProcess === true || upgrade?.due === true || needsFreshProcessForLimit(
            ctx.tailer.get(input.slug)?.limitFault,
            Date.now(),
            mayHaveLiveBackgroundWork(ctx.tailer.get(input.slug)),
          ),
        })
        // `exited` records a deliberate stop (a dismiss, a retire, a hibernation). The bridge just
        // accepted this send — it reconnected the live daemon or cold-resumed a dead one — so the stop
        // is over, and the column has to say so. Nothing cleared it before: `beginRuntimeGeneration`
        // is the only other writer of `exited = 0` and no path calls it, so a thread resumed by a
        // follow-up kept `exited = 1` for as long as it then ran (four of them on 2026-09-03, each
        // hours into a resumed task). The board derives a broker row's liveness live and never
        // showed it, but every direct reader of the row — the CLI, a diagnostic, the next
        // engineer — believed the column. Same CAS as every other row write: a replaced owner
        // observes zero changes.
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        // The ledger's RELIABILITY half died with the terminal transport — the stuck-composer flush and
        // the screen-inspected receipt were the only things it bought, and both were skipped for a
        // headless row even then; no delivery marker is stamped either, because nothing rewrites bytes
        // on the way to the SDK. But its RENDERING half applies here exactly as it does to codex:
        // until the JSONL carries the message, the only thing showing the human their own just-sent
        // steer is the client's optimistic bubble, and mergeOptimistic's ghost floor retires that once
        // the transcript advances 60s past it. So the write-ahead entry settles here into a receipted
        // state; the SDK call returning IS the receipt, which also keeps it out of the amber "no receipt" state that would be meaningless
        // on a thread whose transport acknowledges every send. The tailer drops it as soon as the
        // record lands.
        //
        // WHICH state depends on whether anything was ahead of it. Mid-turn, the SDK genuinely queues
        // the message until the next sampling boundary — that is what the gray bubble is FOR, so it
        // opens `enqueued`. With no turn in flight (a rested thread, above all one whose hibernated
        // daemon this send just cold-resumed) the message is what STARTS the next turn, and graying
        // it renders the one send the agent is provably reading as "still enqueued" for the whole
        // resume-and-first-record window (~3s on a small session, longer on a big one). It opens
        // `delivered` and renders as an ordinary bubble — which also keeps the daemon-death retire
        // sweeps from dropping it mid-cold-resume, a race that made a just-sent message vanish from
        // the chat for the resume's whole duration (observed live: rendered at +0.2s, gone from
        // +0.3s to +2.3s, back at +2.3s). A `freshProcess` restart is delivered by the same logic:
        // the old process's turn died with it and this message opens the new one's first turn.
        // A restart RETIRED the process every earlier outstanding send was handed to, so those sends
        // are dead and their queued bubbles are now claims about a process that no longer exists.
        // Clear them here, BEFORE this restart's own entry is opened, so the continuation is the only
        // thing left queued. Without this they linger the rest of the hour and cannot be dismissed by
        // hand — the unqueue click asks the NEW daemon about a uuid it never heard of and answers
        // "Too late — that message has already left the queue", which is exactly backwards.
        if (input.freshProcess) retireOutstandingDeliveries(ctx.storage, input.slug)
        // "Interrupt and send": preempt whatever the worker is doing so it reads this NOW. Strictly
        // AFTER the delivery above, and that order is the whole mechanism — the SDK's interrupt
        // aborts the turn without discarding queued inputs (its receipt reports `still_queued`), so
        // a message queued first is what the next turn opens on. Interrupting first would abort into
        // an empty queue and the message would merely start an ordinary new turn.
        //
        // Measured live (_live_broker_interrupt_send.mts) against a real 90s tool call in flight:
        // 94.4s without it, seconds with it, and the session takes ordinary follow-ups afterwards.
        //
        // THE INTERRUPT ALSO ENDS EVERY BACKGROUND SUB-AGENT, and the runtime tells the worker nothing
        // (interrupt-ended.ts). Snapshot the running children BEFORE the frame goes out, so the note can
        // name exactly the ones the tailer then sees end — fire-and-forget, after the send succeeded.
        const childrenBefore = input.interrupt === true ? runningSubAgentsOf(ctx.tailer.get(input.slug)) : []
        const preempted = input.interrupt === true && bridge.interruptTurn({ threadSlug: input.slug, sessionId: row.session_id })
        if (preempted) {
          void noteSubAgentsEndedByInterrupt(
            { tailer: ctx.tailer, storage: ctx.storage, log: (line) => ntwineLog.info("interrupt", line) },
            { slug: input.slug, sessionId: row.session_id, before: childrenBefore, interruptedAtMs: Date.now() },
          )
        }
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, {
            id: input.deliveryId,
            text: input.message,
            state: midTurn && input.freshProcess !== true ? "enqueued" : "delivered",
          })
        }
        // A landed interrupt frees the WHOLE queue — the next turn opens on it — so nothing outstanding
        // is still waiting to be read, this send included. Flipping it here rather than in the `state`
        // above is what covers the sends already queued AHEAD of this one, which the same interrupt
        // also delivers.
        if (preempted) deliverOutstandingDeliveries(ctx.storage, input.slug)
        // The ledger is not JSONL bytes, so nothing else pushes a transcript frame for it — emit one
        // now so the bubble (gray or delivered) reaches subscribed tabs immediately instead of
        // riding the next byte-driven refresh.
        if (input.deliveryId || preempted) ctx.transcriptChange.emit([input.slug])
        ctx.board.refresh()
        return
      }
      // Idempotency for a REPLAYED deliveryId is `openWriteAhead` above: an accepted send answers
      // success and injects nothing.
      //
      // What actually guarantees the retry loop cannot double-send is the CLASSIFICATION, not that
      // check: the client only replays an error typed RetryableDeliveryError, and every such throw is
      // raised strictly upstream of the first write to the worker, so a replayed send never had a first
      // copy to duplicate — which is also the only reason beginDelivery lets a `retryable` entry be
      // re-opened under the same id. A throw misclassified as retryable AFTER an injection would
      // therefore double-send on the replay. Keeping every retryable throw pre-injection is
      // load-bearing, not optional.
      // The LEGACY fall-through: a claude row that is not broker-backed, i.e. one dispatched before the
      // cutover. The deliveryId rides along because the old terminal transport stamped each send with
      // an invisible marker (delivery-marker.ts) — that is what let the tailer confirm delivery by
      // IDENTITY instead of by comparing prose a paste channel was free to rewrite. Codex never takes
      // this path, and ntwine has no transport left for the rows that do: resumeThread refuses every one
      // of them by design (see resume.ts), so this is a loud backstop, not a delivery.
      resumeThread({ project: ctx.project, storage: ctx.storage, board: ctx.board, getSettings: ctx.getSettings, backendFor: ctx.backendFor }, input.slug, messageForWorker,
        input.deliveryId && row?.backend !== "codex" ? input.deliveryId : undefined,
        // "Continue now" on a limit-paused legacy thread relaunches it, for the same reason the broker
        // branch above swaps its process: the running one is not listening.
        {
          freshProcess: needsFreshProcessForLimit(
            ctx.tailer.get(input.slug)?.limitFault,
            Date.now(),
            mayHaveLiveBackgroundWork(ctx.tailer.get(input.slug)),
          ),
        })
      // Injection accepted → open a delivery-ledger entry (Claude rows only; Codex has its own durable
      // queue above). From here the send is a tracked state machine: the tailer correlates the JSONL
      // evidence and the transcript projection renders the queued bubble as SERVER truth — reload-safe,
      // consumed by the client's optimistic copy via this deliveryId instead of by text match.
      if (input.deliveryId && row?.backend !== "codex") {
        appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message })
      }
      ctx.board.refresh()
    })
  }

  // THE SERVER OWNS A STEER'S TEXT FROM THE MOMENT IT ARRIVES (delivery-ledger.ts, "WRITE-AHEAD").
  //
  // `deliver` runs the whole follow-up. Once its guards have passed it calls `open()`, which writes the
  // `sending` entry BEFORE any transport is touched and answers false for a deliveryId that is already
  // accounted for (the replay no-op every branch used to spell as its own `hasDelivery` check). From
  // then on a throw can no longer take the words with it: the entry turns `failed` with the error, and
  // the error is tagged `deliveryKept` so the client knows the server has them and does not ALSO push
  // them back into the prompt box — whose draft, sessionStorage at the time, is exactly the copy a
  // browser restart destroyed (2026-09-30: a ~4,000-character dictated steer, lost when a cold resume
  // threw and Chrome then restarted). The draft is localStorage since 2026-10-11 and survives that
  // restart, but it is still one browser's copy; the server's is the one every device can reach.
  //
  // A throw BEFORE `open()` — a stale session, a pending permission change, a refused restart — leaves
  // nothing on the server. Those are clean refusals of a send that never started, and the client hands
  // the text back to the prompt box as it always has.
  async function keepFailedFollowUp(
    input: z.infer<typeof FollowUpInput>,
    opts: { release?: boolean },
    deliver: (open: () => boolean) => Promise<void>,
  ): Promise<void> {
    let opened = false
    const open = (): boolean => {
      if (!input.deliveryId) return true
      if (beginDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, supersedes: input.supersedes, release: opts.release }) === "duplicate") return false
      opened = true
      // The ledger is not JSONL bytes: push the frame now, so the server's own bubble (and the removal
      // of a superseded failed one) reaches every tab before the transport is even called.
      ctx.transcriptChange.emit([input.slug])
      return true
    }
    try {
      await deliver(open)
    } catch (error) {
      if (opened && input.deliveryId) {
        const retryable = (error as { retryableDelivery?: unknown } | null)?.retryableDelivery === true
        const message = error instanceof Error ? error.message : String(error)
        if (recordDeliveryFailure(ctx.storage, input.slug, input.deliveryId, { error: message, retryable })) {
          ntwineLog.warn("server", `${input.slug}: follow-up ${input.deliveryId} failed and is kept for the operator: ${message}`)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          if (error && typeof error === "object") Object.defineProperty(error, "deliveryKept", { value: true, enumerable: false })
        }
      }
      throw error
    }
  }

  // SETTLE REGISTERED ANSWERS — the row write `answerQuestions` and the prompt box's Send share. Returns
  // what was stored for each question that was still open or is being changed, in the order given; a
  // question that was dismissed or withdrawn, or a write that lost a race, contributes nothing.
  //
  // A SECRET'S VALUE STOPS HERE. It is served once, from memory, through its pipe (secret-files.ts), and
  // the row — which the settled card, the in-flight card and the worker's message all read — keeps only
  // the path. Nothing below this ever holds the value. A blank one answers nothing: the request stays
  // open rather than handing the worker an empty read.
  //
  // `delivered` says the CALLER is delivering these itself, in the same call (the follow-up path), so
  // the scheduler's answer wake must not also carry them.
  function settleQuestionAnswers(slug: string, answers: readonly QuestionAnswer[], now: number, opts: { delivered?: boolean } = {}): QuestionAnswer[] {
    const settled: QuestionAnswer[] = []
    for (const answer of answers) {
      // Scoped by reading the row first: an id belonging to another thread answers nothing here.
      const q = ctx.storage.getThreadQuestion(answer.questionId)
      if (!q || q.thread_slug !== slug) continue
      if (q.state !== "answered" && q.state !== "open") continue
      // `changed` is the server's to say (below), never the client's.
      const { changed: _client, ...given } = answer
      let stored: QuestionAnswer = given
      if (parseQuestionSpec(q.spec)?.secret) {
        const value = answer.text?.trim() ?? ""
        if (!value) continue
        const path = serveSecret(ctx.project.stateDir, slug, q.id, value)
        stored = { questionId: answer.questionId, question: answer.question, chosen: [], text: secretAnswerText(path) }
      }
      // A CHANGED ANSWER (the card's Change on an answered question). It replaces the stored one and is
      // delivered again; it says so only when the worker may already have the old one — received, or
      // riding a delivery already offered — since one it never saw is simply replaced.
      if (q.state === "answered") {
        const prior = parseStoredAnswer(q.answer)
        const changed = q.delivered === 1 || q.delivery_id != null || prior?.changed === true
        stored = changed ? { ...stored, changed } : stored
        if (!ctx.storage.reviseThreadQuestionAnswer(answer.questionId, JSON.stringify(stored), now)) continue
      } else if (!ctx.storage.answerThreadQuestion(answer.questionId, JSON.stringify(stored), now)) continue
      if (opts.delivered) ctx.storage.markSettlementDelivered(answer.questionId)
      settled.push(stored)
    }
    return settled
  }

  // AN ANSWERED MCP SERVER REQUEST IS A GRANT (mcp-requests.ts), carried out before the answer is handed
  // to the worker, so the turn that reads "allowed" already has the tools. A failure is logged and not
  // thrown: the answer stands, and a thread grant still mounts at the thread's next fork.
  async function applyMcpGrants(slug: string, settled: readonly QuestionAnswer[]): Promise<void> {
    for (const answer of settled) {
      const q = ctx.storage.getThreadQuestion(answer.questionId)
      const granted = q ? mcpGrantOf(q) : undefined
      if (!granted) continue
      const cwd = workDirOf(ctx.project)
      try {
        if (granted.grant === "project") {
          const server = userScopeStdioServers()[granted.name]
          if (!server) throw new Error(`the user scope no longer defines "${granted.name}"`)
          await grantMcpToProject(resolveClaudeExecutableAbsolute(undefined), cwd, granted.name, server)
        }
        const row = ctx.storage.getSession(slug)
        if (row && ctx.claudeBroker) await ctx.claudeBroker.mountMcpServer({ threadSlug: slug, sessionId: row.session_id, name: granted.name })
      } catch (error) {
        ntwineLog.warn("server", `${slug}: MCP grant for ${granted.name} (${granted.grant}): ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  // THE PROMPT BOX'S ONE SEND (maintainer 2026-10-11). Three things the operator's follow-up can now be,
  // all of which end in the same deliverFollowUp:
  //
  //  • WITH ANSWERS — the staged answers to registered questions travel in this message. They are
  //    settled first and composed above the typed text, so the worker reads one turn: what was asked,
  //    what was answered, and the note that came with it.
  //  • TO THE QUEUE (`hold`) — mid-turn, the message is written to the ledger as `held` and nothing is
  //    handed to any transport; releaseHeldFollowUps delivers it when the thread rests. At rest there is
  //    nothing to wait for and it is an ordinary send.
  //  • neither — exactly the follow-up it always was.
  //
  // A REPLAY of the same deliveryId must deliver the SAME words, and by then the questions are settled
  // and would compose to nothing. The ledger entry the first attempt opened holds the composed text, so
  // a replay reads it from there instead of composing again.
  async function sendFollowUp(input: z.infer<typeof FollowUpInput>): Promise<void> {
    const answers = input.answers ?? []
    let message = input.message
    let preClaimed: { note?: string } | undefined
    const replay = input.deliveryId ? deliveryItem(ctx.storage, input.slug, input.deliveryId) : null
    if (replay) {
      message = replay.text
      // A held entry is already where a replayed "Send to queue" wanted it.
      if (replay.state === "held") return
    } else if (answers.length > 0) {
      // The refusals deliverFollowUp opens with, run BEFORE the rows are settled: a send it would refuse
      // must not leave the questions answered with nothing on its way to the worker.
      const row = currentOwnedSession(input.slug, input.sessionId)
      if (hasPendingPermissionChange(row)) {
        throw new Error("Wait for the current permission change to finish before sending a follow-up")
      }
      if (ctx.peers && !isHeldRow(row)) {
        preClaimed = await ctx.peers.claimForRun(ctx, row, input.forceTakeover ? { forceTakeover: true } : undefined)
      }
      const settled = settleQuestionAnswers(input.slug, answers, Date.now(), { delivered: true })
      await applyMcpGrants(input.slug, settled)
      if (settled.length > 0) {
        message = withAnswersNote(questionAnswerMessage(settled), input.message)
        ctx.board.refresh()
      }
    }
    // Nothing typed and every question already settled elsewhere (a second tab beat this one): the
    // answers are with the worker, and there is nothing left to say.
    if (!message.trim()) {
      if (answers.length > 0) return
      throw new Error("There is nothing to send")
    }
    const send: z.infer<typeof FollowUpInput> = { ...input, message, answers: undefined, hold: undefined }
    if (input.hold && !input.interrupt && !input.freshProcess && !replay) {
      const row = ctx.storage.getSession(input.slug)
      // Only a turn the tailer can SEE running is worth waiting behind. Unknown telemetry sends now: a
      // message delivered early is a steer, a message held for a rest that never registers is lost time.
      if (row && row.session_id === input.sessionId && ctx.tailer.get(input.slug)?.turn === "in-flight") {
        const id = input.deliveryId ?? randomUUID()
        if (holdDelivery(ctx.storage, input.slug, { id, text: message })) {
          watchHeld(input.slug)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          return
        }
      }
    }
    return deliverFollowUp(send, preClaimed ? { syncClaim: preClaimed } : undefined)
  }

  // RELEASE WHAT NTWINE IS HOLDING FOR THIS THREAD'S REST, oldest first, through the ordinary follow-up
  // path and under each message's own id — so the gray bubble the operator has been looking at is the
  // one that becomes the delivered message. The first one opens the next turn; any after it land in
  // that turn as it starts, in order.
  //
  // `force` is the operator's "send now" on a held bubble: the turn is still running and they want it
  // read anyway, so it goes in as the steer it would have been.
  //
  // A release that throws leaves that message `failed` with its words kept (keepFailedFollowUp), which
  // is the same Retry / Edit / Dismiss the operator gets for any send that did not land.
  const releasingHeld = new Set<string>()
  async function releaseHeldFollowUps(slug: string, opts: { force?: boolean } = {}): Promise<number> {
    if (releasingHeld.has(slug)) return 0
    const row = ctx.storage.getSession(slug)
    if (!row) { heldSlugs.delete(slug); return 0 }
    const held = heldDeliveries(ctx.storage, slug)
    if (held.length === 0) { heldSlugs.delete(slug); return 0 }
    if (!opts.force && ctx.tailer.get(slug)?.turn === "in-flight") return 0
    if (hasPendingPermissionChange(row)) return 0 // the sweep comes back for it
    releasingHeld.add(slug)
    let released = 0
    try {
      for (const item of held) {
        try {
          await deliverFollowUp({ slug, sessionId: row.session_id, message: item.text, deliveryId: item.id }, { release: true })
          released++
        } catch (error) {
          ntwineLog.warn("server", `${slug}: releasing held follow-up ${item.id} failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } finally {
      releasingHeld.delete(slug)
    }
    return released
  }

  // WHEN a held message is released. The tailer's in-flight → idle edge is the moment the operator
  // asked for, and it is published on the bus as the turn-done notification — deferred one macrotask
  // here because the tailer publishes it BEFORE it writes the new turn state the release reads.
  //
  // The edge alone is not enough: a server restart during the hold comes back to a thread that may
  // already be at rest, with no edge left to fire. So every thread with something held is also swept
  // on a slow clock — seeded from the rows at boot, and running only while anything is held.
  const heldSlugs = new Set<string>()
  let heldSweep: ReturnType<typeof setInterval> | null = null
  const HELD_SWEEP_MS = 5_000
  function watchHeld(slug: string): void {
    heldSlugs.add(slug)
    if (heldSweep) return
    heldSweep = setInterval(() => {
      for (const held of [...heldSlugs]) void releaseHeldFollowUps(held)
      if (heldSlugs.size === 0 && heldSweep) { clearInterval(heldSweep); heldSweep = null }
    }, HELD_SWEEP_MS)
    heldSweep.unref?.()
  }
  // createRouter reads its context lazily everywhere else, and a focused test harness builds a partial
  // one; this is its only eager read, so it tolerates these two pieces being absent or inert (app.test.ts
  // hands in a stub whose every method answers nothing).
  const bootRows: unknown = typeof ctx.storage?.allSessions === "function" ? ctx.storage.allSessions() : null
  for (const row of Array.isArray(bootRows) ? (bootRows as ReturnType<typeof ctx.storage.allSessions>) : []) {
    if (row.delivery_ledger?.includes('"held"') && heldDeliveries(ctx.storage, row.slug).length > 0) watchHeld(row.slug)
  }
  ctx.bus?.subscribe((event) => {
    if (event.type !== "notify" || event.kind !== "turn-done" || !heldSlugs.has(event.slug)) return
    setTimeout(() => void releaseHeldFollowUps(event.slug), 0).unref?.()
  })

  // The two checks both recurring-prompt writers owe, shared so the operator's path and the worker's
  // can never disagree about what a valid arming is.
  //
  // A cadence is required when — and only when — the HEARTBEAT is on: a schedule nobody chose is
  // exactly the ambiguity the minutes field exists to remove, while a prompt that only fires on rest has
  // no cadence to name. Arming an ARCHIVED thread is refused, but only when a mechanism is actually on;
  // clearing one, or parking the text with both mechanisms off, stays allowed on a shelved thread.
  interface RecurringPromptWrite {
    prompt: string | null
    stopHook: boolean
    heartbeat: boolean
    postCompaction: boolean
    intervalSeconds?: number
  }
  function assertRecurringPromptArmable(
    input: RecurringPromptWrite,
    row: Pick<SessionRow, "state" | "archived">,
  ): void {
    if (input.prompt === null) return
    if (input.heartbeat && input.intervalSeconds === undefined) {
      throw new Error("`intervalSeconds` is required when the heartbeat is on")
    }
    if ((input.stopHook || input.heartbeat || input.postCompaction) && (row.state === "archived" || row.archived === 1)) {
      throw new Error("Reopen this thread before arming a recurring prompt")
    }
  }
  // The stored cadence. Dropped when the prompt is cleared, and KEPT when only the heartbeat is off —
  // the panel has to read back the interval that switching it on again would use.
  function recurringIntervalMs(input: RecurringPromptWrite): number | null {
    if (input.prompt === null || input.intervalSeconds === undefined) return null
    return input.intervalSeconds * 1000
  }
  // The Goal's LIMITS in storage's shape. `undefined` passes through as "keep what the row holds" — the
  // browser and the worker both send explicit values, and only a caller that predates limits omits them.
  function recurringLimits(input: { maxRuns?: number | null; forSeconds?: number | null }): Pick<RecurringWrite, "maxRuns" | "forMs"> {
    return {
      maxRuns: input.maxRuns,
      forMs: input.forSeconds === undefined ? undefined : input.forSeconds === null ? null : input.forSeconds * 1000,
    }
  }

  // A thread's ARMED one-off timers, in the shape the worker's tool reads back. Instants are epoch ms in
  // the table and ISO on the wire, converted here so the row, the delivered trailer and the tool's own
  // output all name the same string.
  // A thread's ARMED PR watchers, in the shape the worker's tool and the board both read. Each carries
  // the PR's last-polled checks/mergeability, so the tool's read-back and the resting card's row cannot
  // disagree about the same PR — they are one projection of one book.
  /** The thread's deadline as both deadline RPCs answer it. */
  function deadlineView(slug: string): ThreadDeadlineView | null {
    return deadlineViewOf(ctx.storage.getSession(slug)) ?? null
  }

  /** Tell the worker the HUMAN moved its clock — the one change it did not make and cannot otherwise see
   *  (its system prompt states the deadline as of the last time it was composed). Mid-turn, like a typed
   *  steer; scheduler `deadline-notice:` has the delivery rules. A thread that has not started has no
   *  worker to tell: its first prompt will carry the deadline. */
  // `target`: the project the thread lives in — another tenant's for setRunningDeadlines, this one otherwise.
  function noticeDeadline(slug: string, change: Parameters<typeof deadlineNoticeMessage>[0], nowMs: number, target: AppContext = ctx): void {
    const row = target.storage.getSession(slug)
    if (!row || row.state === "archived" || row.archived === 1 || isHeldRow(row)) return
    enqueueDeadlineNoticeWake(target.storage, {
      slug,
      sessionId: row.session_id,
      setAt: change.kind === "set" ? row.deadline_set_at ?? null : null,
      message: deadlineNoticeMessage(change, nowMs),
      nowMs,
    })
  }

  // THE CHANGE REACHES THE THREAD'S RUNNING CHILDREN TOO — its sub-agents, their descendants, its Workflow
  // agents — through their mailboxes (agent-inbox.ts). A child gets its share of the limit the way a fresh
  // dispatch would (`childDeadlineMs`: the parent's remaining time minus a reserve to fold the result in),
  // and the user's note verbatim. Before this a limit reached only the parent, and on 2026-10-08 four
  // parents handed off in under a minute while twelve children ran on unaware. Returns how many it reached.
  // ONE running child's mailbox, by the id the directory and the drawer name it with: a Workflow agent's own
  // id, or a sub-agent's dispatch id, translated to the runtime agent id its box is keyed by.
  function childMailbox(slug: string, id: string): { sessionDir: string; agentId: string } | undefined {
    const info = ctx.tailer.subAgent(slug, id)
    if (!info || info.state === "done") return undefined
    if (info.workflowAgent) return { sessionDir: workflowSessionDir(info.workflowAgent.runDir), agentId: id }
    return info.taskId ? ctx.tailer.liveMailboxes?.(slug).find((m) => m.agentId === info.taskId) : undefined
  }

  function reachChildren(target: AppContext, slug: string, change: { kind: "set"; atMs: number; note?: string } | { kind: "cleared"; by?: "human" | "worker" }, nowMs: number): number {
    let reached = 0
    for (const child of target.tailer.liveMailboxes?.(slug) ?? []) {
      try {
        if (change.kind === "cleared") {
          const lifted = setChildDeadline(child.sessionDir, child.agentId, null, nowMs)
          if (!lifted) continue
          // A child left with its dispatcher's own limit is told so by its hook's introduction instead.
          const lead = change.by === "worker" ? "The time limit on this work was removed." : "The user removed the time limit on this work."
          if (lifted === "lifted") postToAgentInbox(child.sessionDir, child.agentId, { from: "operator", text: `${lead} Carry on to the best result, not to a clock.` })
        } else {
          const ceilingMs = childDeadlineMs({ nowMs, parentDeadlineMs: change.atMs }) ?? change.atMs
          const moved = setChildDeadline(child.sessionDir, child.agentId, ceilingMs, nowMs)
          if (change.note) postToAgentInbox(child.sessionDir, child.agentId, { from: "operator", text: `Sent with a time limit on this work:\n\n${change.note.split("\n").map((line) => `> ${line}`).join("\n")}` })
          else if (!moved) continue
        }
        reached++
      } catch {
        // One child's box that cannot be written is that child unreached, not a failed request.
      }
    }
    return reached
  }

  /** One command watch as the worker reads it back. Its last check rides along, because "armed, 14 checks,
   *  last one exited 127" is the difference between a wait that is healthy and one that never will pass. */
  function commandWatchView(w: CommandWatchRow): CommandWatchView {
    return {
      id: w.id,
      command: w.command,
      every: formatCommandWatchDuration(w.every_ms),
      state: w.state,
      createdAt: new Date(w.created_at).toISOString(),
      expiresAt: new Date(w.expires_at).toISOString(),
      runs: w.runs,
      ...(w.last_run_at !== null && w.last_outcome
        ? { lastRun: { at: new Date(w.last_run_at).toISOString(), outcome: w.last_outcome, exitCode: w.last_exit, output: w.last_output ?? "" } }
        : {}),
    }
  }
  function armedCommandWatchViews(slug: string): CommandWatchView[] {
    return ctx.storage.listCommandWatches(slug, { armedOnly: true }).map(commandWatchView)
  }

  function armedPrWatchViews(slug: string): PrWatchView[] {
    const github = readGithubStatusBook(ctx.storage.getSetting(GITHUB_STATUS_SETTING))
    const issues = readGithubIssueStatusBook(ctx.storage.getSetting(GITHUB_ISSUE_STATUS_SETTING))
    return ctx.storage.listPrWatches(slug, { armedOnly: true }).map((w) => {
      const target = `${w.owner}/${w.repo}#${w.number}`
      const kind = w.kind === "issue" ? "issue" as const : "pull" as const
      return {
        id: w.id,
        target,
        kind,
        state: w.state,
        createdAt: new Date(w.created_at).toISOString(),
        ...(kind === "pull" && github[target] ? { github: github[target] } : {}),
        ...(kind === "issue" && issues[target] ? { issue: issues[target] } : {}),
      }
    })
  }

  // A thread's ARMED watches on its own running work, in the shape `watch`/`unwatch` read back.
  //
  // The LABEL is re-resolved from live telemetry on every read rather than stored beside the row. A
  // stored label would be a copy of a name the runtime owns, and it would go stale the moment the op
  // it names ends — leaving a read-back that confidently names work that is over. Re-resolving means
  // the label is either current or absent, and absent is the honest answer.
  // A stored question's spec, or undefined when the row predates a schema change or was written by
  // hand. Undefined is rendered as "unreadable" rather than thrown: one bad row must not blank a card
  // carrying three good ones.
  function parseQuestionSpec(spec: string): AskedQuestion | undefined {
    try {
      const parsed = AskedQuestionSchema.safeParse(JSON.parse(spec))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  // One answer as the audit trail records it (audit.ts): what was chosen and typed, as digests. A
  // SECRET's value is not recorded at all, not even hashed — a short credential's SHA-256 would only
  // hand whoever reads the log something to brute-force.
  function answerDigest(slug: string, answer: AnswerQuestionsInput["answers"][number]): Record<string, unknown> {
    const q = ctx.storage.getThreadQuestion(answer.questionId)
    if (q?.thread_slug === slug && parseQuestionSpec(q.spec)?.secret) return { questionId: answer.questionId, secret: true }
    return {
      questionId: answer.questionId,
      ...(answer.chosen.length > 0 ? { chosen: textDigest(answer.chosen.join("\n")) } : {}),
      ...(answer.text ? { text: textDigest(answer.text) } : {}),
      ...(answer.followUps?.length ? { followUps: answer.followUps.length } : {}),
    }
  }

  function parseStoredAnswer(raw: string | null): SettledQuestionView["answer"] | undefined {
    if (!raw) return undefined
    try {
      const parsed = QuestionAnswerSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  // This thread's OPEN questions, in the shape the worker's read-back, the board and the card all use —
  // each one the human typed past flagged `passedOver` (shared questionPassedOver).
  function openQuestionViews(slug: string): RegisteredQuestionView[] {
    const lastHumanAt = ctx.tailer.get(slug)?.lastHumanAt
    const out: RegisteredQuestionView[] = []
    for (const q of ctx.storage.listThreadQuestions(slug, { openOnly: true })) {
      const spec = parseQuestionSpec(q.spec)
      if (!spec) continue
      out.push({ ...questionView(slug, q.id, spec, q.asked_at), ...(questionPassedOver(q, spec, lastHumanAt) ? { passedOver: true as const } : {}) })
    }
    return out
  }

  /** The open questions HOLDING this thread — every open one the human has not typed past, until it is
   *  answered, dismissed or withdrawn. What `done` refuses on. */
  function heldQuestions(slug: string): { id: string; question: string }[] {
    return openQuestionViews(slug).flatMap((q) => (q.passedOver ? [] : [{ id: q.id, question: q.spec.question }]))
  }

  /** Question text with case, punctuation and spacing folded away — the "same words" a repeat is matched on. */
  function foldQuestionText(s: string): string {
    return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  }

  /** The question on this thread that `q` would RE-ASK, if any, matched on its question text with case,
   *  punctuation and spacing folded away. Three count, and none is a guess about what the human meant:
   *
   *    · the HUMAN DISMISSED it — the × says "decide it yourself", and the answer row says "do not re-ask";
   *    · the WORKER WITHDREW it after the human's newest TYPED turn — the pivot the worker itself declared
   *      on reading that message. A withdrawal from before that turn was the worker's own call about its
   *      own work, and the human has spoken since, so it may ask again;
   *    · it is still OPEN and the human TYPED PAST it (2026-10-14, questionPassedOver) — its card is still
   *      answerable where it was asked, so asking it again would only pull a copy down under the human's
   *      newest message, the thing the maintainer ruled out ("not re-asked if the user moves on").
   *
   *  The second one is what stops the failure d76c845d refused in the first place: a worker `unask`ing
   *  the cards the human's message made moot and re-registering them word for word under it. Text only,
   *  not option labels: two different questions routinely share "Yes"/"No" or "Push it"/"Keep it local",
   *  and refusing those is worse than missing a reworded re-ask, which the contract already rules out. */
  function pivotTwin(slug: string, q: AskedQuestion): ThreadQuestionRow | undefined {
    const lastHumanAt = ctx.tailer.get(slug)?.lastHumanAt
    const humanMs = lastHumanAt ? Date.parse(lastHumanAt) : Number.NaN
    const text = foldQuestionText(q.question)
    return ctx.storage.listThreadQuestions(slug).find((row) => {
      // The question `q` declares it REVISES is not a repeat of it: askRevision has already checked
      // that one is still the worker's to replace and that the content changed.
      if (row.id === q.revises) return false
      const spec = parseQuestionSpec(row.spec)
      const pivoted = row.state === "dismissed" ||
        (row.state === "withdrawn" && Number.isFinite(humanMs) && (row.settled_at ?? 0) > humanMs) ||
        (row.state === "open" && questionPassedOver(row, spec, lastHumanAt))
      if (!pivoted) return false
      return spec !== undefined && foldQuestionText(spec.question) === text
    })
  }

  /** The question `q.revises` names, checked for a revision `ask` may take (2026-11-24, after a worker
   *  asked to push two fixes and post four drafted replies, the human asked for one reply rewritten more
   *  simply, and the twin refusal left the worker no card to carry the new draft — "decide it yourself"
   *  is no answer for a push it may not make without the human's word). The refusal's intent holds:
   *
   *    · the human's × is final — a DISMISSED question is "decide it yourself", revised or not;
   *    · an ANSWERED one is settled — the answer already reached the worker;
   *    · an UNCHANGED re-ask is the dodge d76c845d refused, so the content must differ: the question
   *      text (folded as pivotTwin folds it), its options, their drafts and follow-ups.
   *
   *  What is left is a question the worker itself withdrew or still holds open — typed past or not —
   *  re-registered with what the human's message changed. Returns the prior row, or a refusal. */
  function askRevision(slug: string, q: AskedQuestion): { prior: ThreadQuestionRow } | { refusal: string } {
    const id = q.revises!
    const prior = ctx.storage.getThreadQuestion(id)
    if (!prior || prior.thread_slug !== slug) return { refusal: `\`revises: ${id}\` names no question on this thread — \`ntwinectl activity\` lists your open ones.` }
    if (prior.state === "answered") return { refusal: `\`revises: ${id}\` names a question the user already answered; the answer reached you, so act on it.` }
    if (prior.state === "dismissed") {
      return { refusal: `\`revises: ${id}\` names a question the user dismissed. Their × means decide it yourself — a revision does not bring it back.` }
    }
    const priorSpec = parseQuestionSpec(prior.spec)
    if (priorSpec && revisionContent(priorSpec) === revisionContent(q)) {
      return {
        refusal: `\`revises: ${id}\` repeats it unchanged. A revision carries what the user's newest message changed — ` +
          "a redrafted reply, a new diff, a corrected plan — and this has the same question and options.",
      }
    }
    return { prior }
  }

  /** What a revision must change, as one comparable string: the whole spec but `revises`, keys sorted,
   *  the question text folded so a recased or repunctuated copy still reads as unchanged. */
  function revisionContent(q: AskedQuestion): string {
    const { revises: _revises, ...rest } = q
    const sorted = (value: unknown): unknown =>
      Array.isArray(value) ? value.map(sorted)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]))
          : value
    return JSON.stringify(sorted({ ...rest, question: foldQuestionText(rest.question) }))
  }

  function questionView(slug: string, id: string, spec: AskedQuestion, askedAtMs: number): RegisteredQuestionView {
    return {
      id,
      spec,
      askedAt: new Date(askedAtMs).toISOString(),
      ...(spec.secret ? { secretPath: secretFilePath(ctx.project.stateDir, slug, id) } : {}),
    }
  }

  /** Arming a Goal is the human (or the worker) saying "decide the rest yourself", so anything still
   *  waiting on an answer is now the worker's to settle. Dismissing them here rather than leaving them
   *  on the board is what stops a thread from being autonomous and blocked at the same time — a card
   *  nobody will answer, on a thread nobody is watching.
   *
   *  A DANGER-TAGGED QUESTION SURVIVES IT, exactly as it survives the human's x. Autonomy is consent to
   *  decide ordinary things; it is not consent to a force-push. `dismissThreadQuestion` is reached
   *  through the same path the x uses, so the rule lives in one place.
   *
   *  Returns how many were cancelled, so the caller can say so. */
  function cancelQuestionsForAutonomy(slug: string): number {
    const now = Date.now()
    let cancelled = 0
    for (const q of ctx.storage.listThreadQuestions(slug, { openOnly: true })) {
      const spec = parseQuestionSpec(q.spec)
      // A SECRET REQUEST SURVIVES IT TOO, for a plainer reason: there is nothing to decide. The worker
      // cannot invent a one-time code, so cancelling the request strands the work it was for.
      if (spec?.danger || spec?.secret || spec?.mcp) continue
      if (ctx.storage.dismissThreadQuestion(q.id, now)) cancelled++
    }
    return cancelled
  }

  /** Is this thread running AUTONOMOUSLY — told to keep going and decide for itself?
   *
   *  IT IS THE ARMED GOAL, and there is no separate switch. There WAS one: a `recurring_pause_on_questions`
   *  column shown in the footer as "Autonomous mode", deleted 2026-08-16 because arming a Goal already IS
   *  that consent (maintainer: "If somebody enables the stop hook goal, then that kind of implies to me
   *  that they don't really want to answer any more questions"). Collecting it twice only bought a way to
   *  get it wrong, and plans/rest-by-registration.md keeps that shape — one control, the prompt as its
   *  payload — rather than restoring the switch.
   *
   *  THE REST TRIGGER SPECIFICALLY, not any armed prompt. Its whole semantic is "you stopped — is there
   *  more?", which is the sentence that makes a worker keep going on its own. A heartbeat says "it has
   *  been an hour" and a compaction prompt says "here is what you forgot"; neither tells anybody to
   *  decide anything, so neither should silence a question. */
  function autonomousGoal(row: SessionRow): string | undefined {
    if (row.recurring_on_rest !== 1) return undefined
    const prompt = row.recurring_prompt?.trim()
    return prompt ? prompt : undefined
  }

  function armedOwnWatchViews(slug: string): OwnWatchView[] {
    const tele = ctx.tailer.get(slug)
    return ctx.storage.listThreadWatches(slug, { armedOnly: true }).map((w) => {
      const live = resolveLiveWatchTarget(tele, w.target)
      return {
        id: w.id,
        kind: w.kind,
        target: w.target,
        ...(live?.label ? { label: live.label } : {}),
        createdAt: new Date(w.created_at).toISOString(),
        expiresAt: new Date(w.expires_at).toISOString(),
      }
    })
  }

  function armedTimerViews(slug: string): ThreadTimerView[] {
    return ctx.storage.listThreadTimers(slug, { armedOnly: true }).map((t) => ({
      id: t.id,
      prompt: t.prompt,
      fireAt: new Date(t.fire_at).toISOString(),
      state: t.state,
      createdAt: new Date(t.created_at).toISOString(),
    }))
  }

  // Fold ONE superseded single-trigger worker write onto the merged recurring-prompt row, PRESERVING the
  // trigger it does not own. The old stop hook and heartbeat were independent features, so a worker still
  // driving the old tools has to be able to arm or stop either one without silently disarming the other —
  // and it cannot see the merged row to know it is doing so. The single shared TEXT is the one thing the
  // merge cannot preserve: whichever legacy call last supplied words wins. That is the documented cost of
  // collapsing two texts into one, not a defect of this alias.
  function applyLegacyWorkerTrigger(
    slug: string,
    trigger: "rest" | "schedule",
    write: { prompt: string | null; enabled: boolean; intervalSeconds?: number },
  ): void {
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`thread ${slug} is not registered`)

    const otherOn = trigger === "rest" ? row.recurring_on_schedule === 1 : row.recurring_on_rest === 1
    // The post-compaction trigger is preserved verbatim across a legacy write. These aliases exist for
    // workers running the PRE-MERGE two-feature tools, which predate SOURCE 7 entirely — such a call
    // cannot have an opinion about a trigger it has never heard of, so it must not switch one off.
    const compactOn = row.recurring_on_compact === 1
    // The cadence the row already carries, in the seconds the shared validator speaks. Read back even
    // while the HEARTBEAT is off, because arming the stop hook must not drop the interval the panel
    // needs to switch the heartbeat back on.
    const storedSeconds = row.recurring_interval_ms ? Math.round(row.recurring_interval_ms / 1000) : undefined
    const on = write.enabled && write.prompt !== null

    // Keep the parked text when this mechanism goes off but the other is still armed: clearing the row
    // there would disarm a mechanism this call never mentioned.
    const prompt = on ? write.prompt : otherOn || compactOn ? row.recurring_prompt ?? null : null
    const next: RecurringPromptWrite = prompt === null
      // No text, no mechanisms — one armed over an empty prompt is a row the scheduler cannot fire.
      ? { prompt: null, stopHook: false, heartbeat: false, postCompaction: false }
      : {
        prompt,
        stopHook: trigger === "rest" ? on : otherOn,
        heartbeat: trigger === "schedule" ? on : otherOn,
        postCompaction: compactOn,
        intervalSeconds: trigger === "schedule" && on ? write.intervalSeconds : storedSeconds,
      }

    assertRecurringPromptArmable(next, row)
    if (!ctx.storage.setRecurringPromptBySlug(slug, {
      prompt: next.prompt,
      stopHook: next.stopHook,
      heartbeat: next.heartbeat,
      postCompaction: next.postCompaction,
      intervalMs: recurringIntervalMs(next),
      armedAt: new Date().toISOString(),
    })) {
      throw new Error(`thread ${slug} could not be updated`)
    }
    ctx.board.refresh()
  }

  // Can this exact sub-agent be steered RIGHT NOW? Returns the session to address, or null. Every
  // condition below is load-bearing and each was measured rather than assumed:
  //
  //  - the row must be a BROKER-backed claude thread. Steering rides an addressed input message on
  //    the live SDK stream, which only the broker daemon has. A LEGACY (pre-cutover) claude row has no
  //    such channel; a codex row's children are spawned inside codex's own process and the app-server
  //    protocol exposes no per-child address at all (`turn/steer` addresses a THREAD, and a codex
  //    child's thread is not one this app-server connection started).
  //  - the child must be DIRECT (this session's own Agent-tool dispatch, not a grandchild resolved
  //    through the descendant sidecar and not a background shell) — the CLI only knows tool_use ids
  //    its own main thread issued. MEASURED, not assumed (`_live_broker_steer_depth.mts`, 2026-07-30):
  //    an input frame addressed to a GRANDCHILD's dispatch id is not routed to it and does not fail —
  //    the unknown `parent_tool_use_id` is silently ignored and the frame lands on the top-level
  //    session's MAIN thread as an ordinary `promptSource:"sdk"` user turn. Lifting this gate would
  //    therefore not steer the grandchild; it would HIJACK THE WORKER'S TURN with text meant for
  //    someone else. (In that run the token did reach the grandchild — because the root model read the
  //    misdelivered steer and chose to relay it down with SendMessage, root → child → grandchild. A
  //    model being helpful is not a transport, and nothing may be built on it.)
  //  - the child must be RUNNING. `stale` means ntwine has seen no output for a long while and the
  //    completion record was probably missed; addressing a finished child MISDELIVERS to the parent's
  //    main thread rather than failing, so "probably finished" has to be treated as finished.
  //  - the PARENT's own main-thread turn must be IDLE. The CLI's addressed routing only exists at the
  //    input boundary: an input frame arriving while a main-thread turn is IN FLIGHT is enqueued on
  //    the main input queue — addressing and all — and then absorbed into the PARENT's running turn
  //    (`queue-operation` enqueue → remove `reason:"absorbed_mid_turn"` in the session JSONL), so the
  //    parent obeys text aimed at its child. Measured both ways on claude 2.1.251
  //    (_live_broker_steer.mts: parent idle → the child and only the child obeyed;
  //    _live_broker_steer_busy.mts: parent mid-turn → the parent absorbed it and the child never saw
  //    it — the exact misdelivery the operator hit 2026-09-02). The fold's `turn` reading is the same
  //    authority the board's working shimmer reads; "in-flight" here means a steer would be absorbed.
  //
  // A residual race remains and cannot be closed from outside the CLI: a child may settle between
  // this check and the daemon's read of the frame, and there is no receipt to tell us — and the same
  // race exists in miniature for the turn gate (the parent may START a turn between this check and
  // the daemon's read; the window is sub-second where the misdelivery it closes was open-ended). It is narrow
  // (a broker row retires a child on the SDK's own task_notification, not on a mtime timeout) and it
  // is the reason the drawer's composer disappears the instant the child stops running.
  // `note` is the sentence the drawer shows in place of the prompt box, and it is composed HERE —
  // next to the code that knows the actual reason — rather than re-derived from a boolean by a client
  // that would have to guess. Null note = nothing worth saying (a settled child's transcript already
  // reads as finished; a banner there would be noise).
  //
  // A WORKFLOW AGENT takes none of that path. The CLI cannot address it at all, so its steer is a file
  // in its mailbox that the worker plugin's hook hands over after its next tool call (agent-inbox.ts).
  // Nothing there can be absorbed into the parent's turn, so neither the direct-child nor the idle-turn
  // gate applies — only that it is still running, since a finished agent makes no more tool calls.
  function subAgentSteerable(
    slug: string,
    id: string,
  ): { sessionId: string; inbox?: undefined } | { sessionId: null; inbox: string; agentId: string } | { sessionId: null; inbox?: undefined; note: string | null } {
    const blocked = (note: string | null) => ({ sessionId: null, note })
    const info = ctx.tailer.subAgent(slug, id)
    if (!info) return blocked(null)
    if (info.state !== "running") return blocked(null)
    if (info.workflowAgent) return { sessionId: null, inbox: workflowSessionDir(info.workflowAgent.runDir), agentId: id }
    // THE CHILD'S MAILBOX (agent-inbox.ts) reaches it after its next tool call wherever the broker's addressed
    // frame cannot: a descendant this session did not dispatch, or any child while the thread is mid-turn.
    const box = info.taskId ? ctx.tailer.liveMailboxes?.(slug).find((m) => m.agentId === info.taskId) : undefined
    const viaBox = box ? { sessionId: null, inbox: box.sessionDir, agentId: box.agentId } as const : undefined
    if (!info.direct) return viaBox ?? blocked("Only sub-agents this thread dispatched itself can be steered — this one belongs to another agent.")
    const row = ctx.storage.getSession(slug)
    if (!row) return blocked(null)
    if (row.backend === "codex") return blocked("Codex runs its sub-agents inside its own process and exposes no way to address one, so this child can't be steered from here.")
    if (row.claude_runtime !== "broker" || !ctx.claudeBroker) {
      return blocked("Steering a sub-agent needs the Claude session broker; this thread predates it.")
    }
    // LAST, because it is the one transient refusal: the structural notes above are permanent facts
    // about the child, while this one clears on its own the moment the thread rests — and the drawer
    // re-reads steerability on every transcript push, so the prompt box comes back by itself.
    if (ctx.tailer.get(slug)?.turn === "in-flight") {
      return viaBox ?? blocked("The thread is working on its own turn right now, and a steer sent mid-turn is delivered to the thread instead of this sub-agent. The box comes back when the thread rests.")
    }
    return { sessionId: row.session_id }
  }

  // Can ntwine END this live op, and why not — shell-stop.ts, shared with the runtime budget's kill.
  const subAgentStoppable = (slug: string, id: string) => backgroundOpStoppable(ctx, slug, id)

  // Apply the operator's retirements to a transcript page. Two surfaces render a background op and BOTH
  // have to hear about the ×: the board row (the tailer drops it on the click and remembers it durably)
  // and the transcript, which is derived from a `tool_use` whose terminal partner never arrives. Miss
  // this one and the ops strip simply redraws the row from the transcript side — with no × on it,
  // because a transcript-only row has nothing to address a stop at.
  function retireOpsInPage(slug: string, page: TranscriptPage): TranscriptPage {
    const retired = retiredOpsFor(ctx.storage, slug)
    // A dead OWNER retires every still-pending background card on the thread, for the same reason and
    // more strongly than the × retires one: those ops are children of the process that is gone. Read
    // from the tailer, which already answers this once per tick for all three runtimes — a legacy row's
    // long-gone worker as well as a dead broker daemon. Asking the broker bridge directly, as this first
    // did, was both a second implementation of the same question and blind to every non-broker row.
    const gone = ctx.tailer.ownerGone?.(slug) ?? false
    if (retired.size === 0 && !gone) return page
    return { ...page, messages: projectRetiredBackgroundOps(page.messages, retired, gone) }
  }

  // TELLING THE WORKER ITS SHELL WAS KILLED lives in shell-stop.ts (noticeClaudeShellStopped), with
  // the measurement that made it necessary: stopping a shell injects NOTHING the model can read.

  // STOP A SUBTREE, NOT A ROW — the shared body behind both stop paths (the drawer's button and the ×).
  //
  // `stopTask` ends exactly the task it names, and the registry behind it is flat and session-wide, so
  // a sub-agent's own fan-out is NOT covered by its parent's id. Stopping only the named agent leaves
  // its children running, and that same flatness delivers their completions to the SESSION's main loop
  // — so the orphans keep spending tokens and then report into the ROOT thread, attributed to an agent
  // the operator watched die (maintainer, 2026-07-31, on nub session a0c5fba3: "Two orphaned
  // grandchildren of the killed agent just reported"). The subtree walk is the fix; the ORDER is the
  // rest of it.
  //
  //  · DEEPEST FIRST, then the target last. A still-running agent can dispatch another child between
  //    two sequential stops, so bottom-up leaves no window in which a fresh grandchild outlives an
  //    already-stopped parent.
  //  · A DESCENDANT stop that throws is COUNTED, never swallowed and never fatal. The common cause is
  //    benign — it settled between the sidecar read and the stop — but a genuine failure means live
  //    work ntwine failed to end, and the operator has to hear that rather than read "stopped" over it.
  //  · The TARGET's stop still throws through to the caller, which is what keeps `stopBackgroundOp`
  //    from retiring a row whose work is still going.
  //  · A SHELL has no subtree — its dispatch leaves no sidecar, so `subAgentDescendantTasks` answers
  //    empty and the loop is skipped. What it has instead is the NOTICE, fired here rather than at each
  //    call site so no stop path can ever kill a shell silently.
  async function stopSubAgentSubtree(
    slug: string,
    id: string,
    target: { sessionId: string; taskId: string; shell?: boolean },
  ): Promise<{ descendantsStopped: number; descendantsFailed: number; noticeFailed: string | null }> {
    const bridge = ctx.claudeBroker
    if (!bridge) throw new Error("Claude session broker is unavailable; cannot stop this sub-agent")
    // Read the shell's own name for itself while its row is still live — the notice below is delivered
    // after the kill, by which point the row it came from is on its way out of tracking.
    const shellLabel = target.shell ? claudeShellLabel(ctx, slug, id) : undefined
    let descendantsStopped = 0
    let descendantsFailed = 0
    for (const taskId of ctx.tailer.subAgentDescendantTasks?.(slug, id) ?? []) {
      try {
        await bridge.stopSubAgent({ threadSlug: slug, sessionId: target.sessionId, taskId })
        descendantsStopped++
      } catch {
        descendantsFailed++
      }
    }
    await bridge.stopSubAgent({ threadSlug: slug, sessionId: target.sessionId, taskId: target.taskId })
    // AFTER the kill, never before: the notice states the shell is already dead, and a stop that throws
    // must not leave a worker believing work ended that is still burning. A notice that fails to land
    // is reported, not thrown — the process IS dead by this line, and turning that into an error the
    // client reads as "the stop failed" would leave the row on the board over a delivery problem.
    const noticeFailed = shellLabel === undefined ? null : await noticeClaudeShellStopped(ctx, slug, shellLabel, { kind: "operator" })
    return { descendantsStopped, descendantsFailed, noticeFailed }
  }

  // FAILURE ONLY. A successful fan-out is already fully described by `descendantsStopped`, and saying
  // it twice on the wire invites the two to drift; the note exists for the one thing a count cannot
  // express — a descendant ntwine asked to stop and could not, which is live work the operator is about
  // to lose sight of when the row leaves the board. A shell notice that did not land joins it on the
  // same terms: the operator believes the worker was told, and only this says otherwise.
  function subtreeNote(result: { descendantsFailed: number; noticeFailed?: string | null }): string | null {
    const { descendantsFailed, noticeFailed } = result
    const parts: string[] = []
    if (descendantsFailed > 0) parts.push(`${descendantsFailed} descendant${descendantsFailed === 1 ? "" : "s"} could not be stopped and may still be running.`)
    if (noticeFailed) parts.push(noticeFailed)
    return parts.length > 0 ? parts.join(" ") : null
  }

  // Every interaction RPC re-derives the project from this server and binds the requested slug to the
  // CURRENT registered session id. Foreign transcripts have no registry row; a stale page holding a
  // replaced session id fails closed instead of reading or answering the replacement's requests.
  function interactionScope(slug: string, sessionId: string) {
    const row = ctx.storage.getSession(slug)
    if (!row || row.session_id !== sessionId) throw new Error("interaction is not available for this project session")
    return { projectId: ctx.project.id, threadSlug: slug, sessionId }
  }

  // Add only the provider-neutral action effect needed by a client. Adapter delivery rows contain
  // transport ids, durable provider responses, and context that must never cross the RPC boundary.
  // A terminal journal row wins and carries no delivery effect; pending/terminal disagreement fails
  // closed as reconnect-required rather than resurrecting buttons.
  function interactionForRead(
    scope: ReturnType<typeof interactionScope>,
    interaction: InteractionRecord,
  ): InteractionRecord {
    if (interaction.lifecycle !== "pending") return interaction
    const delivery = ctx.interactions.providerDelivery(scope, interaction.id)
    if (!delivery) return interaction
    const effect = delivery.state === "queued" || delivery.state === "sent"
      ? "sending" as const
      : delivery.state === "awaiting-user" &&
          ctx.codexAppServer?.ownsInteraction(scope, interaction.id) === true
        ? "awaiting-user" as const
        : "reconnect-required" as const
    return { ...interaction, delivery: { effect } }
  }

  // Resolve the repo owner/name for a GitHub call. A POSITIVE boot cache short-circuits (stable, no
  // gh call — the common path). A null/absent cache is NOT trusted: it can be the boot race (cache not
  // resolved yet) OR an unauthed-at-boot detection (`gh repo view` needs auth), so fall back to a live
  // ghRepo and WARM the cache on success — this makes a post-boot `gh auth login` light up the feature
  // without a server restart. Never throws (ghRepo swallows failures → null).
  // `installed` is boot-cached like the repo — and, like the repo, a cached NEGATIVE is not trusted.
  // A `gh --version` that timed out at boot (busy machine, cold keyring), or a gh installed after
  // ntwine started, would otherwise hide the whole GitHub feature for the process lifetime with no way
  // back but a restart. A positive is stable, so this re-probes only while the answer is still no —
  // and a missing binary fails as an instant ENOENT spawn, not a network call.
  async function resolveInstalled(): Promise<boolean> {
    if (ctx.github?.installed) return true
    const live = await ghInstalled()
    if (live) ctx.github = { inRepo: false, nameWithOwner: null, ...ctx.github, installed: true }
    return live
  }

  async function resolveRepo(): Promise<string | null> {
    // Home has no repository, even when the home folder is one (a dotfiles checkout is common): a Home
    // thread's `#12` is not an issue in it.
    if (isHomeWorkspace(ctx.project.id)) return null
    const cached = ctx.github?.nameWithOwner
    if (cached) return cached
    const live = await ghRepo(ctx.project.dir)
    if (live) {
      if (ctx.github) {
        ctx.github.inRepo = true
        ctx.github.nameWithOwner = live
      } else {
        ctx.github = { installed: true, inRepo: true, nameWithOwner: live }
      }
      return live
    }
    // gh could not answer. That is USUALLY "not a GitHub repo", but it is also what a network blip
    // looks like — `gh repo view` is a GraphQL call — so fall back to the local git remote before
    // hiding the feature. Deliberately NOT cached: gh stays the authority, and the next query
    // re-probes it, so an outage never freezes a locally-derived name onto the process.
    return await gitGithubRemote(ctx.project.dir)
  }

  // WHERE A SPINOFF'S THREAD STARTS (2026-09-30): this project, or another one this server has OPEN. Never
  // by opening one — the same rule `resolveElsewhere` keeps — so a project the human could not see in the
  // picker is not one a request can name. `undefined` is this project; a project that is not open throws.
  function spinoffTarget(projectId: string | null | undefined): AppContext | undefined {
    if (!projectId || projectId === ctx.project.id) return undefined
    const open = (ctx.activeTenants?.() ?? []).find((t) => t.project.id === projectId)?.ctx
    if (!open) throw new Error("That project is not open in ntwine right now, so a thread cannot start there")
    return open
  }

  // WHERE A `spawn_thread` STARTS ITS THREAD (spawn-project.ts): the project the caller named, else this
  // one — unless the caller's prompt names another project's checkout, which is refused with the list of
  // projects so the worker chooses one. `prompt` is passed only for a worker's dispatch. The candidates
  // are every REGISTERED project (and Home), not only the ones this process has open: priming opens the
  // rest in the background, and a project not open yet is opened here, as its first request would.
  // `staleShim`: a worker whose MCP server predates the `project` argument (dispatch-caller.ts) — it cannot
  // pass one, so its refusal hands the spawn to the human rather than asking for an argument it lacks.
  async function spawnTarget(project: string | undefined, prompt: string | undefined, staleShim = false): Promise<{ ctx: AppContext; slug: string } | undefined> {
    if (project === undefined && prompt === undefined) return undefined
    const tenants = new Map((ctx.activeTenants?.() ?? []).map((t) => [t.project.id, t]))
    const candidates = new Map<string, SpawnProject>()
    for (const entry of listWorkspaces()) {
      if (entry.stale) continue
      const open = tenants.get(entry.id)?.project
      candidates.set(entry.id, { id: entry.id, slug: entry.slug, name: entry.name ?? basename(entry.path), dir: open ? workDirOf(open) : entry.path })
    }
    for (const { project: open } of tenants.values()) {
      if (!candidates.has(open.id)) candidates.set(open.id, { id: open.id, slug: open.name, name: open.name, dir: workDirOf(open) })
    }
    if (!candidates.has(ctx.project.id)) {
      candidates.set(ctx.project.id, { id: ctx.project.id, slug: ctx.project.name, name: ctx.project.name, dir: workDirOf(ctx.project) })
    }
    const all = [...candidates.values()]
    const here = candidates.get(ctx.project.id)!
    const listing = `Projects in ntwine:\n${spawnProjectList(all, here)}`
    let chosen: SpawnProject | undefined
    if (project !== undefined) {
      chosen = resolveSpawnProject(project, all)
      if (!chosen) throw new Error(`No project is called "${project}". Pass \`project\` as one of these slugs:\n${listing}`)
    } else {
      const named = projectsNamedIn(prompt ?? "", here, all)
      if (!named.length) return undefined
      const where = named.map(({ project: p, mention }) => `\`${mention}\` is in ${p.name} (\`${p.slug}\`)`).join("; ")
      if (staleShim) {
        throw new Error(
          `Nothing was spawned. The prompt names another project's checkout — ${where} — but the thread would ` +
            `start in ${here.name}, this thread's project, where that project's board would never show it. This ` +
            `session's spawn_thread is older than its \`project\` argument, so it cannot start a thread anywhere ` +
            `else. Hand the spawn to the user: write the prompt to a file and give them steps to start it from ` +
            `${named[0]!.project.name}'s board (\`${named[0]!.project.slug}\`) with that file.\n${listing}`,
        )
      }
      throw new Error(
        `Nothing was spawned. The prompt names another project's checkout — ${where} — but the thread would ` +
          `start in ${here.name}, this thread's project, where that project's board would never show it. ` +
          `Call spawn_thread again with \`project\` set to the project the work belongs to ` +
          `(\`project: "${named[0]!.project.slug}"\`), or to \`"${here.slug}"\` if it really belongs here.\n${listing}`,
      )
    }
    if (chosen.id === ctx.project.id) return undefined
    const target = tenants.get(chosen.id)?.ctx ?? (await ctx.openProject?.(chosen.id))
    if (!target) throw new Error(`${chosen.name} could not be opened in ntwine right now, so a thread cannot start there`)
    return { ctx: target, slug: chosen.slug }
  }

  // A SPINOFF NEVER TOUCHES ITS PARENT. No message reaches the parent and no model is called on its
  // behalf, so a running turn runs on, and a rested one keeps its handoff, its unread and its place in the
  // queue exactly as they were. The child starts one of two ways:
  //
  // THE FORK (David 2026-09-30), on a Claude parent with a transcript in this project: the child starts as
  // a FORK of the parent's session, continuing its whole conversation, then the human's instructions.
  // Measured over 18 graded handoffs (Opus, 118k-235k-token parents), the fork matched a brief the
  // parent's worker wrote on correctness and scope in every run, cost the same (the child reads the
  // parent's prompt cache) and was ~1.1-2x faster.
  //
  // THE SUMMARY (David 2026-10-07, summarySpinoff below), everywhere else — a fresh thread whose opening
  // prompt is the human's instructions over context ntwine assembles from what it already stores:
  //   • Codex and ACP threads — nothing here can fork their sessions.
  //   • A CROSS-PROJECT spinoff. The Claude CLI finds a session to fork from any cwd (measured on 2.1.284),
  //     but the conversation it would copy is full of paths relative to ANOTHER checkout, and the target's
  //     tool surface differs so the fork would not read the parent's cache anyway.
  //   • A parent with no transcript on disk yet — there is nothing to fork.
  function forkSource(parent: SessionRow, target: AppContext | undefined): string | undefined {
    if (target || !isBrokerClaudeRow(parent)) return undefined
    const source = threadTranscriptSource(ctx.project, ctx.storage, parent.slug, ctx.backendFor)
    try {
      if (!source || statSync(source.path).size === 0) return undefined
    } catch {
      return undefined
    }
    // The session the file IS: the pinned id, or the drifted one a legacy row was re-linked to.
    return source.nativeId
  }

  async function forkSpinoff(parent: SessionRow, fromSessionId: string, instructions: string): Promise<{ id: string }> {
    const named = threadNamer().threads().find((t) => t.slug === parent.slug)
    const prompt = spinoffForkPrompt({
      parentSlug: parent.slug,
      parentTitle: parent.title || parent.slug,
      ...(named ? { parentHandle: handleOf(named) } : {}),
      instructions,
    })
    // THE PARENT'S PROFILE, not the operator's saved one: a prompt cache is per model, and reading the
    // parent's is half of why the fork is cheap. The effort rides along because it is the same
    // conversation's, and a stale value the model no longer accepts is dropped rather than refused.
    const effort = Settings.shape.effort.safeParse(parent.effort ?? undefined)
    const result = await ctx.dispatcher.dispatch(
      {
        prompt,
        ...(parent.model ? { model: parent.model } : {}),
        ...(effort.success && effort.data !== undefined ? { effort: effort.data } : {}),
      },
      // Named from the human's words — the prompt opens on ntwine's "A spinoff of @parent…" boilerplate.
      { backend: "claude", nameSource: spinoffNameSource({ instructions, brief: "" }), fork: { sessionId: fromSessionId } },
    )
    // The edge is written only once the child exists, and complete from birth: a forked request is never
    // pending, so nothing ever reads the parent's transcript looking for its answer.
    const id = `spn_${randomBytes(8).toString("hex")}`
    const now = Date.now()
    ctx.storage.insertSpinoff({ id, parentSlug: parent.slug, instructions, createdAtMs: now, forked: true })
    ctx.storage.completeSpinoff(id, result.slug, now)
    ctx.board.refresh()
    // The parent's transcript did not move, so nothing else would re-push its chat — and the request card
    // there is drawn from the row just written (transcript.ts withSpinoffCards).
    ctx.transcriptChange.emit([parent.slug])
    return { id }
  }

  // THE SUMMARY ROUTE: a fresh thread on context ntwine assembles from the parent (spinoffContext) — its
  // original request, its latest handoff and, across projects, where it lives. Until 2026-10-07 this was a
  // `<spinoff-request>` message to the parent's worker, which wrote a brief and dispatched it: a model call
  // inside the parent's conversation that took ~800 lines to keep out of the parent's chat, rest and queue
  // place. What it wrote is now read off the parent instead, and `read_thread` is there for the rest.
  //
  // The child inherits the parent's backend, model and effort, as a fork does: the human asked for more of
  // this thread's kind of work, and an ACP parent's model names its agent. A cross-project child dispatches
  // through the TARGET's own dispatcher, so it is that project's thread in every respect — its board, its
  // checkout, its names. The edge stays filed here, under the parent.
  async function summarySpinoff(parent: SessionRow, target: AppContext | undefined, instructions: string): Promise<{ id: string }> {
    const named = threadNamer().threads().find((t) => t.slug === parent.slug)
    const handle = named ? handleOf(named) : undefined
    const ref = { parentSlug: parent.slug, parentTitle: parent.title || parent.slug, ...(handle ? { parentHandle: handle } : {}) }
    const { request, handoff } = spinoffParentDigest(parent.slug)
    const brief = spinoffContext({
      ...ref,
      readAs: handle ?? parent.slug,
      ...(request ? { request } : {}),
      ...(handoff ? { handoff } : {}),
      ...(target ? { project: { name: ctx.project.name, dir: workDirOf(ctx.project) } } : {}),
    })
    const backend = Backend.safeParse(parent.backend ?? "claude")
    const effort = Settings.shape.effort.safeParse(parent.effort ?? undefined)
    const result = await (target ?? ctx).dispatcher.dispatch(
      {
        prompt: spinoffChildPrompt({ ...ref, instructions, brief }),
        ...(parent.model ? { model: parent.model } : {}),
        ...(effort.success && effort.data !== undefined ? { effort: effort.data } : {}),
      },
      // Named from the human's words and the context under them, never the "A spinoff of @parent…" line.
      { backend: backend.success ? backend.data : "claude", nameSource: spinoffNameSource({ instructions, brief }) },
    )
    const id = `spn_${randomBytes(8).toString("hex")}`
    const now = Date.now()
    ctx.storage.insertSpinoff({ id, parentSlug: parent.slug, instructions, createdAtMs: now, ...(target ? { childProjectId: target.project.id } : {}) })
    ctx.storage.completeSpinoff(id, result.slug, now)
    ctx.board.refresh()
    target?.board.refresh()
    ctx.transcriptChange.emit([parent.slug])
    return { id }
  }

  // What a summary spinoff quotes of its parent: the opening request (as `read_thread` reads it), and the
  // latest handoff — the registered done while it stands (the board's own reading), else the last
  // message the worker came to rest on. A thread mid-turn hands over its PREVIOUS rest, never the
  // narration in flight; one that has never rested hands over nothing.
  function spinoffParentDigest(slug: string): { request?: string; handoff?: string } {
    const messages = readThreadTranscript(ctx.project, ctx.storage, slug, ctx.backendFor)
    const opening = openingRequestOf(messages)
    const tele = ctx.tailer.get(slug)
    const done = registeredDoneFence(ctx.storage.getThreadDone(slug), tele?.lastUserAt, tele?.lastToolCallAt, tele)
    let spoken: TranscriptMessage | undefined
    let rested: TranscriptMessage | undefined
    for (const m of messages) {
      if (m.role === "assistant" && !m.kind && saidOf(m)) spoken = m
      else if (m.boundary === "rest") rested = spoken
    }
    // An ACP transcript draws no rest divider, so an idle thread's newest words are its rest.
    const resting = tele?.turn === "idle" ? spoken : rested
    const handoff = done?.body.trim() || (resting ? saidOf(resting) : "")
    return {
      ...(opening ? { request: clipText(saidOf(opening), 4_000) } : {}),
      ...(handoff ? { handoff: clipText(handoff, 8_000) } : {}),
    }
  }

  const peerService = () => {
    if (!ctx.peers) throw new Error("Moving threads between machines is unavailable on this machine; its log says why")
    return ctx.peers
  }
  const refusePublicPairing = () => {
    if (currentRequestOrigin().via === "public") throw new Error("Pair machines from a browser on this machine, not through its remote address")
  }

  const router = {
    board: query({
      output: BoardSnapshot,
      handler: () => ctx.board.snapshot(),
    }),

    threadBody: query({
      input: SlugInput,
      output: z.object({ markdown: z.string() }),
      handler: async ({ input }) => {
        if (isAutoTitledSession(input.slug)) return { markdown: "" }
        const file = resolveLegacyThreadFile(ctx.project.dir, input.slug)
        if (!file) return { markdown: "" }
        // Use the bytes read under the resolver's before/after lstat checks. Reopening `file.path`
        // here would reintroduce a symlink-swap window after containment had already succeeded.
        return { markdown: file.contents.toString("utf8") }
      },
    }),

    // The full conversation, parsed mechanically from the session JSONL. Chat-first UI renders
    // this by default; the raw terminal is the power-user toggle.
    threadTranscript: query({
      input: SlugInput,
      output: TranscriptPage,
      handler: async ({ input }) => {
        // Registry row → its session's transcript; foreign slug (a session id) → resolved directly; else [].
        // backendFor routes a codex thread through the codex rollout reader (else it renders empty).
        const page = readLatestThreadTranscriptPage(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        return retireOpsInPage(input.slug, projectTranscriptPageAgentLifecycles(page, (id) => ctx.tailer.subAgent(input.slug, id), (taskId) => ctx.tailer.subAgentByTaskId?.(input.slug, taskId), ctx.sessionPeerThread))
      },
    }),

    // A resting thread's handoff, whole — the final assistant message and the human's last message.
    //
    // The All queues page's card body. Every OTHER queue surface renders the whole latest window through
    // `threadTranscript`; that page draws one card per queued thread across EVERY project at once, so it
    // asks for exactly the two messages a card shows.
    threadHandoff: query({
      input: SlugInput,
      output: ThreadHandoff,
      handler: async ({ input }) => {
        const page = readLatestThreadTranscriptPage(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        return handoffOf(page.messages)
      },
    }),

    // One bounded backward step through the canonical projected transcript. The cursor excludes the
    // already-visible anchor and is rejected on session/runtime/transcript replacement.
    threadTranscriptEarlier: query({
      input: TranscriptEarlierInput,
      output: TranscriptPage,
      handler: async ({ input }) => {
        const page = readEarlierThreadTranscriptPage(ctx.project, ctx.storage, input.slug, input.cursor, ctx.backendFor)
        return retireOpsInPage(input.slug, projectTranscriptPageAgentLifecycles(page, (id) => ctx.tailer.subAgent(input.slug, id), (taskId) => ctx.tailer.subAgentByTaskId?.(input.slug, taskId), ctx.sessionPeerThread))
      },
    }),

    // The thread's ANSWERED registered questions, each with its answer, so the transcript can keep the
    // card in the slot it stood in — greyed, showing only what was picked — instead of the ask vanishing
    // the instant it is sent. Per thread, not on the board: see SettledQuestionView. A row whose spec or
    // answer no longer parses is dropped, the same drop-don't-throw rule as the open list.
    threadSettledQuestions: query({
      input: SlugInput,
      output: ThreadSettledQuestionsResult,
      handler: async ({ input }) => {
        const questions: SettledQuestionView[] = []
        for (const q of ctx.storage.listThreadQuestions(input.slug)) {
          if (q.state !== "answered" || q.settled_at == null) continue
          const spec = parseQuestionSpec(q.spec)
          const answer = parseStoredAnswer(q.answer)
          if (!spec || !answer) continue
          questions.push({
            id: q.id,
            spec,
            askedAt: new Date(q.asked_at).toISOString(),
            settledAt: new Date(q.settled_at).toISOString(),
            answer,
          })
        }
        return { questions }
      },
    }),

    // Runtime adapters create interactions internally. React gets only scoped reads and terminal
    // transitions; there is deliberately no public/provider-spoofable create RPC.
    pendingInteractions: query({
      input: ListInteractionsInput,
      output: ListInteractionsResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        return { interactions: ctx.interactions.listPending(scope).map((interaction) => interactionForRead(scope, interaction)) }
      },
    }),

    interactionGet: query({
      input: GetInteractionInput,
      output: GetInteractionResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        const interaction = ctx.interactions.get(scope, input.interactionId)
        if (!interaction) throw new Error("interaction is not available for this project session")
        return { interaction: interactionForRead(scope, interaction) }
      },
    }),

    interactionResolve: mutation({
      input: ResolveInteractionInput,
      output: ResolveInteractionResult,
      handler: ({ input }) => audit(
        "interactionResolve",
        {
          project: thisProject,
          thread: input.slug,
          // The decision the operator picked and how many values rode with it — never the values, which
          // can be a secret the interaction asked for.
          detail: { interactionId: input.interactionId, decisionId: input.decisionId, values: Object.keys(input.values ?? {}).length },
        },
        async () => {
          const scope = interactionScope(input.slug, input.sessionId)
          const delivery = ctx.interactions.providerDelivery(scope, input.interactionId)
          let result
          if (delivery) {
            if (!ctx.codexAppServer || !ctx.codexAppServer.ownsInteraction(scope, input.interactionId)) {
              throw new Error("provider-backed interaction is unavailable until its provider bridge reconnects")
            }
            const providerResult = await ctx.codexAppServer.resolveInteraction(scope, input)
            if (!providerResult) throw new Error("provider-backed interaction lost its durable delivery owner")
            result = {
              effect: providerResult.effect === "already-sent" ? "already-queued" as const : providerResult.effect,
              interaction: providerResult.interaction,
            }
          } else {
            result = ctx.interactions.resolve(scope, input)
          }
          // The journal result contains only the persisted/redacted response. Secret input values are
          // never echoed by this RPC (and are absent from SQLite before this function returns). Re-read
          // after provider I/O: its acknowledgement may have won the race and terminalized the journal
          // while the bridge still holds the pending object returned by its earlier queue transaction.
          const latest = ctx.interactions.get(scope, result.interaction.id) ?? result.interaction
          return {
            effect: latest.lifecycle === "resolved" &&
                (result.effect === "queued" || result.effect === "already-queued")
              ? "resolved" as const
              : result.effect,
            interaction: interactionForRead(scope, latest),
          }
        },
        (result) => ({ detail: { effect: result.effect } }),
      ),
    }),

    interactionCancel: mutation({
      input: CancelInteractionInput,
      output: CancelInteractionResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        if (ctx.interactions.providerDelivery(scope, input.interactionId)) {
          // Provider cancellation is an advertised decision that must traverse the acknowledged
          // delivery path. A local-only terminal transition would strand the app-server request.
          throw new Error("provider-backed interaction must use its advertised cancel decision")
        }
        const result = ctx.interactions.cancel(scope, input)
        return { effect: result.effect, interaction: result.interaction }
      },
    }),

    // Every sub-agent a thread ever dispatched, live first then finished newest first, each with its
    // `thread.subAgent` address — what `@thread.` completes against in the prompt box and what a
    // `@thread.subAgent` mention opens (subAgentDirectoryOf above; the tailer's subAgentDirectory for
    // where the history comes from).
    subAgentDirectory: query({
      input: z.object({ slug: ThreadSlug }).strict(),
      output: SubAgentDirectory,
      handler: async ({ input }) => subAgentDirectoryOf(input.slug),
    }),

    // The address a sub-agent this thread is dispatching will answer to — `port-the-parser.spelling` for
    // `description: "Spelling"` — for the worker's post-dispatch hook (cc-worker/hooks/agent-address.mjs),
    // which puts it in front of the worker the moment the child starts, so the handoff names it by the
    // address the board links rather than as "a sub-agent" (David 2026-09-30). Computed HERE so the
    // one naming rule (shared thread-handle.ts) has one implementation; the hook knows only the words.
    subAgentAddressFor: query({
      input: z.object({ slug: ThreadSlug, label: z.string().trim().min(1).max(500) }).strict(),
      output: z.object({ address: z.string().optional() }).strict(),
      handler: async ({ input }) => {
        const named = threadNamer().threads().find((t) => t.slug === input.slug)
        const child = subAgentHandle(input.label)
        return named && child ? { address: subAgentAddress(handleOf(named), [child]) } : {}
      },
    }),

    // A live/stale background sub-agent's OWN transcript, for the drill-in drawer that overlays the
    // thread. Resolves the tracked child (thread slug + dispatch tool_use id) to its output JSONL, then
    // parses it with the same mechanical extractor. Never throws: an unknown/dropped id (completed
    // children leave tracking on their terminal notification) or an unreadable file → an empty
    // transcript with state "gone", which the drawer renders as its quiet "unavailable" state.
    subAgentTranscript: query({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({
        messages: z.array(TranscriptMessage),
        state: z.enum(["running", "stale", "done", "gone"]),
        // Whether THIS child can be steered right now. Computed server-side, never re-derived by the
        // client: the drawer renders a prompt box if and only if this is true, because the codebase
        // rule is "absent ⇒ no affordance, never a fabricated one" and an input that silently drops a
        // steer is worse than no input. See subAgentSteer for every condition folded in here.
        steerable: z.boolean(),
        // Why not, when the reason is worth stating (a RUNNING child that still can't be reached).
        steerNote: z.string().nullable(),
        stoppable: z.boolean(),
        stopNote: z.string().nullable(),
        // Present iff the id names a WORKFLOW run: every agent it has started, in start order, finished
        // ones included. A run is not a conversation — its drawer is this tree, and each row drills into
        // that agent's own transcript through this same query.
        workflow: z.array(WorkflowAgentView).optional(),
      }),
      handler: async ({ input }) => {
        const info = ctx.tailer.subAgent(input.slug, input.id)
        if (info?.workflow) {
          const stop = subAgentStoppable(input.slug, input.id)
          return {
            messages: [],
            state: info.state,
            steerable: false,
            steerNote: null,
            stoppable: stop.sessionId !== null,
            stopNote: stop.sessionId === null ? stop.note : null,
            workflow: info.workflow.agents,
          }
        }
        if (!info) return { messages: [], state: "gone" as const, steerable: false, steerNote: null, stoppable: false, stopNote: null }
        // A CODEX sub-agent is itself a codex thread, so its "output file" is a rollout in codex's own
        // schema — parse it with the codex reader or the drawer renders empty.
        const read = subAgentReader(info.outputFormat)
        const messages = mergeSubAgentSteers(
          info.outputFile ? read(info.outputFile) : [],
          ctx.storage.listSubAgentSteers(input.slug, input.id),
        )
        const steer = subAgentSteerable(input.slug, input.id)
        const stop = subAgentStoppable(input.slug, input.id)
        return {
          messages,
          state: info.state,
          steerable: steer.sessionId !== null || steer.inbox !== undefined,
          steerNote: "note" in steer ? steer.note : null,
          stoppable: stop.sessionId !== null,
          stopNote: stop.sessionId === null ? stop.note : null,
        }
      },
    }),

    // Steer ONE running sub-agent: deliver the operator's text into the CHILD's own conversation
    // rather than the thread's main turn. The maintainer's question — "don't we have the ability to
    // steer them with prompts?" — turned out to be yes, but only through one narrow channel: an input
    // message addressed with the child's dispatch tool_use id (`parent_tool_use_id`). There is no
    // control request for STEERING. Stopping is separate and does use the SDK's `stopTask` control.
    //
    // WHY THE GATE IS STRICT. Measured live: addressing a child that has ALREADY SETTLED does not
    // error and does not vanish — the CLI falls the message back onto the MAIN thread, where the
    // parent obeys it as if the operator had typed it into the thread composer — re-measured on
    // 2.1.295 by backend/_live_broker_steer_rested.mts, with both the dispatch tool_use id and the
    // runtime agent id as the address, and neither one resumes the child. A steer sent while
    // the parent's own turn is IN FLIGHT misdelivers the same way (absorbed into that turn — see the
    // predicate). So an ungated steer is not a no-op, it is a misdelivery. `subAgentSteerable` is the
    // single predicate that decides, and the drawer's prompt box is rendered off the same answer.
    // A WORKFLOW agent is the exception to the channel: the CLI cannot address it, so its steer goes
    // to its mailbox instead (agent-inbox.ts).
    subAgentSteer: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string(), message: z.string().min(1), deliveryId: z.string().min(1).max(200).optional() }).strict(),
      output: z.object({ delivered: z.boolean() }),
      handler: ({ input }) => audit(
        "subAgentSteer",
        { project: thisProject, thread: input.slug, detail: { subAgent: input.id, message: textDigest(input.message) } },
        async () => {
          const target = subAgentSteerable(input.slug, input.id)
          const deliveryId = input.deliveryId ?? randomUUID()
          const sentAtMs = Date.now()
          if (target.inbox !== undefined) {
            postToAgentInbox(target.inbox, target.agentId, { from: "operator", text: input.message })
          } else {
            if (target.sessionId === null) {
              throw new Error(("note" in target ? target.note : null) ?? "This sub-agent is no longer running, so it can't be steered")
            }
            const bridge = ctx.claudeBroker
            if (!bridge) throw new Error("Claude session broker is unavailable; cannot steer this sub-agent")
            await bridge.steerSubAgent({
              threadSlug: input.slug,
              sessionId: target.sessionId,
              subAgentId: input.id,
              text: input.message,
              deliveryId,
            })
          }
          // The provider deliberately does not write addressed input into the child's transcript. ntwine
          // has the plaintext here, so journal it only after delivery succeeds and merge it into future
          // drawer reads. INSERT OR IGNORE makes a retried transport id one visible message.
          ctx.storage.recordSubAgentSteer({
            slug: input.slug,
            subAgentId: input.id,
            deliveryId,
            message: input.message,
            sentAtMs,
          })
          ctx.board.refresh()
          return { delivered: true }
        },
      ),
    }),

    subAgentStop: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({ stopped: z.boolean(), descendantsStopped: z.number(), note: z.string().nullable() }),
      handler: async ({ input }) => {
        const target = subAgentStoppable(input.slug, input.id)
        if (target.sessionId === null) {
          throw new Error(target.note ?? "This sub-agent is no longer running, so it can't be stopped")
        }
        const result = await stopSubAgentSubtree(input.slug, input.id, target)
        ctx.board.refresh()
        return { stopped: true, descendantsStopped: result.descendantsStopped, note: subtreeNote(result) }
      },
    }),

    // ONE AGENT TERMINAL'S LOG — the drawer's read of a background shell, and the whole of its ownership
    // check. Only `slug` and `id` come from the client, and every other link is the server's own:
    //   1. TENANT — this router is one project's (`/_ntwine/<project>/rpc/…`), so is everything below.
    //   2. THREAD — `tailer.backgroundShell(slug, id)` looks only in that thread's fold (live ops, then
    //      the retired ring); another thread's id resolves to nothing and the answer is "gone".
    //   3. PATH — never input: the one the harness's ack named, or a Monitor's log beside it.
    //   4. SHAPE — the lookup vets that path to the harness's own `tasks/<id>.output` before any open
    //      (vetHarnessOutputPath); a refusal reads back `missing`, never the bytes and never the path.
    //   5. CODEX — an id the fold does not know, on a codex thread, is looked up in that thread's OWN
    //      binding's live execs. Codex keeps the output, so the answer carries everything but it.
    backgroundShellOutput: query({
      input: BackgroundShellOutputInput,
      output: BackgroundShellOutputResult,
      handler: async ({ input }) => {
        const info = ctx.tailer.backgroundShell?.(input.slug, input.id)
        if (!info) {
          const codex = codexExecFor(input.slug, input.id)
          if (codex) return codex
          return { command: null, output: "", truncated: false, state: "gone" as const, stoppable: false, stopNote: null }
        }
        const content = info.outputFile ? readBackgroundShellOutput(info.outputFile, { from: input.from, raw: input.raw }) : undefined
        const end = content ? content.end : input.from
        const stop = subAgentStoppable(input.slug, input.id)
        const checkout = liftCheckout(info.cwd, workDir)
        return {
          command: info.command ?? null,
          output: content?.output ?? "",
          truncated: content?.truncated ?? false,
          state: info.state,
          stoppable: stop.sessionId !== null,
          stopNote: stop.sessionId === null ? stop.note : null,
          ...(info.outputNamed && !info.outputFile ? { missing: true } : {}),
          // With no readable file the cursor stays where the caller left it — or stays UNSET for a caller
          // that had none, so a log that only appears later (a Monitor's, once a Bash ack teaches the fold
          // its folder) opens on its newest 512 KB like any first read, not on byte 0 of a file that may
          // already be megabytes long.
          ...(end !== undefined ? { end } : {}),
          ...(content?.reset ? { reset: true } : {}),
          ...(content?.more ? { more: true } : {}),
          ...(info.cwd ? { cwd: info.cwd } : {}),
          ...(checkout ? { checkout } : {}),
          ...(info.monitor ? { monitor: true } : {}),
        }
      },
    }),

    // THE LIVE COUNTER on a background shell row: how many lines of output each named shell has
    // produced so far. Elapsed time already rides that row and it cannot answer the question the
    // operator actually has about a watcher — "is this thing still doing anything, or is it wedged?".
    // A number that climbs answers it at a glance; one that has sat still for ten minutes answers it
    // the other way.
    //
    // A CLIENT POLL, deliberately NOT a board field. Output growth happens in a file the board's
    // derived signature does not read, and folding it in would push a board delta per append for every
    // thread on the machine whether or not a human is looking at one — the same churn the signature
    // already refuses raw token counts for (tailer.ts, derivedSignature). Polled here, the cost lands
    // only while a thread with live shells is actually on screen.
    //
    // BATCHED over ids because the ops strip renders them as a group: one request per poll for the
    // whole strip, not one per row.
    //
    // Every id the tailer still tracks comes back, and `lines: null` — NOT an omission — is how "there
    // is no readable output yet" is said. The distinction is what keeps the poll alive: a shell's row
    // appears at its `tool_use` and its output path only arrives seconds later with the launch ack, so
    // for that window the shell has no file at all. Omitting it read as "nothing here is running", the
    // client stopped polling, and the counter never appeared for the rest of the view's life.
    // An id the tailer no longer knows is genuinely gone and IS omitted.
    backgroundShellActivity: query({
      input: z.object({ slug: ThreadSlug, ids: z.array(z.string()).max(64) }).strict(),
      output: z.object({
        shells: z.array(z.object({
          id: z.string(),
          lines: z.number().nullable(),
          // Whether the count can still move. The client stops polling once every named shell has
          // settled, so a finished strip does not keep a timer alive for a number that cannot change.
          running: z.boolean(),
        })),
      }),
      handler: async ({ input }) => {
        const shells: { id: string; lines: number | null; running: boolean }[] = []
        for (const id of input.ids) {
          const info = ctx.tailer.backgroundShell?.(input.slug, id)
          if (!info) continue
          const lines = info.outputFile ? backgroundShellLineCount(info.outputFile) : undefined
          shells.push({ id, lines: lines ?? null, running: info.state === "running" })
        }
        return { shells }
      },
    }),

    // THE × ON A LIVE CHILD ROW. It means STOP, and it now tries to actually stop.
    //
    // It used to mean only "retire this op from tracking", which is what the maintainer hit
    // (2026-07-30): "The fucking X button didn't actually kill the sub-agent. it removed it from my UI,
    // but then I click on the title and it's still running." A control that clears the row while the
    // work keeps burning tokens is worse than no control — it hides live work behind a gesture that
    // reads as a kill. So the order here is stop FIRST, retire second:
    //
    //  1. STOPPABLE (a broker-backed claude row's live child — sub-agent OR background shell — with a
    //     task id) → the real provider control, `Query.stopTask`, awaited to the daemon's answer. Then
    //     retire, so the row leaves every live surface on this click's own board frame instead of
    //     waiting for the fold. A SHELL additionally gets the notice the provider does not send (see
    //     shell-stop.ts noticeClaudeShellStopped), so the worker is not left waiting on a watcher ntwine already killed.
    //  2. The stop THREW → do NOT retire. A failed stop means the child is still working, and hiding
    //     it is exactly the bug above; the row stays and the error reaches the operator.
    //  3. NOT stoppable (a legacy claude thread, a codex thread, a stale/finished op) → retire anyway,
    //     because clearing a phantom is the escape hatch the × was built for and is still the only way
    //     to unstick a finished op whose completion was never recorded. But return the REASON, so the
    //     client can say plainly that the work may still be running rather than letting the row vanish
    //     silently. `note` is null when there is nothing worth saying — a stale/gone op is already
    //     finished as far as anything can tell.
    //
    // `dismissed:false` when the id was not live to retire (already gone / unknown) — the UI refreshes.
    stopBackgroundOp: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({ stopped: z.boolean(), dismissed: z.boolean(), note: z.string().nullable(), descendantsStopped: z.number() }),
      handler: async ({ input }) => {
        // A SHELL — Claude or codex — takes the one shared stop (shell-stop.ts), the same body the
        // runtime budget's kill runs. A shell has no subtree, so nothing below is lost by leaving here.
        const shell = await stopBackgroundShell(ctx, input.slug, input.id, { kind: "operator" })
        if (shell && !shell.refused) return { stopped: shell.stopped, dismissed: shell.dismissed, note: shell.note, descendantsStopped: 0 }
        const target = subAgentStoppable(input.slug, input.id)
        let stopped = false
        let note: string | null = null
        let descendantsStopped = 0
        if (target.sessionId !== null) {
          // The × ends the whole subtree, not just this row — see stopSubAgentSubtree. A descendant
          // that could not be stopped rides back in `note`, because the row is about to leave every
          // live surface and that is the operator's only chance to hear that work is still running.
          const result = await stopSubAgentSubtree(input.slug, input.id, target)
          descendantsStopped = result.descendantsStopped
          note = subtreeNote(result)
          stopped = true
        } else {
          note = target.note
        }
        const dismissed = ctx.tailer.dismissOp?.(input.slug, input.id) ?? false
        ctx.board.refresh()
        return { stopped, dismissed, note, descendantsStopped }
      },
    }),

    dispatch: mutation({
      input: DispatchInput,
      output: z.object({ slug: ThreadSlug, sessionId: z.string(), project: z.string().optional(), handle: z.string().optional() }),
      // Forward the picker-selected backend into the dispatch opts seam (Codex-support epic, Phase 3).
      // Omitted ⇒ the dispatcher defaults to "claude", so an old client (no backend field) is
      // byte-identical. The resume path needs NO analog — resume reads the backend from the row's
      // `backend` column (backendFor(row.backend)), which dispatch already stamped for a codex thread.
      handler: ({ input }) => {
        // The project ACTED ON is the one the thread lands in — another project's, for a worker's
        // cross-project spawn (spawnTarget) — so the record names that one, read off the run below.
        let landedIn: { id: string; dir: string } | undefined
        return audit(
          "dispatch",
          {
            project: thisProject,
            detail: { prompt: textDigest(input.prompt), backend: input.backend ?? "claude", model: input.model ?? null, effort: input.effort ?? null },
          },
          async () => {
            const { awaitHandle, project, spawnedFrom, ...dispatched } = input
            // A TIME LIMIT IS THE HUMAN'S TO SET at dispatch (deadline.ts). A worker's `spawn_thread` cannot
            // pass one — the shim sends none — and one that arrives from a worker's transport anyway is dropped
            // rather than refused, so the spawn itself still goes through. The spawned thread's own worker may
            // set a deadline with `ntwinectl deadline`.
            const { deadline: askedDeadline, ...undated } = dispatched
            // The shim always sends a model; a no-Origin board request (a PWA) may send none and take the default.
            const fromWorker = (dispatchCaller() === "worker" || spawnedFrom !== undefined) && !!undated.model?.trim()
            // A worker names its model in words, and a word the backend does not carry starts a thread that
            // dies on launch (spawn-model.ts). Refused here, with the right names, before anything starts.
            const checked = fromWorker ? spawnModelFor(undated.model, undated.backend) : undefined
            const rest = fromWorker ? { ...undated, ...checked } : dispatched
            void askedDeadline
            // A worker's spawn is checked for another project's checkout. A current shim says so with
            // `spawnedFrom`; one older than it (a session started before 2026-10-06 16:44 keeps its shim for
            // life) is known by its request instead, which a browser's never resembles (dispatch-caller.ts).
            const staleShim = spawnedFrom === undefined && dispatchCaller() === "worker"
            const target = await spawnTarget(project, spawnedFrom === undefined && !staleShim ? undefined : rest.prompt, staleShim)
            const on = target?.ctx ?? ctx
            if (target) landedIn = { id: target.ctx.project.id, dir: target.ctx.project.dir }
            const started = await on.dispatcher.dispatch(rest, { backend: rest.backend })
            if (target) target.ctx.board.refresh()
            // Another project's thread is named in the answer, so a caller with no handle to give links
            // `/project/<slug>/thread/…`: a bare `/thread/…` resolves against the CALLER's project.
            const placed = target ? { ...started, project: target.slug } : started
            if (!awaitHandle) return placed
            const handle = await spawnedHandle(started.slug, on)
            return handle ? { ...placed, handle } : placed
          },
          (result) => ({ ...(landedIn ? { project: landedIn } : {}), thread: result.slug, detail: { sessionId: result.sessionId } }),
        )
      },
    }),

    // HELD THREADS (SessionRow.held_by) — base's two verbs on a thread written down with no agent, whoever holds
    // it. Creating one is the holder's: a schedule, or the human's `/todo` (createTodo).
    //
    // Rewrite a held thread's opening prompt — a schedule's next run's, edited for that run alone, or the text
    // base would start a thread whose holder is gone on. Refused once it has started: it was the first message.
    // Write down a TO-DO: `/todo <task>` in any prompt box. A held row, no agent, waiting in Ready
    // (heldThreadView) until the human starts it. The profile is the box's pick, what the agent starts on.
    createTodo: mutation({
      input: CreateHeldThreadInput,
      output: z.object({ slug: ThreadSlug, sessionId: z.string() }),
      handler: async ({ input }) => {
        const made = ctx.dispatcher.createHeldThread(input, { holder: TODO_HOLDER })
        // Its starters follow in the background (todo-steps.ts); the to-do is in Ready without them.
        void ctx.todoSteps?.write({ slug: made.slug, sessionId: made.sessionId, task: input.prompt })
        return made
      },
    }),

    updateHeldPrompt: mutation({
      input: UpdateHeldPromptInput,
      handler: async ({ input }) => {
        currentOwnedSession(input.slug, input.sessionId)
        if (!ctx.storage.setHeldPrompt(input.slug, input.sessionId, input.prompt)) throw new Error("This thread has already started")
        ctx.board.refresh()
      },
    }),

    // Start a held thread's agent with `prompt` as its opening message — usually the held prompt, edited in
    // the prompt box first. The profile defaults to the one it was written down with.
    startHeldThread: mutation({
      input: StartHeldThreadInput,
      output: z.object({ slug: ThreadSlug, sessionId: z.string() }),
      handler: async ({ input }) => startHeldThreadRow(currentOwnedSession(input.slug, input.sessionId), input.prompt, input),
    }),

    // SPINOFF a new thread from this one (SpinoffInput): a fork of this thread's session where one can be
    // made, else a fresh thread on context ntwine assembles. Either way this thread is sent nothing.
    spinoff: mutation({
      input: SpinoffInput,
      output: SpinoffResult,
      handler: async ({ input }) => {
        const parent = currentOwnedSession(input.slug, input.sessionId)
        const target = spinoffTarget(input.project)
        const from = forkSource(parent, target)
        return from ? forkSpinoff(parent, from, input.instructions) : summarySpinoff(parent, target, input.instructions)
      },
    }),

    followUp: mutation({
      input: FollowUpInput,
      // Wrapped so a delivery that throws keeps the operator's words — see keepFailedFollowUp — and so a
      // repeat of a deliveryId still in flight joins the first attempt (joinInflightFollowUp).
      handler: ({ input }) => joinInflightFollowUp(input.slug, input.deliveryId, () => audit("followUp", {
        project: thisProject,
        thread: input.slug,
        detail: {
          sessionId: input.sessionId,
          message: textDigest(input.message),
          ...(input.freshProcess ? { freshProcess: true } : {}),
          ...(input.interrupt ? { interrupt: true } : {}),
          ...(input.hold ? { hold: true } : {}),
          ...(input.answers?.length ? { answers: input.answers.map((answer) => answerDigest(input.slug, answer)) } : {}),
        },
      }, () => sendFollowUp(input))),
    }),

    // The × on a FAILED send's bubble, and the second half of its Edit (the client has already put the
    // words back into the prompt box). The only way a failed entry leaves the ledger by hand — nothing
    // ages it, so without this a failure the operator has dealt with would sit at the tail for good.
    // No session guard: the entry is inert text on this slug's row, and dismissing it touches no worker.
    dismissFailedFollowUp: mutation({
      input: DismissFailedFollowUpInput,
      output: DismissFailedFollowUpResult,
      handler: async ({ input }) => {
        const dismissed = dismissFailedDelivery(ctx.storage, input.slug, input.deliveryId)
        if (dismissed) ctx.transcriptChange.emit([input.slug])
        return { dismissed }
      },
    }),

    // Take a queued follow-up BACK — the operator clicked their own gray bubble to unqueue it and get
    // the words back in the prompt box. The whole value of this is that it is TRUTHFUL: it reports
    // whether the provider actually removed the message, and never claims a retraction it did not get.
    //
    // Only a broker-backed Claude row can do it, because only there does ntwine hold a control channel
    // into a queue that still exists. A LEGACY row's text was typed into Claude Code's own TUI composer
    // back when ntwine drove one, and a codex app-server steer goes straight into the running turn — in
    // both cases the message has left every surface ntwine can address, and the honest answer is
    // "too late", not a silent no-op.
    unqueueFollowUp: mutation({
      input: UnqueueFollowUpInput,
      output: UnqueueFollowUpResult,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        // A message ntwine is HOLDING for the agent's rest was never handed to any runtime, so taking it
        // back is ntwine's alone to do, on every backend: drop the entry and the words go back to the
        // prompt box. A null here means it was released in the meantime, and the ordinary rules below
        // decide what can still be done about it.
        if (dropHeldDelivery(ctx.storage, input.slug, input.deliveryId) !== null) {
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          return { unqueued: true }
        }
        if (row.backend === "acp") {
          const bridge = ctx.acpBridge
          if (!bridge) throw new Error("The ACP bridge is unavailable; cannot unqueue this follow-up")
          const tooLate = { unqueued: false, reason: "Too late — that message has already left the queue, so ntwine can't take it back" }
          const item = deliveryItem(ctx.storage, input.slug, input.deliveryId)
          if (item?.state === "cancelled") return { unqueued: true }
          if (item?.state === "sending") return { unqueued: false, reason: "That message is still being sent — try again in a moment" }
          if (item?.state === "failed") return { unqueued: false, reason: "That message was never delivered — use Edit on it to get the text back" }
          if (!item) return tooLate
          if (!bridge.cancelFollowUp(input.slug, row.session_id, input.deliveryId)) return tooLate
          cancelDelivery(ctx.storage, input.slug, input.deliveryId)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          return { unqueued: true }
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          return { unqueued: false, reason: "This thread's runtime can't take a message back once it's been sent" }
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot unqueue this follow-up")
        // ONE refusal sentence for every way this can be too late — and it deliberately does NOT claim
        // the message was DELIVERED, which is what it used to say.
        //
        // `cancelled: false` proves exactly one thing: the message is not in the queue any more. The
        // obvious reading is "the agent picked it up", and that is what happens in every state ntwine has
        // been able to reach. But the SDK documents another: once a batch is dequeued and coalesced,
        // cancelling a member answers false whether its content still runs or the whole batch was
        // dropped. Probed hard for that (_live_sdk_cancel_coalesced.mts) and could not reach it — which
        // is not the same as proving it absent, so the wording must not depend on the answer. What ntwine
        // knows is that the message left the queue and is beyond its reach; the bubbles it could not
        // retract stay gray rather than flipping to delivered, so an undelivered message keeps LOOKING
        // undelivered whichever reading is true.
        const tooLate = { unqueued: false, reason: "Too late — that message has already left the queue, so ntwine can't take it back" }
        const item = deliveryItem(ctx.storage, input.slug, input.deliveryId)
        // Already retracted — a double click, or a second tab clicking the same bubble. Idempotent
        // rather than "too late": the message really is gone, and saying otherwise would be a lie in
        // the dangerous direction.
        if (item?.state === "cancelled") return { unqueued: true }
        // A write-ahead entry is not in any provider queue yet (or never reached one), so there is
        // nothing to cancel at the daemon, and asking it would answer "too late" — the wrong story.
        if (item?.state === "sending") return { unqueued: false, reason: "That message is still being sent — try again in a moment" }
        if (item?.state === "failed") return { unqueued: false, reason: "That message was never delivered — use Edit on it to get the text back" }
        // A retired ledger row means the tailer already correlated this send's delivery evidence — the
        // agent has it. It is also where a deliveryId ntwine never sent lands, which the UI cannot
        // produce (every clickable bubble is one ntwine itself projected from a ledger row).
        //
        // The row is also what makes a successful cancel SAFE to perform: without it there is nothing
        // to tombstone, and the orphaned JSONL enqueue bubble would stay on screen — which reads
        // exactly like the cancel failed.
        if (!item) return tooLate
        const cancelled = await bridge.cancelFollowUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          deliveryId: input.deliveryId,
        })
        // ORDER: tombstone only AFTER the provider confirms. Recording a cancellation ntwine did not get
        // would hide a message the agent is about to read — the one failure this feature must not have.
        if (!cancelled) return tooLate
        cancelDelivery(ctx.storage, input.slug, input.deliveryId)
        ctx.board.refresh()
        return { unqueued: true }
      },
    }),

    // PUSH IT THROUGH NOW — the ↑ that appears left of a queued bubble on hover. The message is already
    // in the daemon's queue, so this sends nothing: it preempts the turn standing in front of it, which
    // is the second half of `followUp`'s `interrupt` flag with the delivery half already done. The SDK
    // interrupt does not discard queued input (see the ORDER IS THE CONTRACT note on interruptTurn), so
    // the next turn opens on what is queued — which is exactly what the operator is asking for.
    //
    // Same gates as unqueueFollowUp, and for the same reason: only a broker-backed Claude row gives ntwine
    // a control channel into a live turn. A legacy row and a codex steer have no interrupt ntwine can
    // send, and the honest answer is to say so rather than no-op.
    deliverQueuedNow: mutation({
      input: DeliverQueuedNowInput,
      output: DeliverQueuedNowResult,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        // What ntwine was HOLDING for the rest goes to the runtime first — the operator has just said not
        // to wait — and then the interrupt below pushes the whole queue through, those included. On a
        // runtime with no interrupt the release is the entire act, and it is a steer there, read at the
        // agent's next step.
        const released = await releaseHeldFollowUps(input.slug, { force: true })
        if (input.releaseOnly) {
          return released > 0 ? { interrupted: false, released } : { interrupted: false, reason: "That message has already been sent" }
        }
        if (row.backend === "acp") {
          const bridge = ctx.acpBridge
          if (!bridge) throw new Error("The ACP bridge is unavailable; cannot interrupt this turn")
          const { interrupted } = await bridge.interruptTurn(input.slug, row.session_id, { onlyIfQueued: true })
          if (!interrupted) {
            return released > 0
              ? { interrupted: false, released }
              : { interrupted: false, reason: "Nothing to interrupt — this thread has no turn running" }
          }
          if (deliverOutstandingDeliveries(ctx.storage, input.slug)) ctx.transcriptChange.emit([input.slug])
          return { interrupted: true, ...(released > 0 ? { released } : {}) }
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          return released > 0
            ? { interrupted: false, released }
            : { interrupted: false, reason: "This thread's runtime can't be interrupted from ntwine" }
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot interrupt this turn")
        // false = no live daemon to interrupt. Not an error and not a lost message: the send is still
        // queued and gets read the ordinary way, so the refusal says "no faster", never "gone".
        // Same snapshot-then-note as followUp's interrupt: this preempts the same turn and kills the
        // same children (interrupt-ended.ts).
        const childrenBefore = runningSubAgentsOf(ctx.tailer.get(input.slug))
        // `onlyIfQueued`: this push has nothing of its own to deliver, so once the queue has been read —
        // above all by the interrupt a ⌘⏎ send fired a moment earlier — it must not abort the turn now
        // reading it (the daemon decides; it is the only party that knows what is still queued). What
        // was released just above IS queued there now, so it still pushes those through.
        if (!bridge.interruptTurn({ threadSlug: input.slug, sessionId: row.session_id, onlyIfQueued: true })) {
          return released > 0
            ? { interrupted: false, released }
            : { interrupted: false, reason: "Nothing to interrupt — this thread has no turn running" }
        }
        void noteSubAgentsEndedByInterrupt(
          { tailer: ctx.tailer, storage: ctx.storage, log: (line) => ntwineLog.info("interrupt", line) },
          { slug: input.slug, sessionId: row.session_id, before: childrenBefore, interruptedAtMs: Date.now() },
        )
        // The next turn opens on the queue, so those messages are read rather than waiting — say so now
        // instead of leaving them gray until their delivery records reach disk, which is the entire wait
        // this button exists to end. The ledger is not JSONL bytes, so the frame has to be emitted here.
        if (deliverOutstandingDeliveries(ctx.storage, input.slug)) ctx.transcriptChange.emit([input.slug])
        return { interrupted: true, ...(released > 0 ? { released } : {}) }
      },
    }),

    // COMPACT NOW — the button in the context meter's hover panel (CompactThreadInput). Each harness
    // already has its own manual compaction, so this only reaches it: a broker Claude row is sent the
    // literal `/compact`, which the Agent SDK runs as a local slash command (probed against the pinned
    // SDK 2026-09-26: `system/compact_boundary` with trigger "manual", then a `Compacted` local-command
    // record — no model turn), and an app-server codex row gets `thread/compact/start`.
    //
    // NOT a follow-up, although the Claude half travels the same channel: no ledger entry (the
    // transcript's own compaction divider is the receipt), no gap note (Claude Code reads text after
    // `/compact` as summarization instructions, so the note would steer the summary), and no reopen or
    // un-park — tidying a thread's context says nothing about whether it should wake.
    //
    // Refused mid-turn. A queued `/compact` did wait for a plain turn to end in the probe, but a turn
    // with tool calls can splice queued input in between them, where the text is no longer a command;
    // the panel offers the button only at rest, and this is the same rule for a stale tab.
    compactThread: mutation({
      input: CompactThreadInput,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        if (hasPendingPermissionChange(row)) throw new Error("Wait for the current permission change to finish, then compact")
        const telemetry = ctx.tailer.get(input.slug)
        if (telemetry?.turn === "in-flight") throw new Error("Wait for the current turn to end, then compact")
        if (row.backend === "codex") {
          const bridge = ctx.codexAppServer
          if (!bridge) throw new Error("Codex app-server is unavailable; cannot compact this thread")
          if (row.codex_runtime !== "app-server") throw new Error("Send this thread a message first — it predates the Codex app-server")
          const binding = bridge.binding(input.slug, row.session_id)
          if (!binding || binding.state !== "active") await bridge.resumeOwnedSession(input.slug, row.session_id)
          await bridge.compactThread(input.slug, row.session_id)
          ctx.board.refresh()
          return
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          throw new Error("This thread's runtime can't be compacted from ntwine")
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot compact this thread")
        // The same cold-resume inputs a follow-up carries: a hibernated daemon is resumed to run the
        // command, and it must come back as the worker it was.
        const appendSystemPrompt = [
          loadWorkerPrompt("claude", workerCapabilities(ctx.editors, workDir)),
          scratchpadOrientation(row.session_id, "claude"),
          ntwineConfigBlock(ctx.project.dir),
          deadlineSection(row),
          verbosityPromptBlock(ctx.getSettings().verbosity),
        ].filter(Boolean).join("\n\n")
        await bridge.followUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          cwd: ctx.project.dir,
          text: "/compact",
          permissionMode: coldResumePermission(row, ctx.getSettings()),
          appendSystemPrompt,
          model: row.model ?? undefined,
          effort: row.effort ?? undefined,
          // A process latched on its own usage-limit 429 cannot summarize any more than it can answer.
          freshProcess: needsFreshProcessForLimit(telemetry?.limitFault, Date.now(), mayHaveLiveBackgroundWork(telemetry)),
        })
        // The bridge accepted the command, so a deliberate stop is over — see followUp's same write.
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        ctx.board.refresh()
      },
    }),

    // Per-thread permission/sandbox control. Idle conversations reattach with backend-native launch
    // flags; active work, pending approvals, and unsent native drafts fail closed with a precise error.
    setThreadPermission: mutation({
      input: SetThreadPermissionInput,
      output: SetThreadPermissionResult,
      handler: async ({ input }) => {
        const thread = (await ctx.board.snapshot()).threads.find((t) => t.id === input.slug)
        if (!thread || thread.foreign || thread.kind !== "session") throw new Error(`thread ${input.slug} is not editable`)
        // EVERY codex thread persists its sandbox and applies it on the next turn: there is no separate
        // worker process to reattach. Keying this on `codex_runtime === "app-server"` instead of the
        // backend let a LEGACY codex row (dispatched pre-cutover, codex_runtime NULL, not yet migrated)
        // fall into the CLAUDE-only permission controller that used to follow, which would have read its
        // Codex TUI as a Claude composer. That controller is gone (see the Claude branch below), but the
        // BACKEND test stays: followUp branches the same way and migrates such a row on contact.
        const permRow = ctx.storage.getSession(input.slug)
        if (permRow?.backend === "acp") throw new Error("An ACP agent enforces its own permissions; ntwine has no mode to set on it")
        if (permRow?.backend === "codex") {
          // Persist FIRST and unconditionally: the registry is the operator's stated intent, it is what
          // every later cold resume now carries (resumeSandboxOverride), and it must survive even if the
          // eager apply below cannot reach the app-server.
          ctx.storage.setPermissionMode(input.slug, input.permissionMode)
          ctx.board.refresh()
          // Then apply it to the LIVE thread. Before this the handler stopped at the line above and told
          // the operator "saved for the next resume" — a promise nothing kept, because no resume path
          // sent a sandbox at all. `thread/settings/update` retunes a loaded thread in place, and the
          // bridge only reports `applied` once the app-server's own `thread/settings/updated`
          // notification confirms the new policy.
          const bridge = ctx.codexAppServer
          const sandbox = codexSandbox(input.permissionMode) as CodexSandboxMode
          if (bridge && bridge.binding(input.slug, permRow.session_id)) {
            try {
              const applied = await bridge.setSandbox({ threadSlug: input.slug, sessionId: permRow.session_id, sandbox })
              // A change made against a RUNNING turn is accepted and durable, but the running turn keeps
              // the policy it started under — so say "next turn", never "applied to the live session".
              if (applied.applied) return { effect: applied.turnInFlight ? "next-turn" as const : "applied" as const }
            } catch {
              // A bridge that cannot reach the app-server (or a thread it no longer holds) is not an
              // error the operator needs to see: the intent is already persisted and the next resume
              // carries it. Fall through to the pre-existing "next-resume" answer.
            }
          }
          return { effect: "next-resume" as const }
        }
        // Claude: persist the operator's intent, then RETIRE THE WORKER PROCESS so the next turn starts
        // under the new launch flag.
        //
        // Retiring it is not a heavy-handed reading of "change the mode" — it is the only reading real
        // `claude` allows. A live session cannot be moved to bypass at all: the SDK's `setPermissionMode`
        // is refused with "Cannot set permission mode to bypassPermissions because the session was not
        // launched with --dangerously-skip-permissions", measured against the real binary in
        // `_live_sdk_mode_switch.mts` (the session survives the refusal; it simply stays as it was). And
        // a daemon idles for six hours before it exits on its own, so a mode that waits for the process
        // to die naturally is a mode the operator does not get today.
        //
        // Nothing durable is lost. This is the Restart worker verb's mechanism — the transcript is on
        // disk and the next follow-up cold-resumes it with the worker contract rebuilt — and its cost is
        // the in-memory sub-agents. That cost is why the client fences this control on a thread that is
        // idle and has no unresolved background operation (threadPermissions.ts), and why the effect
        // reported below is `next-turn` rather than `applied`: no turn is running to apply it TO.
        //
        // This used to branch — a broker row persisted and reported next-resume, while a TERMINAL-backed
        // row went through the permission controller, which inspected the live TUI's composer to protect
        // an unsent draft and then relaunched the conversation with a different launch flag. No row runs
        // in a terminal any more, so that whole apparatus (permission-controller.ts, 421 lines of screen
        // scraping) went with the transport it served and this is the only path left.
        ctx.storage.setPermissionMode(input.slug, input.permissionMode)
        ctx.board.refresh()
        // `next-resume` is the honest answer when there was no process to retire: the intent is stored
        // and the next start — whenever that is — reads it.
        const retired = permRow?.session_id !== undefined && ctx.claudeBroker?.retireDaemon({
          threadSlug: input.slug,
          sessionId: permRow.session_id,
        }) === true
        return { effect: retired ? "next-turn" as const : "next-resume" as const }
      },
    }),

    threadProfileOptions: query({
      input: ThreadProfileOptionsInput,
      output: ThreadProfileOptionsResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not editable`)
        const claudeModels = row.backend === "claude"
          ? await readClaudeModels({ claudeBin: ctx.claudeBin, cwd: workDir })
          : undefined
        return threadProfileOptions(row.backend, claudeModels, readCodexModels(undefined, ctx.codexVersion), row.model)
      },
    }),

    // USER SLASH COMMANDS — the markdown prompts in ntwine's own folder, this project's `.agents/commands`
    // and `~/.agents/commands` (user-commands.ts). Read fresh on every ask; the composer offers them beside
    // the harness's skills and expands them itself, so they work on every backend.
    userCommands: query({
      output: UserCommandsResult,
      handler: async () => ({ commands: await listUserCommands(workDir), ntwineDir: ntwineCommandsDir() }),
    }),
    saveUserCommand: mutation({
      input: SaveUserCommandInput,
      handler: async ({ input }) => {
        await saveUserCommand(input)
      },
    }),
    deleteUserCommand: mutation({
      input: DeleteUserCommandInput,
      handler: async ({ input }) => {
        await deleteUserCommand(input.name, input.source, workDir)
      },
    }),

    // The composer's `/` typeahead asks the thread's HARNESS for its skills — the broker daemon's
    // `supportedCommands()` for Claude, the app-server's `skills/list` for Codex. ntwine owns no skill
    // discovery of its own, on purpose: the harness already resolves plugins, project and global roots
    // and enable state, and an ntwine-side scan could only drift from what the session actually loaded.
    // Unavailability (no live daemon, a legacy row, an old broker) answers with the LAST LIST THIS
    // THREAD GAVE, else the last one any thread of the project on the same backend gave, marked `stale`
    // (2026-10-15). Without it a resting thread — hibernated after an hour idle, which is most of the
    // queue — offered no skills at all, and `/` read as broken at random. A thread's skills are its
    // project's, its user's and its plugins', so a sibling's list is the right one in all but a rare
    // worktree-local skill; the web shows a stale list and asks again at the next `/`. With nothing to
    // fall back on it still THROWS, and the web treats that as "no suggestions".
    threadSkills: query({
      input: ThreadSkillsInput,
      output: ThreadSkillsResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} has no session to ask for skills`)
        if (row.backend === "acp") return { skills: [] } // an ACP agent's skills are its own; the protocol lists commands, not skills
        const latestKey = `threadSkills.latest.${row.backend === "codex" ? "codex" : "claude"}`
        let skills: ThreadSkill[]
        try {
          if (row.backend === "codex") {
            if (!isAppServerCodexRow(row) || !ctx.codexAppServer) {
              throw new Error("This Codex thread has no app-server session to ask for skills")
            }
            skills = await ctx.codexAppServer.listSkills(input.slug, row.session_id)
          } else {
            if (row.claude_runtime !== "broker" || !ctx.claudeBroker) {
              throw new Error("This Claude thread has no broker session to ask for skills")
            }
            skills = await ctx.claudeBroker.listSkills({ threadSlug: input.slug, sessionId: row.session_id })
          }
        } catch (cause) {
          const known = lastThreadSkills.get(input.slug) ?? ThreadSkillsResult.shape.skills.safeParse(ctx.storage.getSetting(latestKey)).data
          if (!known) throw cause
          return { skills: known, stale: true }
        }
        skills = skills.sort((a, b) => a.name.localeCompare(b.name))
        lastThreadSkills.delete(input.slug)
        lastThreadSkills.set(input.slug, skills)
        if (lastThreadSkills.size > LAST_THREAD_SKILLS_MEMORY) lastThreadSkills.delete(lastThreadSkills.keys().next().value!)
        if (skills.length > 0) ctx.storage.setSetting(latestKey, skills)
        return { skills }
      },
    }),

    setThreadProfile: mutation({
      input: SetThreadProfileInput,
      output: SetThreadProfileResult,
      handler: async ({ input }) => {
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.foreign || thread.kind !== "session") throw new Error(`thread ${input.slug} is not editable`)
        // Codex takes model/effort per turn (turn/start) — no process handoff at all. Persist them; the
        // next follow-up turn picks them up. Branch on the BACKEND, not codex_runtime: the profile
        // controller that used to follow was Claude-only, so a legacy (unmigrated) codex row must not
        // reach its reattach.
        const profRow = ctx.storage.getSession(input.slug)
        if (profRow?.backend === "acp") {
          // The model rides the row's slug (`acp:<agent>@<model>`); only a picker preset has an effort
          // axis, and anything else stores none. The AGENT cannot change under a session — the ACP
          // session belongs to the process that opened it — so a slug naming another agent is refused.
          // A live session takes the profile now through session/set_config_option; otherwise it is
          // applied when the session next opens.
          if (acpAgentIdFromModel(input.model) !== acpAgentIdFromModel(profRow.model ?? "")) {
            throw new Error("An ACP thread's agent cannot change; pick a model of the same agent")
          }
          const preset = acpModelPreset(input.model)
          if (preset && !(input.effort && preset.efforts.includes(input.effort))) throw new Error(`Unsupported ${preset.label} effort: ${input.effort ?? "(none)"}`)
          const effort = preset ? input.effort! : ""
          ctx.storage.setProfile(input.slug, input.model, effort)
          const live = ctx.acpBridge ? await ctx.acpBridge.setModel(input.slug, profRow.session_id, acpModelIdFromModel(input.model), effort) : { applied: false }
          ctx.board.refresh()
          return { effect: live.applied ? "applied" as const : "next-resume" as const }
        }
        if (!input.effort) throw new Error(`effort is required for a ${profRow?.backend ?? "claude"} thread`)
        if (profRow?.backend === "codex") {
          ctx.storage.setProfile(input.slug, input.model, input.effort)
          ctx.board.refresh()
          return { effect: "next-resume" as const }
        }
        // Claude: model/effort are fixed at fork time (the SDK takes them at query start), so a live
        // daemon cannot retune mid-session. Persist the intent and let the next cold-resume fork carry
        // it. The terminal-backed branch that used to follow — profile-controller relaunching the
        // conversation under new flags after inspecting the composer for an unsent draft — went with the
        // transport it served.
        validateThreadProfile("claude", input.model, input.effort)
        ctx.storage.setProfile(input.slug, input.model, input.effort)
        ctx.board.refresh()
        return { effect: "next-resume" as const }
      },
    }),

    // The composer's one-click model upgrade: move a Claude thread whose worker runs an older edition of
    // its family ("Opus 5") onto the one the pinned runtime resolves the family to now ("Opus 5.5"). The
    // row keeps its alias — `opus` is already right — so there is nothing to persist; the act is retiring
    // the daemon, and the next turn cold-resumes the transcript in a process forked from the current pin.
    // See claude-model-upgrade.ts. Refused unless the thread is at rest with nothing in flight, the same
    // gate the upgrade at compaction uses, because a retire kills a running turn and its sub-agents.
    upgradeThreadModel: mutation({
      input: UpgradeThreadModelInput,
      output: UpgradeThreadModelResult,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row || !isBrokerClaudeRow(row)) throw new Error("Only a Claude thread ntwine runs can be upgraded")
        const telemetry = ctx.tailer.get(input.slug)
        const newer = claudeModelStanding(telemetry?.model, peekClaudeModels())?.newer
        if (!newer) throw new Error("This thread already runs the newest edition of its model")
        const candidate = claudeUpgradeCandidate({ stateDir: ctx.project.stateDir, projectId: ctx.project.id, storage: ctx.storage, telemetry }, row)
        // No live worker: the next turn already forks from the current pin. Nothing to retire.
        if (!candidate) return { effect: "next-turn" as const, label: newer.label }
        const blockedBy = claudeModelUpgradeBlock(candidate, Date.now())
        if (blockedBy) throw new Error(claudeModelUpgradeRefusal(blockedBy))
        ctx.claudeBroker?.retireDaemon({ threadSlug: input.slug, sessionId: row.session_id })
        ctx.board.refresh()
        return { effect: "next-turn" as const, label: newer.label }
      },
    }),

    // Archive = hide the row (UI flag) AND settle the ntwine doc: a non-terminal thread gets
    // status: done written to its frontmatter. Respawn/resume un-archives the row.
    archiveThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        // `setState`, NOT the legacy `setArchived`. The two are not synonyms: `setArchived` writes only
        // the historical `archived` column, and `effectiveSessionState` (board.ts) consults that column
        // ONLY when `state` is NULL — "an explicit state write wins". Every row the current dispatch
        // path creates has `state = "open"` written explicitly, so this RPC set a bit nothing reads and
        // answered success while the card stayed exactly where it was. Caught 2026-08-08 archiving a
        // thread over the RPC: `archived = 1` in SQLite, `archived: false` on the board, forever.
        if (ctx.terminalRunner.has(input.slug)) {
          await humanFiles(input.slug, "archived")
          return
        }
        ctx.storage.setState(input.slug, "archived")
        const t = (await ctx.board.snapshot()).threads.find((x) => x.id === input.slug)
        if (!isAutoTitledSession(input.slug) && t && t.status !== "done" && t.status !== "dismissed") {
          await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "done"]).catch(() => {})
        }
        void ctx.board.rebuild().catch(() => {}) // .ntwine changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    markRead: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        ctx.storage.markRead(input.slug)
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // Read/seen telemetry only: opening a thread records both seen_at and last_read_at. Queue
    // membership is lifecycle-driven, so viewing a resting handoff never acknowledges or removes it.
    // No-op for a foreign thread (no registry row — foreign threads never enter the queue).
    threadSeen: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) return
        const at = new Date().toISOString()
        ctx.storage.setSeenAt(input.slug, at)
        ctx.storage.markRead(input.slug, at)
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // Explicit lifecycle write for session threads: Archive (the done-card button / row action) and
    // Reopen / Move to Ready. This is the ONLY writer of state='archived' — the done fence itself mutates
    // nothing (maintainer-settled). Touches only ui.db; never the .ntwine legacy files.
    // Moving a non-schedule thread to `open` also clears any snooze/watch park and records the current rest
    // as unparked so Done, Snoozed, and Waiting threads all land cleanly in Ready.
    setThreadState: mutation({
      input: z.object({ slug: ThreadSlug, state: z.enum(["open", "archived"]) }).strict(),
      handler: async ({ input }) => {
        // A TERMINAL THREAD's Done/Ready: a running one is stopped first, so nothing live is filed under Done.
        if (ctx.terminalRunner.has(input.slug)) {
          await humanFiles(input.slug, input.state)
          return
        }
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`no session registered for ${input.slug}`)
        ctx.storage.setState(input.slug, input.state)
        if (input.state === "open" && !isScheduleHeldRow(row)) {
          const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
          ctx.storage.setSnoozedUntil(input.slug, null, null, null)
          ctx.storage.setBgSnoozeRestedAt(input.slug, null)
          if (!thread || !isActivelyRunning(thread)) {
            const currentRest = row.rested_at ?? ctx.tailer.get(input.slug)?.lastAssistantAt ?? null
            if (currentRest) ctx.storage.setUnparkedRestedAt(input.slug, currentRest)
          }
        }
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // “Mark as done” stops a resting provider shell and archives in one action. The server—not the
    // client—asks for confirmation only when current telemetry shows an executing/ambiguous turn.
    completeThread: mutation({
      input: z.object({
        slug: ThreadSlug,
        sessionId: z.string().min(1),
        terminateLive: z.boolean().default(false),
        // The terminals this thread started that the human ticked in the dialog: stopped before Done.
        stopTerminals: z.array(ThreadSlug).max(200).optional(),
      }).strict(),
      // `hold` rides along only with needsConfirmation:true — it is the evidence the dialog names.
      output: z.object({ needsConfirmation: z.boolean(), hold: CompletionHold.optional() }),
      handler: async ({ input }) => {
        // A TERMINAL THREAD's Mark as done is its own: stop the process if it runs, then file it.
        if (ctx.terminalRunner.has(input.slug)) {
          await humanFiles(input.slug, "archived")
          return { needsConfirmation: false }
        }
        const row = currentOwnedSession(input.slug, input.sessionId)
        // The standing sign-off, as the BOARD reads it: a done registered through the tool is in no
        // transcript record, so the tailer's own `lastFence` never carries it (board.registeredDoneFence).
        const raw = ctx.tailer.get(input.slug)
        const fence = raw && (await ctx.board.snapshot()).threads.find((t) => t.id === input.slug)?.lastFence
        const telemetry = raw && fence ? { ...raw, lastFence: fence } : raw
        const result = await completeRegisteredThread(
          ctx.storage, row, input.terminateLive, cachedLivenessTerminator, telemetry, ctx.codexAppServer, ctx.claudeBroker, ctx.acpBridge,
          {
            live: ctx.terminalRunner.live(input.slug),
            // Only this thread's own terminals: an id from a stale dialog naming another thread's is ignored.
            stop: () => {
              const mine = new Set(ctx.terminalRunner.live(input.slug).map((terminal) => terminal.id))
              return humanStops((input.stopTerminals ?? []).filter((id) => mine.has(id)))
            },
          },
        )
        if (!result.needsConfirmation) ctx.board.refresh()
        return result
      },
    }),

    // Durable manual snooze. The client sends one exact UTC instant derived from its local picker;
    // Archive clears it, Wake now (`until: null`) is the explicit un-park, and a follow-up clears it too
    // (see followUp) — Wake now is for un-parking WITHOUT sending a turn. The operator may deliberately
    // park any queue reason—including an unresolved ask, permission prompt, or crash—until this deadline.
    //
    // An optional `prompt` upgrades the park into a SCHEDULED BUMP: at the deadline the wake scheduler
    // resumes this thread with that text over the same durable outbox a worker's `awaiting timer:` uses
    // (scheduler.ts, SOURCE 3). Without one the snooze stays what it always was — the card re-surfaces
    // and the human acts. `until: null` (wake now) clears both halves.
    setThreadSnooze: mutation({
      input: SetThreadSnoozeInput,
      handler: async ({ input }) => {
        // A TERMINAL THREAD: the human's snooze, to a time, on one that is not running (a running process is
        // Working, and a working thread is never snoozed). Snoozing a Done terminal reopens it atomically.
        // No prompt: there is no agent to deliver one to.
        if (ctx.terminalRunner.has(input.slug)) {
          const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
          if (input.until !== null) {
            if (!thread) throw new Error(`terminal ${input.slug} is not editable`)
            if (Date.parse(input.until) <= Date.now()) throw new Error("Snooze time must be in the future")
            if (isActivelyRunning(thread)) throw new Error("Can't snooze while it's running")
          }
          ctx.terminalRunner.setSnooze(input.slug, input.until)
          return
        }
        currentOwnedSession(input.slug, input.sessionId)
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.kind !== "session" || thread.foreign) throw new Error(`thread ${input.slug} is not editable`)
        if (input.until !== null) {
          if (Date.parse(input.until) <= Date.now()) throw new Error("Snooze time must be in the future")
        }
        // A SCHEDULE'S NEXT RUN (ARCHITECTURE.md § Scheduled threads): snoozing it moves this one occurrence, and
        // Wake now runs it now — there is no "un-parked and waiting" for a run whose start the scheduler
        // owns. A prompt is dropped: the run's own note is what it starts with.
        const row = ctx.storage.getSession(input.slug)
        if (row && isScheduleHeldRow(row) && thread.schedule?.pending) {
          if (input.until === null) {
            await startHeldThreadRow(row, row.lazy_prompt ?? "")
            return
          }
          if (isIndefiniteSnooze(input.until)) throw new Error("A scheduled run can only be moved to a time")
          if (thread.state === "archived") ctx.storage.setState(input.slug, "open")
          ctx.storage.setSnoozedUntil(input.slug, input.until, null)
          ctx.board.refresh()
          return
        }
        // A WORKING THREAD IS NOT SNOOZED (2026-10-14): one running a turn, or at rest with its own
        // sub-agents or shells still out, has work in flight, and a snooze would fold it away while that
        // work lands (maintainer: "ensure active threads cant be hidden under snooze easily"). A park on the
        // world — a `watching` rest — is not motion (shared isActivelyRunning), and can be snoozed.
        if (input.until !== null && isActivelyRunning(thread)) throw new Error("Can't snooze while it's working")
        if (isIndefiniteSnooze(input.until) && input.prompt?.trim()) throw new Error("A snooze with no end can't send a prompt")
        // Snoozing a Done thread reopens it in the same step so Done → Snoozed is a single recategorization.
        if (input.until !== null && thread.state === "archived") {
          ctx.storage.setState(input.slug, "open")
        }
        // `until: null` is Wake now: setSnoozedUntil clears the instant and the bump it owed together. The
        // stamp is what ends a plain snooze at the agent's next rest (board.futureSnooze).
        ctx.storage.setSnoozedUntil(input.slug, input.until, input.prompt ?? null, input.until === null ? null : new Date().toISOString())
        ctx.board.refresh()
      },
    }),

    // Pin/unpin: the human lifts a thread out of the rail's band system into the pinned band at the
    // very top (or drops it back in). Same editability gate as the snooze, but NO archived refusal —
    // the pin deliberately outranks Done, so a pinned thread that finishes stays pinned until unpinned.
    setThreadPinned: mutation({
      input: SetThreadPinnedInput,
      handler: async ({ input }) => {
        if (ctx.terminalRunner.has(input.slug)) {
          ctx.terminalRunner.setPinned(input.slug, input.pinned ? new Date().toISOString() : null)
          return
        }
        currentOwnedSession(input.slug, input.sessionId)
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.kind !== "session" || thread.foreign) throw new Error(`thread ${input.slug} is not editable`)
        ctx.storage.setPinnedAt(input.slug, input.pinned ? new Date().toISOString() : null)
        ctx.board.refresh()
      },
    }),

    // THE RECURRING PROMPT (scheduler.ts SOURCES 4 and 5), from the Goal panel. One mutation for the
    // text, both triggers and the cadence, because they are all views of one row: split apart, a tab
    // holding a stale copy of one field would clobber the rest on save.
    //
    // Storage decides whether this is a fresh arming or an edit (it keeps the generation when the text
    // and the interval are both unchanged), so flipping a trigger off and on cannot supersede a delivery
    // already in flight for those same words, while editing the words does exactly that.
    setThreadRecurringPrompt: mutation({
      input: SetThreadRecurringPromptInput,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        assertRecurringPromptArmable(input, row)
        if (!ctx.storage.setRecurringPromptIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, {
          prompt: input.prompt,
          stopHook: input.stopHook,
          heartbeat: input.heartbeat,
          postCompaction: input.postCompaction,
          intervalMs: recurringIntervalMs(input),
          armedAt: new Date().toISOString(),
          ...recurringLimits(input),
        })) {
          throw new Error("This thread moved on; reopen it and try again")
        }
        // TURNING IT ON CANCELS WHAT THE THREAD WAS WAITING TO BE TOLD. Checked as a TRANSITION, not as
        // a state: every edit in the Goal panel rewrites this whole row (the text, the three triggers
        // and the cadence are one save), so re-firing on an unrelated cadence edit would quietly bin a
        // question the worker registered a moment ago.
        //
        // AND THE CANCELLATION WAKE GOES NOW, for answerQuestions' reason exactly: the human is right
        // here, and up to a whole tick of the question card gone with nothing in its place read as a
        // thread that rested without saying anything (maintainer 2026-09-02). The durable path is
        // unchanged — the sweep just runs immediately.
        if (input.stopHook && input.prompt?.trim() && autonomousGoal(row) === undefined) {
          cancelQuestionsForAutonomy(input.slug)
        }
        // AND THE FIRST DELIVERY GOES NOW. A Goal set on a thread that is already resting fires on the
        // rest it is in; without the kick that waited up to a whole tick behind a save the operator just
        // made, while the transcript said the Goal was waiting for the agent to stop.
        if (input.stopHook && input.prompt?.trim()) ctx.scheduler.kick()
        ctx.board.refresh()
      },
    }),

    // The WORKER arming its own, from `ntwinectl goal`. Same row the Goal panel writes;
    // different caller, and therefore a different guard.
    //
    // Unguarded on session/generation ON PURPOSE — see SetOwnThreadRecurringPromptInput. The MCP server
    // knows only its slug, which ntwine stamped into its env at spawn and which survives every resume,
    // while the session id underneath it does not. It is not attacker-supplied: a model can choose the
    // TEXT but never the thread, so there is deliberately no slug parameter it could aim elsewhere. One
    // agent making a DIFFERENT thread loop forever is not a capability ntwine hands out.
    setOwnThreadRecurringPrompt: mutation({
      input: SetOwnThreadRecurringPromptInput,
      output: SetOwnThreadRecurringPromptResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        assertRecurringPromptArmable(input, row)
        // Read off the row we already hold, BEFORE the write — so the tool can name what it superseded
        // without a second call and without a race against a footer edit landing in between.
        const replaced = resolveRecurringPrompt(row) ?? null
        if (!ctx.storage.setRecurringPromptBySlug(input.slug, {
          prompt: input.prompt,
          stopHook: input.stopHook,
          heartbeat: input.heartbeat,
          postCompaction: input.postCompaction,
          intervalMs: recurringIntervalMs(input),
          armedAt: new Date().toISOString(),
          ...recurringLimits(input),
        })) {
          throw new Error(`thread ${input.slug} could not be updated`)
        }
        // Same transition, same consequence: a worker arming its own Goal has said it will decide the
        // rest, and leaving its own questions on the human's board would be asking for answers it just
        // announced it no longer needs. Same immediate sweep, too — the cancellation wake is what tells
        // the worker its questions are gone, and it should not sit a tick away.
        if (input.stopHook && input.prompt?.trim() && autonomousGoal(row) === undefined) {
          if (cancelQuestionsForAutonomy(input.slug) > 0) ctx.scheduler.kick()
        }
        ctx.board.refresh()
        return { replaced }
      },
    }),

    // The READ. A worker had no way to see the row it was writing: not after a compaction took the text
    // with it, and not after the human edited it in the Goal panel — so every arming was blind, and a
    // `start` meant to adjust one trigger silently rewrote the human's words. This answers with the same
    // projection the board shows, so the two readers can never disagree.
    //
    // A MUTATION despite reading nothing, for `listOwnThreadTimers`'s reason exactly: the worker's MCP
    // server POSTs every call through one `callRpc` helper, and a procedure declared as a query answers
    // only GET. That helper ships inside every dispatched session and cannot be updated under a live
    // worker, so the shape that ages best is the one it already speaks.
    getOwnThreadRecurringPrompt: mutation({
      input: GetOwnThreadRecurringPromptInput,
      output: OwnThreadRecurringPromptResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        return { recurringPrompt: resolveRecurringPrompt(row) ?? null }
      },
    }),

    // ---- THE WORKER'S ONE-OFF TIMERS (scheduler SOURCE 6) ----------------------------------------
    // Three mutations, from `ntwinectl timer`. Same caller as the recurring prompt above and therefore
    // the same guard: keyed on the slug alone, because the MCP server keeps its slug across every resume
    // while the session id underneath it bumps.
    //
    // `listOwnThreadTimers` is a MUTATION despite reading nothing, and that is transport, not taxonomy:
    // the worker's MCP server POSTs every call through one `callRpc` helper, and a procedure declared as
    // a query answers only GET. It is also the shape that ages best — that helper ships inside every
    // dispatched session and cannot be updated under a live worker.
    //
    // All three answer with the thread's CURRENT armed set, so a worker never needs a second call to see
    // what it now holds.
    setOwnThreadTimer: mutation({
      input: SetOwnThreadTimerInput,
      output: SetOwnThreadTimerResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before setting a timer on it")
        }
        const armed = ctx.storage.listThreadTimers(input.slug, { armedOnly: true })
        // The cap is what makes "arbitrarily many" safe to offer: a tool call in a loop cannot fill the
        // table, and the refusal names the ceiling so the worker cancels rather than retrying.
        if (armed.length >= TIMER_MAX_ARMED) {
          throw new Error(`this thread already has ${armed.length} armed timers (the limit is ${TIMER_MAX_ARMED}) — cancel one first`)
        }
        const id = `tmr_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A REGISTRATION TRUMPS A DONE (maintainer 2026-08-27: "done always gets trumped by a watcher or a
        // question"). `done` refuses while any of these is live, so the only way both can exist is a
        // worker that signed off and then armed something — and a thread with a wait ahead of it is not
        // finished. Clearing the row here, at the registering verb, is what keeps the board from ever
        // holding a done card and a live wait about the same rest.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armThreadTimer({
          id,
          slug: input.slug,
          prompt: input.prompt,
          fireAtMs: Date.parse(input.fireAt),
          createdAtMs: Date.now(),
        })
        // So the rail shows the new timer at once, as addOwnPrWatch does for a PR, rather than at the
        // next tailer change or the board's 15s reconcile.
        ctx.board.refresh()
        return { id, fireAt: input.fireAt, timers: armedTimerViews(input.slug) }
      },
    }),

    cancelOwnThreadTimer: mutation({
      input: CancelOwnThreadTimerInput,
      output: CancelOwnThreadTimerResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // cancelled even if a worker somehow learned it.
        const cancelled = ctx.storage.cancelThreadTimer(input.slug, input.id, Date.now())
        if (cancelled) ctx.board.refresh()
        return { cancelled, timers: armedTimerViews(input.slug) }
      },
    }),

    listOwnThreadTimers: mutation({
      input: ListOwnThreadTimersInput,
      output: OwnThreadTimersResult,
      handler: async ({ input }) => ({ timers: armedTimerViews(input.slug) }),
    }),

    // EVERY kind of background work this thread has out, with the id its awaiting fence names it by.
    //
    // The fence is structural — it references live things by id — so a worker that no longer has those
    // ids to hand cannot write a correct fence at all, and the failure is silent: it names something
    // wrong, ntwine refuses the park, and the thread queues. That is the exact stall the grammar exists
    // to prevent, so the ids have to be RETRIEVABLE rather than remembered. Same list the sign-off nudge
    // prints, from the same source, so the two can never tell a worker different things.
    //
    // A shell is keyed by its RUNTIME task id ("Command running in background with ID: bzvtnt3ig"),
    // never its launch tool_use id: that is the string the worker was actually shown and the one it will
    // reach for. Falls back to the launch id only when the ack has not landed yet.
    listOwnThreadActivity: mutation({
      input: ListOwnThreadActivityInput,
      output: OwnThreadActivityResult,
      handler: async ({ input }) => {
        const tele = ctx.tailer.get(input.slug)
        const activity: OwnThreadActivityResult["activity"] = []
        // The armed watches, keyed by every handle they could have been registered against, so an item
        // below can name the `wch_…` id that holds it without a second lookup per row.
        const watchOf = new Map<string, string>()
        for (const w of ctx.storage.listThreadWatches(input.slug, { armedOnly: true })) watchOf.set(`${w.kind}:${w.target}`, w.id)
        const watchFor = (kind: "shell" | "agent", handles: readonly (string | undefined)[]) => {
          for (const h of handles) {
            const hit = h ? watchOf.get(`${kind}:${h}`) : undefined
            if (hit) return { watchId: hit }
          }
          return {}
        }
        for (const sh of tele?.bgShells ?? []) {
          if (sh.state !== "running") continue
          const id = sh.taskId ?? sh.id
          // Its runtime budget's end, so a worker reading this can see a shell about to be asked about
          // (or stopped) before the warning arrives — shell-budget.ts.
          const budget = liveShellBudget(ctx.storage, input.slug, sh)
          const budgetEndsAt = budget ? { budgetEndsAt: new Date(budget.deadlineMs).toISOString() } : {}
          if (id) activity.push({ kind: "shell", id, label: sh.label, since: sh.startedAt, ...watchFor("shell", [sh.taskId, sh.id, sh.label]), ...budgetEndsAt })
        }
        // Each sub-agent with its `thread.subAgent` address, and the thread's own handle on the result, so a
        // worker writes the names the board links (David 2026-09-30: agents refer to each other "by the
        // fully qualified name so you can easily click to view that agent", never as "another agent").
        const directory = subAgentDirectoryOf(input.slug)
        const addressOf = new Map(directory.agents.flatMap((row) => (row.address ? [[row.id, row.address] as const] : [])))
        for (const a of tele?.subAgents ?? []) {
          // An agy SWARM member is listed in every live state, each SAYING it (agy-swarm.ts): a worker that
          // runs swarms needs to see who is parked on the board as well as who is working. Only a working
          // one is running work a fence may name; the CLI keeps the others out of its ready-to-paste fence.
          const swarm = a.state === "waiting" || a.state === "stopped" ? a.state : undefined
          if (a.state !== "running" && !swarm) continue
          const address = a.id ? addressOf.get(a.id) : undefined
          const label = isAgySwarmMemberId(a.id) ? `${a.label} (swarm worker${a.subagentType ? `, ${a.subagentType}` : ""})` : a.label
          if (a.id) activity.push({ kind: "agent", id: a.taskId ?? a.id, label, since: a.startedAt, ...(address ? { address } : {}), ...(swarm ? { state: swarm } : {}), ...watchFor("agent", [a.taskId, a.id, a.label]) })
        }
        for (const t of ctx.storage.listThreadTimers(input.slug, { armedOnly: true })) {
          // A REPLY WAIT is listed as the THREAD it waits on, by the handle a `threads:` fence entry names;
          // its timer id rides the label, since that is what `unwatch` takes to stop waiting.
          const reply = replyWaitOf(t.prompt)
          if (reply) {
            activity.push({ kind: "thread", id: `@${reply.handle}`, label: `a reply from @${reply.handle} (wait ${t.id})`, since: new Date(t.created_at).toISOString() })
            continue
          }
          activity.push({
            kind: "timer", id: t.id, label: t.prompt.trim().replace(/\s+/g, " ").slice(0, 120),
            since: new Date(t.created_at).toISOString(), until: new Date(t.fire_at).toISOString(),
          })
        }
        // Pull requests only: an issue row is the human's watch from the done card (or a worker's from
        // before `watch-issue` was removed), and no fence line names one.
        for (const w of ctx.storage.listPrWatches(input.slug, { armedOnly: true })) {
          if (w.kind === "issue") continue
          activity.push({
            kind: "pr", id: `${w.owner}/${w.repo}#${w.number}`, label: `${w.owner}/${w.repo}#${w.number}`,
            since: new Date(w.created_at).toISOString(),
            ...(w.expires_at ? { until: new Date(w.expires_at).toISOString() } : {}),
          })
        }
        for (const w of ctx.storage.listCommandWatches(input.slug, { armedOnly: true })) {
          activity.push({
            kind: "command", id: w.id, label: w.command.trim().replace(/\s+/g, " ").slice(0, 120),
            since: new Date(w.created_at).toISOString(), until: new Date(w.expires_at).toISOString(),
          })
        }
        // The TERMINALS this thread started, drives or watches and has not seen marked done, by the `@handle` a
        // `threads:` entry names, with how each stands and who drives it — a fence may name only running ones.
        for (const { row: t, terminal } of ctx.terminalRunner?.terminals?.() ?? []) {
          const watching = t.watch_id && t.watch_slug === input.slug
          if (t.state === "archived" || (t.started_by !== input.slug && terminal.controller !== input.slug && !watching)) continue
          const outcome = terminalOutcome(terminal)
          if (outcome === "finished") continue
          const stands = outcome === "running" ? "running" : outcome === "prompt" ? "waiting for input" : outcome === "failed" ? `exited ${terminal.exitCode ?? "?"}` : "interrupted"
          const drives = controllerPhrase(terminal.controller ?? "human", input.slug)
          activity.push({
            kind: "terminal", id: `@${terminal.handle ?? terminal.id}`, label: `${terminal.command.replace(/\s+/g, " ").slice(0, 120)} (${stands}; ${drives === "you" ? "you drive it" : `${drives} drives it`})`,
            since: terminal.startedAt, ...(watching ? { watchId: t.watch_id! } : {}),
          })
        }
        // The WATCHES are already readable: each armed one rides its live item as `watchId`, and the
        // scheduler settles a watch the tick its target stops being live, so an armed row always has an
        // item to ride. The QUESTIONS had nowhere at all — hence their own list.
        // The paired machines, so a worker reading this before a move sees the names `machine:` takes.
        const machines = pairedMachines()
        return { ...(directory.threadHandle ? { handle: directory.threadHandle } : {}), activity, questions: openQuestionViews(input.slug), links: ctx.storage.listThreadLinks(input.slug).map(threadLinkView), ...(machines ? { machines } : {}) }
      },
    }),

    // THE WATCHER REGISTRY WAS DELETED ON 2026-08-14 AND CAME BACK ON 2026-08-26, under two narrow verbs
    // rather than the four it had. It was removed because a wait had become a `watch:` line in the
    // worker's own ```awaiting fence, which was BOTH the park and the wake — leaving nothing to register.
    // The fence turned out to be the wrong object for a wait: it has the lifetime of the message carrying
    // it, so the worker had to restate every wait at every rest, and it was wrong the moment anything
    // changed. See plans/rest-by-registration.md, and addOwnWatch/dropOwnWatch below.
    //
    // The OLD procedure names are not aliased. A session dispatched before 2026-08-14 still holds an MCP
    // binary naming them and gets a 404, which is the honest answer: its arguments do not fit this
    // registry (there is no `for:` in them at all), so an alias would have to invent the one field that
    // must not be guessed at.

    upsertOwnLink: mutation({
      input: UpsertOwnLinkInput,
      output: UpsertOwnLinkResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new Error("Reopen this thread before registering a link")
        const destination = resolveThreadLink(input.target, workDir, openRoots)
        const link = ctx.storage.upsertThreadLink({
          id: `lnk_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          slug: input.slug, label: input.label, ...destination, createdAtMs: Date.now(),
        })
        // Unlike a watch or question, a saved destination does not revoke a completion.
        ctx.board.refresh()
        return { link: threadLinkView(link) }
      },
    }),
    dropOwnLink: mutation({
      input: DropOwnLinkInput,
      output: DropOwnLinkResult,
      handler: async ({ input }) => {
        const dropped = ctx.storage.dropThreadLink(input.slug, input.id)
        if (dropped) ctx.board.refresh()
        return { dropped }
      },
    }),

    // ---- REACTIONS (2026-11-09) -----------------------------------------------------------------
    // The human's, from the chat: toggles one emoji on an agent message. Never a wake — the agent hears
    // of it on the human's next follow-up (reactionsNote, in followUp above) or from `ntwinectl reactions`.
    setReaction: mutation({
      input: SetReactionInput,
      output: SetReactionResult,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`thread ${input.slug} is not registered`)
        const changed = ctx.storage.setThreadReaction({
          slug: input.slug, sourceId: input.sourceId, author: "human", emoji: input.emoji,
          excerpt: reactionExcerpt(input.excerpt), on: input.on, atMs: Date.now(),
        })
        if (changed) ctx.board.refresh()
        return { reactions: threadReactionViews(ctx.storage.listThreadReactions(input.slug)) }
      },
    }),
    // The agent's, from `ntwinectl react`: on the human's latest recorded message unless it names one.
    setOwnReaction: mutation({
      input: SetOwnReactionInput,
      output: SetOwnReactionResult,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`thread ${input.slug} is not registered`)
        const human = readThreadTranscript(ctx.project, ctx.storage, input.slug, ctx.backendFor).filter(isHumanMessage)
        const target = input.message ? human.find((m) => m.sourceId === input.message) : human.at(-1)
        if (!target) {
          throw new Error(input.message
            ? `No recent message from the human has the id ${input.message}; \`ntwinectl reactions\` lists their recent messages with ids`
            : "The human has no recorded message in this thread to react to yet")
        }
        const atMs = Date.now()
        const excerpt = reactionExcerpt(humanMessageText(target))
        const changed = ctx.storage.setThreadReaction({
          slug: input.slug, sourceId: target.sourceId!, author: "agent", emoji: input.emoji, excerpt, on: !input.remove, atMs,
        })
        if (changed) ctx.board.refresh()
        return { reaction: { sourceId: target.sourceId!, emoji: input.emoji, by: "agent" as const, excerpt, at: atMs }, removed: !!input.remove }
      },
    }),
    listOwnReactions: mutation({
      input: ListOwnReactionsInput,
      output: ListOwnReactionsResult,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`thread ${input.slug} is not registered`)
        const human = readThreadTranscript(ctx.project, ctx.storage, input.slug, ctx.backendFor).filter(isHumanMessage).slice(-8)
        // Read here, so the next follow-up need not repeat them.
        ctx.storage.markHumanReactionsTold(input.slug, Date.now())
        return {
          reactions: ctx.storage.listThreadReactions(input.slug).slice(-50).map(reactionLine),
          messages: human.map((m) => ({ sourceId: m.sourceId!, excerpt: reactionExcerpt(humanMessageText(m), 120), ...(m.at ? { at: m.at } : {}) })),
        }
      },
    }),

    // ---- REGISTERED PR WATCHERS (add / drop / list) ---------------------------------------------
    // The worker's own PR watchers, from `ntwinectl watch-pr`. Same caller and therefore the same rules
    // as the timers above: slug-only (the MCP server outlives the session ids underneath it), and no
    // thread parameter a model could aim elsewhere.
    addOwnPrWatch: mutation({
      input: AddOwnPrWatchInput,
      output: AddOwnPrWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before registering a watcher on it")
        }
        // REFUSED, not stored. A watcher on a ref ntwine cannot parse is one that can never fire, and a
        // worker that registers one comes to rest believing it is covered.
        const ref = parsePrRef(input.target)
        if (!ref) {
          throw new Error(`\`${input.target}\` is not a pull request I can watch — give owner/repo#123 or a PR URL`)
        }
        const armed = ctx.storage.listPrWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT ON THE PR. Re-registering after a compaction is the COMMON case — the worker has
        // forgotten what it holds and is being careful — and a duplicate would mean two wakes per event,
        // which reads to the operator as the watcher misfiring. Pull-request rows only: an issue row of
        // the same number is a human's watch the probe below refuses to double. CASE-BLIND on
        // owner and repo, as GitHub is: `acme/app#391` and `Acme/App#391` are one PR, and matching them
        // exactly put two rows on the rail and two wakes on every event.
        const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
        const existing = armed.find((w) => w.kind === "pull" && sameName(w.owner, ref.owner) && sameName(w.repo, ref.repo) && w.number === ref.number)
        const target = `${ref.owner}/${ref.repo}#${ref.number}`
        if (existing) {
          // The ORIGINAL expiry, which this call left alone — the re-registration is a no-op and must
          // read back as one, not as the duration it happened to pass.
          const expiresAt = new Date(existing.expires_at ?? Date.now()).toISOString()
          return { id: existing.id, target, alreadyArmed: true, expiresAt, watches: armedPrWatchViews(input.slug) }
        }
        if (armed.length >= PR_WATCH_MAX_ARMED) {
          throw new Error(`this thread already watches ${armed.length} pull requests and issues (the limit is ${PR_WATCH_MAX_ARMED}) — drop one first`)
        }
        // A MISSING `for` IS AN OLD WORKER, not a bad one — its MCP binary predates the field and
        // cannot send it (see AddOwnPrWatchInput). It gets a bounded default rather than an error,
        // because refusing would break `watch_pr` for every session already running. A PRESENT-but-
        // unparseable one IS a bad one and is refused: the worker tried to choose and got it wrong,
        // and silently substituting a number would hide that.
        const asked = input.for === undefined ? PR_WATCH_DEFAULT_FOR_MS : parseAwaitingDurationRaw(input.for)
        if (asked === null) {
          throw new Error(`\`for: ${input.for}\` is not a duration — give one like \`2h\`, \`3d\` or \`180d\` (max 365d)`)
        }
        // CLAMPED, NOT REFUSED — a fat-fingered `9999d` should still watch the PR. But the clamp is
        // REPORTED: a worker told nothing rests believing it holds a year of coverage it does not have.
        const forMs = Math.min(asked, PR_WATCH_FOR_MAX_MS)
        const clampedFrom = input.for !== undefined && asked > PR_WATCH_FOR_MAX_MS ? { clampedFrom: input.for } : {}
        // REFUSED IF THE SERVER CANNOT READ IT — the same rule as an unparseable ref, for the same
        // reason: the poll runs the server's own `gh`, and a PR it cannot see (signed out, an SSO-gated
        // org, no such repo, no `gh` on its PATH) is a watcher that fails every minute in silence while
        // the worker rests believing it is covered (a user's board, 2026-08-25: 12h+). Checked after the
        // idempotent short-circuit above, so a re-registration during a GitHub blip still answers.
        const probe = await ctx.probePr(ref)
        if (!probe.ok) {
          throw new Error(
            `\`${target}\` cannot be watched as a pull request — the server's \`gh\` could not read it: ${probe.reason}. ` +
            "ntwine polls with the `gh` of the process it runs as, not yours: check `gh auth status` there and that the repo is " +
            "reachable, then register again. If GitHub itself was briefly down, registering again in a minute is enough.",
          )
        }
        const now = Date.now()
        const id = `prw_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armPrWatch({ id, slug: input.slug, kind: "pull", owner: ref.owner, repo: ref.repo, number: ref.number, createdAtMs: now, expiresAtMs: now + forMs })
        ctx.board.refresh()
        return { id, target, alreadyArmed: false, expiresAt: new Date(now + forMs).toISOString(), ...clampedFrom, watches: armedPrWatchViews(input.slug) }
      },
    }),

    // ---- THE DONE CARD'S WATCH BUTTON (2026-10-07) ---------------------------------------------
    // The HUMAN's half of the same registry. A finished worker no longer parks on the PR or issue it
    // touched (a 180d `watch_pr` per thread, chosen blind, was how threads vanished into Snoozed); it
    // signs off `done` naming them, and the card offers "Watch #N" for each. This is that click: the same
    // `pr_watch` registry `ntwinectl watch-pr` arms, polled by the same scheduler loop, plus the human's own park of
    // THIS rest — the `bg_snooze_rested_at` column, which the resting card's Snooze also wrote until
    // 2026-10-14 — so the thread rests in Waiting until the watch reports, which wakes the worker like any
    // watcher wake.
    //
    // It differs from addOwnPrWatch in exactly what makes it the human's act rather than the worker's:
    //  - the row is `registered_by: human`, so it does not gate the worker's `done` (it is not the
    //    worker's outstanding wait) and its wake tells the worker whose watch it is (scheduler);
    //  - it does NOT clear the done: the finished thread stays finished, its card stays readable from
    //    Waiting, and the board reads done + this park as a watch (board.doneParkedOnWatch);
    //  - PR or issue is FOUND OUT, not declared — prose cannot say which `#N` is — by asking `gh pr view`
    //    first (the probe `watch-pr` registration uses) and `gh issue view` second;
    //  - no `for:` to choose: it runs to the ceiling, and a merge or close settles it before that.
    watchDoneRef: mutation({
      input: WatchDoneRefInput,
      output: WatchDoneRefResult,
      handler: async ({ input }) => {
        const before = currentOwnedSession(input.slug, input.sessionId)
        if (before.state === "archived" || before.archived === 1) throw new Error("Reopen this thread to watch it")
        if (!before.rested_at) throw new Error("This thread is still working; watch it once it finishes")
        const ref = parsePrRef(input.target)
        if (!ref) throw new Error(`${input.target} is not a pull request or issue`)
        const target = `${ref.owner}/${ref.repo}#${ref.number}`
        const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
        const armed = ctx.storage.listPrWatches(input.slug, { armedOnly: true })
        // Either kind: the worker may already watch it, and one watcher per thing is the rule.
        const existing = armed.find((w) => sameName(w.owner, ref.owner) && sameName(w.repo, ref.repo) && w.number === ref.number)
        let kind: "pull" | "issue"
        if (existing) {
          kind = existing.kind === "issue" ? "issue" : "pull"
        } else {
          if (armed.length >= PR_WATCH_MAX_ARMED) throw new Error(`This thread already watches ${armed.length} pull requests and issues`)
          const pr = await ctx.probePr(ref)
          if (pr.ok) kind = "pull"
          else {
            const issue = await ctx.probeIssue(ref)
            if (!issue.ok) throw new Error(`Couldn't read ${target} on GitHub: ${pr.reason}`)
            kind = "issue"
          }
        }
        // RE-READ after the probes: the thread may have been steered, archived or re-dispatched while `gh`
        // answered, and the park below belongs to the rest the human was looking at or to none.
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (row.state === "archived" || row.archived === 1 || !row.rested_at || row.rested_at !== before.rested_at) {
          throw new Error("This thread changed before it could be watched")
        }
        if (!existing) {
          const now = Date.now()
          const id = `${kind === "issue" ? "isw" : "prw"}_${randomUUID().replace(/-/g, "").slice(0, 12)}`
          ctx.storage.armPrWatch({ id, slug: input.slug, kind, owner: ref.owner, repo: ref.repo, number: ref.number, createdAtMs: now, expiresAtMs: now + PR_WATCH_FOR_MAX_MS, registeredBy: "human" })
        }
        if (!ctx.storage.setBgSnoozeRestedAtIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, row.rested_at)) {
          throw new Error("This thread changed before it could be watched")
        }
        ctx.board.refresh()
        return { target, kind, alreadyArmed: existing !== undefined }
      },
    }),

    dropOwnPrWatch: mutation({
      input: DropOwnPrWatchInput,
      output: DropOwnPrWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // dropped even if a worker somehow learned it.
        const dropped = ctx.storage.dropPrWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: armedPrWatchViews(input.slug) }
      },
    }),

    // ---- REGISTERED COMMAND WATCHES (add / drop / list) -------------------------------------------
    // `ntwinectl watch-command`: a shell command the SERVER re-runs on a cadence until it exits 0 (scheduler
    // SOURCE 16, command-watch.ts). Slug-only like every worker registry. The GATE runs before anything
    // else, the idempotent short-circuit included: whether ntwine may run commands for this thread at all
    // is the first question, and a thread that has lost the right must not be told its old watch stands.
    addOwnCommandWatch: mutation({
      input: AddOwnCommandWatchInput,
      output: AddOwnCommandWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before registering a command watch on it")
        }
        const service = ctx.commandWatches
        const refusal = service ? service.refusal(row) : `this server cannot run command watches. ${COMMAND_WATCH_FALLBACK}`
        if (refusal) {
          return { refused: `ntwine will not run a command watch for this thread: ${refusal}`, alreadyArmed: false, passed: false, watches: armedCommandWatchViews(input.slug) }
        }
        const command = input.command.trim()
        const armed = ctx.storage.listCommandWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT ON THE COMMAND TEXT, for the PR watcher's reason: re-registering after a compaction
        // is the careful case, and a second row would run the same check twice and wake twice.
        const existing = armed.find((w) => w.command === command)
        if (existing) {
          return {
            id: existing.id, alreadyArmed: true, passed: false,
            expiresAt: new Date(existing.expires_at).toISOString(), every: formatCommandWatchDuration(existing.every_ms),
            watches: armedCommandWatchViews(input.slug),
          }
        }
        if (armed.length >= COMMAND_WATCH_MAX_ARMED) {
          throw new Error(`this thread already has ${armed.length} command watches armed (the limit is ${COMMAND_WATCH_MAX_ARMED}) — drop one first`)
        }
        const everyAsked = parseAwaitingDurationRaw(input.every)
        if (everyAsked === null) throw new Error(`\`--every ${input.every}\` is not a duration — give one like \`5m\` or \`1h\` (min 1m, max 24h)`)
        const forAsked = parseAwaitingDurationRaw(input.for)
        if (forAsked === null) throw new Error(`\`--for ${input.for}\` is not a duration — give one like \`2h\` or \`3d\` (max 7d)`)
        // CLAMPED, NOT REFUSED, and REPORTED — every `for` in the product follows that rule.
        const everyMs = Math.min(COMMAND_WATCH_EVERY_MAX_MS, Math.max(COMMAND_WATCH_EVERY_MIN_MS, everyAsked))
        const forMs = Math.min(forAsked, COMMAND_WATCH_FOR_MAX_MS)
        const clamped = {
          ...(everyMs !== everyAsked ? { every: input.every } : {}),
          ...(forMs !== forAsked ? { for: input.for } : {}),
        }
        // THE FIRST CHECK, before anything is stored. Exit 0 means the condition already holds: nothing
        // is armed, and the worker carries on now instead of resting a whole cadence to be told so.
        const first = await service!.probe(input.slug, command)
        const firstRun: CommandWatchRun | undefined = first
          ? { at: new Date(first.finishedAtMs).toISOString(), outcome: first.outcome, exitCode: first.exitCode, output: first.output }
          : undefined
        if (first?.outcome === "exit" && first.exitCode === 0) {
          return { alreadyArmed: false, passed: true, firstRun, watches: armedCommandWatchViews(input.slug) }
        }
        // A COMMAND THAT CANNOT RUN HERE is refused, not armed: it would fail every check for a week while
        // the worker rests believing it waits on the condition. 127 and 126 are the shell's own "not
        // found" and "not executable" — almost always a binary on the worker's PATH and not the
        // server's. An `error` is a shell that never started.
        if (first && (first.outcome === "error" || (first.outcome === "exit" && (first.exitCode === 126 || first.exitCode === 127)))) {
          return {
            refused:
              `ntwine ran your command once to check it, and it could not run here (${first.outcome === "error" ? "the shell did not start" : `\`/bin/sh\` exited ${first.exitCode}`}). ` +
              `The server runs it with \`/bin/sh -c\` in ${ctx.project.dir}, with the server's own PATH, not your shell's: ` +
              `use absolute paths, or ${COMMAND_WATCH_FALLBACK.charAt(0).toLowerCase()}${COMMAND_WATCH_FALLBACK.slice(1)}`,
            alreadyArmed: false, passed: false, firstRun, watches: armedCommandWatchViews(input.slug),
          }
        }
        const now = Date.now()
        const id = `cmw_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armCommandWatch({
          id, slug: input.slug, command, everyMs, createdAtMs: now, expiresAtMs: now + forMs,
          // A first check cut short by the registration's own short timeout is NOT recorded: the
          // scheduler runs it again at once with the full timeout, rather than a cadence from now.
          ...(first && first.outcome !== "timeout"
            ? { firstRun: { atMs: first.finishedAtMs, outcome: first.outcome, exitCode: first.exitCode, output: first.output } }
            : {}),
        })
        ctx.board.refresh()
        return {
          id, alreadyArmed: false, passed: false, ...(firstRun ? { firstRun } : {}),
          expiresAt: new Date(now + forMs).toISOString(), every: formatCommandWatchDuration(everyMs),
          ...(Object.keys(clamped).length ? { clamped } : {}),
          watches: armedCommandWatchViews(input.slug),
        }
      },
    }),

    dropOwnCommandWatch: mutation({
      input: DropOwnCommandWatchInput,
      output: DropOwnCommandWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, like every drop.
        const dropped = ctx.storage.dropCommandWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: armedCommandWatchViews(input.slug) }
      },
    }),

    listOwnCommandWatches: mutation({
      input: ListOwnCommandWatchesInput,
      output: OwnCommandWatchesResult,
      handler: async ({ input }) => ({ watches: armedCommandWatchViews(input.slug) }),
    }),

    // ---- THE WORKER'S OWN WATCHES on its own running work (add / drop) --------------------------
    // `ntwinectl watch` and `ntwinectl unwatch`. A wait stops being a line the worker restates in a
    // fence at every rest and becomes a row it creates once — see plans/rest-by-registration.md. Same
    // caller and therefore the same rules as the PR watchers above: slug-only, no thread parameter.
    addOwnWatch: mutation({
      input: AddOwnWatchInput,
      output: AddOwnWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before registering a watch on it")
        }
        const target = input.target.trim()
        // IDEMPOTENT ON (kind, target), and checked BEFORE liveness — the same order the PR watcher
        // uses, for the same reason. Re-registering after a compaction is the common, careful case, and
        // a re-arm must never be able to move an expiry the human is already reading.
        const already = ctx.storage.listThreadWatches(input.slug, { armedOnly: true })
          .find((w) => w.kind === input.kind && w.target === target)
        if (already) {
          return { id: already.id, kind: already.kind, target, alreadyArmed: true, watches: armedOwnWatchViews(input.slug) }
        }
        // REFUSED, not stored, on both counts below. A watch that can never fire is worse than no watch,
        // because the worker rests believing it is covered.
        const live = resolveLiveWatchTarget(ctx.tailer.get(input.slug), target)
        if (!live) {
          throw new Error(
            `nothing running on this thread answers to \`${target}\` — a watch only ever names work that is ` +
            "already live, and work that has already finished needs no watch at all. Run `ntwinectl activity` for the " +
            "exact ids of everything you have running.",
          )
        }
        // THE KIND IS RESOLVED FROM TELEMETRY, so a mismatch is NAMED rather than guessed at: the handles
        // are opaque on both sides and shape could never have told them apart. This is the miss that filed
        // two sub-agents under a "Background shells" heading on 2026-08-26.
        if (live.kind !== input.kind) {
          const said = input.kind === "agent" ? "sub-agent" : "background shell"
          const is = live.kind === "agent" ? "sub-agent" : "background shell"
          throw new Error(`\`${target}\` is a ${is}, not a ${said} — register it with \`ntwinectl watch ${live.kind}\`.`)
        }
        const armed = ctx.storage.listThreadWatches(input.slug, { armedOnly: true })
        if (armed.length >= OWN_WATCH_MAX_ARMED) {
          throw new Error(`this thread already holds ${armed.length} watches (the limit is ${OWN_WATCH_MAX_ARMED}) — drop one first`)
        }
        // REQUIRED, and unparseable is an ERROR — unlike the PR watcher's optional `for`, which is optional
        // only for sessions whose MCP binary predates the field. This RPC has no such sessions.
        const asked = parseAwaitingDurationRaw(input.for)
        if (asked === null) {
          throw new Error(`\`for: ${input.for}\` is not a duration — give one like \`30m\`, \`2h\` or \`3d\` (max 24h)`)
        }
        // Clamped, not refused, and REPORTED — the same rule as the PR watcher above. The ceiling stays a
        // day here because this names a shell or a sub-agent, which does not outlive its session.
        const forMs = Math.min(asked, AWAITING_FOR_MAX_MS)
        const clampedFrom = asked > AWAITING_FOR_MAX_MS ? { clampedFrom: input.for } : {}
        const now = Date.now()
        const id = `wch_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armThreadWatch({ id, slug: input.slug, kind: input.kind, target, createdAtMs: now, expiresAtMs: now + forMs })
        ctx.board.refresh()
        return { id, kind: input.kind, target, alreadyArmed: false, ...clampedFrom, watches: armedOwnWatchViews(input.slug) }
      },
    }),

    // ---- A BACKGROUND SHELL'S RUNTIME BUDGET (`ntwinectl extend-shell`) -----------------------------
    // Sets a shell's budget to end `for` from NOW — moving a declared one, or giving one to a shell that
    // was launched without (shell-budget.ts: there is no default). Same caller and
    // same rules as the watches around it: slug-only, and the handle checked against what is actually
    // RUNNING rather than stored on trust — an extension of a shell that has finished would be a row
    // nothing ever reads, and the worker would believe it bought time for work that is already over.
    // Durable (storage `shell_budget`), so a restart neither drops the extension nor re-warns early.
    extendOwnShell: mutation({
      input: ExtendOwnShellInput,
      output: ExtendOwnShellResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        const wanted = input.shell.trim()
        const tele = ctx.tailer.get(input.slug)
        const shell = tele?.bgShells?.find((sh) => sh.state === "running" && (sh.id === wanted || sh.taskId === wanted || sh.label === wanted))
        if (!shell?.id) {
          if (resolveLiveWatchTarget(tele, wanted)?.kind === "agent") {
            throw new Error(`\`${wanted}\` is a sub-agent, not a background shell — sub-agents carry no runtime budget, so there is nothing to extend.`)
          }
          throw new Error(
            `no background shell running on this thread answers to \`${wanted}\` — it has already finished (or been ` +
            "stopped), or the id is wrong. Call `activity` for the exact ids of everything you have running.",
          )
        }
        // A shell launched WITHOUT a budget is extendable — this is how it gets one (and the only way a
        // codex exec ever does). A Monitor is not: it runs to its own `timeout_ms` or `persistent` session.
        if (shell.monitor) {
          throw new Error(`\`${wanted}\` is a Monitor, which carries no runtime budget (it runs until its own timeout or \`TaskStop\`), so there is nothing to extend.`)
        }
        const asked = parseAwaitingDurationRaw(input.for)
        if (asked === null) throw new Error(`\`for: ${input.for}\` is not a duration — give one like \`30m\` or \`2h\` (max 24h)`)
        // Clamped, not refused, and REPORTED — the rule every other `for:` here follows.
        const forMs = Math.min(asked, SHELL_BUDGET_MAX_MS)
        const now = Date.now()
        ctx.storage.extendShellBudget({ slug: input.slug, shellId: shell.id, startedAt: shell.startedAt, deadlineAtMs: now + forMs, nowMs: now })
        return {
          shell: shell.taskId ?? shell.id,
          label: shell.label,
          budgetEndsAt: new Date(now + forMs).toISOString(),
          ...(asked > SHELL_BUDGET_MAX_MS ? { clampedFrom: input.for } : {}),
        }
      },
    }),

    // ---- THE THREAD'S TIME LIMIT (ARCHITECTURE.md § Time limits, deadline.ts) ----------------------------------
    // Two doors onto one row, because the rule between them is the point: ONLY THE HUMAN may extend a
    // deadline the human set. `setThreadDeadline` is the drawer's (and refuses a worker's transport,
    // which app.ts records for this route — dispatch-caller.ts); `ownDeadline` is `ntwinectl deadline`,
    // which may read any deadline, set one where there is none, extend one the worker set itself, and
    // clear any deadline (so a thread that finished its time-boxed goal and moved on to new work can
    // drop a stale limit). Every write is a new GENERATION (`deadline_set_at`), so the check-ins start
    // over against the new budget.
    setThreadDeadline: mutation({
      input: SetThreadDeadlineInput,
      output: z.object({ deadline: ThreadDeadlineView.nullable() }),
      handler: async ({ input }) => {
        if (dispatchCaller() === "worker") {
          throw new Error("A worker sets its own time limit with `ntwinectl deadline`; this control is the user's.")
        }
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        const before = rowDeadline(row)
        const nowMs = Date.now()
        if (input.deadline === null) {
          if (ctx.storage.clearDeadline(input.slug)) {
            noticeDeadline(input.slug, { kind: "cleared" }, nowMs)
            reachChildren(ctx, input.slug, { kind: "cleared" }, nowMs)
          }
        } else {
          const atMs = Date.parse(input.deadline)
          if (atMs - nowMs < DEADLINE_MIN_MS) throw new Error("A time limit must end at least 1m from now.")
          if (atMs - nowMs > DEADLINE_MAX_MS) throw new Error("A time limit can be at most 7d from now.")
          const setAt = new Date(nowMs).toISOString()
          ctx.storage.setDeadline(input.slug, { deadlineAt: new Date(atMs).toISOString(), setAt, setBy: "human" })
          noticeDeadline(input.slug, { kind: "set", deadline: { atMs, setAtMs: nowMs }, previousAtMs: before?.atMs }, nowMs)
          reachChildren(ctx, input.slug, { kind: "set", atMs }, nowMs)
        }
        ctx.board.refresh()
        ctx.scheduler?.kick?.()
        return { deadline: deadlineView(input.slug) }
      },
    }),

    // THE MACHINE-WIDE WRAP-UP: one deadline, and the human's note, on every Running thread in every open
    // project — the way to say "restarting in 15m" before a reboot ends the broker daemons an ntwine restart
    // would not. Running means the rail's own band (`activeBandThread`) less the rows parked on a wait their
    // worker declared (`agentParked`): a queued thread is already at rest, and a parked one — snoozed by the
    // human or by its worker — waits on a registration that outlives the reboot, so none of them is woken. A thread
    // already due SOONER keeps its time, but still gets a new generation so the note reaches it.
    setRunningDeadlines: mutation({
      input: SetRunningDeadlinesInput,
      output: SetRunningDeadlinesResult,
      handler: async ({ input }) => {
        if (dispatchCaller() === "worker") throw new Error("Only the user can set a time limit on every running thread.")
        const nowMs = Date.now()
        // `deadline: null` lifts every Running thread's limit, whoever set it — the wrap-up called off.
        const atMs = input.deadline === null ? null : Date.parse(input.deadline)
        if (atMs !== null && atMs - nowMs < DEADLINE_MIN_MS) throw new Error("A time limit must end at least 1m from now.")
        if (atMs !== null && atMs - nowMs > DEADLINE_MAX_MS) throw new Error("A time limit can be at most 7d from now.")
        const setAt = new Date(nowMs).toISOString()
        const note = input.note || undefined
        let threads = 0
        let projects = 0
        let children = 0
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board, ctx }]
        for (const { project, board, ctx: tenant } of open) {
          const target = tenant ?? (project.id === ctx.project.id ? ctx : undefined)
          if (!target) continue
          let snapshot: BoardSnapshot
          try {
            snapshot = await board.snapshot()
          } catch {
            continue // a board stopping mid-walk, as in projectsRailCounts
          }
          let here = 0
          for (const thread of snapshot.threads) {
            // A QUEUED thread whose children are still running is in it too: its work is in flight even
            // though the thread is at rest (2026-10-08, one such thread's two children got nothing). Its
            // limit and the children's are set, but the RESTING worker is not woken: it has handed off,
            // and its children's results wake it anyway.
            const running = activeBandThread(thread) && !agentParked(thread)
            const resting = !running && queuedThread(thread) && (target.tailer.liveMailboxes?.(thread.id).length ?? 0) > 0
            if (!running && !resting) continue
            const row = target.storage.getSession(thread.id)
            if (!row || row.state === "archived" || row.archived === 1 || isHeldRow(row)) continue
            if (atMs === null) {
              if (!target.storage.clearDeadline(thread.id)) continue
              if (running) noticeDeadline(thread.id, { kind: "cleared" }, nowMs, target)
              children += reachChildren(target, thread.id, { kind: "cleared" }, nowMs)
              here++
              continue
            }
            const before = rowDeadline(row)
            const due = before && before.atMs < atMs ? before.atMs : atMs
            if (!target.storage.setDeadline(thread.id, { deadlineAt: new Date(due).toISOString(), setAt, setBy: "human" })) continue
            if (running) noticeDeadline(thread.id, { kind: "set", deadline: { atMs: due, setAtMs: nowMs }, previousAtMs: before?.atMs, note }, nowMs, target)
            children += reachChildren(target, thread.id, { kind: "set", atMs: due, ...(note ? { note } : {}) }, nowMs)
            here++
          }
          if (here === 0) continue
          threads += here
          projects++
          target.board.refresh()
          target.scheduler?.kick?.()
        }
        return { threads, projects, children }
      },
    }),

    ownDeadline: mutation({
      input: OwnDeadlineInput,
      output: OwnDeadlineResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        const current = rowDeadline(row)
        if (input.action === "read") return { deadline: deadlineView(input.slug) }
        const humans = current?.setBy === "human"
        if (input.action === "clear") {
          if (ctx.storage.clearDeadline(input.slug)) {
            reachChildren(ctx, input.slug, { kind: "cleared", by: "worker" }, Date.now())
          }
        } else {
          if (input.action === "set" && current) {
            throw new Error(humans
              ? "This thread already has a deadline the user set; only the user can move it. `read` shows it."
              : "This thread already has a deadline you set — use `extend` to move it.")
          }
          if (input.action === "extend" && !current) throw new Error("This thread has no deadline to extend — use `set` to give it one.")
          if (input.action === "extend" && humans) {
            throw new Error("The user set this deadline, and only the user can extend it. Hand over the best you have by then, and say in your handoff what more time would buy.")
          }
          const nowMs = Date.now()
          let atMs: number
          if (input.at !== undefined) atMs = Date.parse(input.at)
          else if (input.for !== undefined) {
            const parsed = parseDeadlineInput(input.for, nowMs)
            if (!parsed.ok || parsed.kind !== "duration") {
              throw new Error(`\`for: ${input.for}\` is not a duration — give one like \`30m\`, \`2h\` or \`1h 30m\` (at least 1m, at most 7d)`)
            }
            atMs = parsed.atMs
          } else throw new Error("give `for` (a duration from now) or `at` (an ISO instant)")
          if (atMs - nowMs < DEADLINE_MIN_MS) throw new Error("A deadline must end at least 1m from now.")
          if (atMs - nowMs > DEADLINE_MAX_MS) throw new Error("A deadline can be at most 7d from now.")
          if (input.action === "extend" && current && atMs <= current.atMs) {
            throw new Error(`\`extend\` moves a deadline later; this one is already ${new Date(current.atMs).toISOString()}.`)
          }
          ctx.storage.setDeadline(input.slug, { deadlineAt: new Date(atMs).toISOString(), setAt: new Date(nowMs).toISOString(), setBy: "worker" })
        }
        ctx.board.refresh()
        ctx.scheduler?.kick?.()
        return { deadline: deadlineView(input.slug) }
      },
    }),

    // The thread's deadline, read-only, for the worker plugin's dispatch hook
    // (cc-worker/hooks/agent-deadline.mjs): a sub-agent's share is carved from what this returns at the
    // moment the worker dispatches it. A query, not `ownDeadline`'s `read`, because a hook speaks GET.
    threadDeadline: query({
      input: z.object({ slug: ThreadSlug }).strict(),
      output: OwnDeadlineResult,
      handler: async ({ input }) => ({ deadline: deadlineView(input.slug) }),
    }),

    dropOwnWatch: mutation({
      input: DropOwnWatchInput,
      output: DropOwnWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // dropped even if a worker somehow learned it.
        const dropped = ctx.storage.dropThreadWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: armedOwnWatchViews(input.slug) }
      },
    }),

    // ---- THE WORKER'S REGISTERED QUESTIONS (ask / unask) + the human's answer -------------------
    // `ntwinectl ask` and `ntwinectl unask`, plus the two the CARD calls. See
    // plans/rest-by-registration.md: a question stops being a fenced block with the lifetime of the
    // message carrying it and becomes a row that survives the worker saying anything else.
    //
    // NOT AN INTERACTION, deliberately. The typed `agent-question` interaction beside this one has the
    // durability and the server-minted id — but it is created by a RUNTIME ADAPTER and never by an RPC,
    // precisely so a model cannot mint one ("there is deliberately no public/provider-spoofable create
    // RPC", above). `ask` IS a model-callable RPC, so it gets its own registry rather than a hole in
    // that rule. The two converge again at the CARD, which reads both through one adapter.
    ask: mutation({
      input: AskInput,
      output: AskResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before asking a question on it")
        }
        // AUTONOMOUS MODE REFUSES THE ASK, and the refusal lands at the exact moment of temptation —
        // which no amount of contract text read hours earlier can do. The tool stays PRESENT rather than
        // being hidden: a worker that wants to ask and finds nowhere to put it fakes a question in prose
        // that nothing parses, and the human never sees it at all.
        const goal = autonomousGoal(row)
        // A batch of SECRET requests is exempt: a credential is not a call the worker can decide, it is
        // a value only the human holds — the same footing as `steps:`, which autonomous mode allows.
        // So is an MCP server request: whether a worker may hold the operator's desktop is theirs to say.
        if (goal && !input.questions.every((q) => q.secret || q.mcp)) {
          throw new Error(
            "This thread is running autonomously — decide it yourself and proceed. Its standing " +
            `instruction is:\n\n${goal}\n\nSay which way you went and why in your write-up, so the ` +
            "user can course-correct. If the call is genuinely theirs — something destructive or " +
            "irreversible — say so in your final message instead; a thread on autonomous mode is not a " +
            "thread with no user reading it. An ACT only the user can perform (a sign-in, an approval, " +
            "a button you may not press) is not a call: list it under `steps:` in an ```awaiting fence, " +
            "which autonomous mode allows.",
          )
        }
        // REFUSED, not stored, and named one fault at a time in the worker's own vocabulary — a shape
        // zod accepts can still be a question nobody can answer (a `multi` with no options renders as a
        // free-text box, silently).
        const faults = input.questions.flatMap((q) => askedQuestionFaults(q))
        if (faults.length > 0) throw new Error(faults.join("\n"))
        // AN MCP SERVER REQUEST IS WORDED BY THE SERVER (mcp-requests.ts): the worker names the server and
        // gives a reason, and the card it gets is the same for every worker, so what the human approves is
        // never the worker's paraphrase of it.
        input.questions = input.questions.map((q) => {
          if (!q.mcp) return q
          if (row.backend && row.backend !== "claude") throw new Error("MCP server requests are for Claude threads; a Codex worker loads the servers in ~/.codex/config.toml itself")
          const requestable = requestableMcpServers(workDirOf(ctx.project), { grants: threadMcpGrants(ctx.storage.listThreadQuestions(input.slug)) })
          const server = requestable[q.mcp]
          if (!server) throw new Error(`"${q.mcp}" is not one of the user's MCP servers this thread could request${Object.keys(requestable).length ? ` — those are: ${Object.keys(requestable).join(", ")}` : " — there are none (it may already be mounted)"}`)
          const pending = ctx.storage.listThreadQuestions(input.slug, { openOnly: true }).some((open) => parseQuestionSpec(open.spec)?.mcp === q.mcp)
          if (pending) throw new Error(`A request for "${q.mcp}" is already open on this thread`)
          return mcpRequestQuestion(q.mcp, server, q.question)
        })
        // A PIVOT STICKS: a question dropped is never asked again (David 2026-09-28, after a worker
        // `unask`ed both of its stale cards and re-registered them word for word under the human's
        // unrelated next request). Dropping is an act — the human's ×, or the worker's own `unask` after
        // the human's newest typed message. And a question the human typed past is not asked again
        // either while its card is still open (2026-10-14; see pivotTwin) — unless it is the question
        // this one REVISES with changed content (2026-11-24; see askRevision).
        const revisions = input.questions.flatMap((q) => {
          if (!q.revises) return []
          const checked = askRevision(input.slug, q)
          if ("refusal" in checked) throw new Error(checked.refusal)
          return [checked.prior]
        })
        // Both refusals below name the one way back, for the case the rule was never meant to catch.
        const revisionHint = "Only if that message CHANGED what the question is about — a draft to rewrite, a diff to " +
          "redo — and the call is still the user's, ask it with the revised content and `\"revises\": \"<the earlier id>\"` on the question."
        const twins = input.questions.flatMap((q) => {
          const prior = pivotTwin(input.slug, q)
          return prior ? [{ q, prior }] : []
        })
        // STILL OPEN, TYPED PAST: its card is still there to answer, so the refusal says so and stops.
        const passedOver = twins.filter(({ prior }) => prior.state === "open")
        if (passedOver.length > 0) {
          throw new Error(
            `${passedOver.map(({ q, prior }) => `"${q.question.slice(0, 120)}" repeats ${prior.id}`).join("\n")}\n\n` +
            `The user typed past ${passedOver.length === 1 ? "it" : "them"}. ${passedOver.length === 1 ? "It is" : "They are"} still answerable where you asked, ` +
            "and an answer reaches you when it is given. Do not ask again: carry on with what the user's newest message asks. " +
            revisionHint,
          )
        }
        const reasked = twins.map(({ q, prior }) => {
          const why = prior.state === "dismissed" ? "which the user dismissed" : "which you withdrew after the user's newest message"
          return `"${q.question.slice(0, 120)}" repeats ${prior.id}, ${why}.`
        })
        if (reasked.length > 0) {
          throw new Error(
            `${reasked.join("\n")}\n\nA question dropped that way is not asked again, in these words or any others: ` +
            "decide it yourself — do what the user's newest message asks — and say which way you went in " +
            "your write-up." + (twins.some(({ prior }) => prior.state === "withdrawn") ? ` ${revisionHint}` : ""),
          )
        }
        // NO CAP ON THE OPEN SET. Twelve was refused here until 2026-09-03 ("a worker holding more than
        // this is refusing to decide"); the maintainer had it removed with the tool's other count caps.
        const now = Date.now()
        // A revised question REPLACES its prior: one still open is withdrawn here, so the human never
        // sees the old draft beside the new one.
        for (const prior of revisions) if (prior.state === "open") ctx.storage.withdrawThreadQuestion(input.slug, prior.id, now)
        const registered = input.questions.map((spec) => {
          const id = `qst_${randomUUID().replace(/-/g, "").slice(0, 12)}`
          // A question trumps a done — see setOwnThreadTimer.
          ctx.storage.clearThreadDone(input.slug)
          ctx.storage.askThreadQuestion({ id, slug: input.slug, spec: JSON.stringify(spec), askedAtMs: now })
          return questionView(input.slug, id, spec, now)
        })
        ctx.board.refresh()
        return { registered, open: openQuestionViews(input.slug) }
      },
    }),

    unask: mutation({
      input: UnaskInput,
      output: UnaskResult,
      handler: async ({ input }) => {
        // Slug-scoped in storage, so one thread can never withdraw another's question.
        const withdrawn = ctx.storage.withdrawThreadQuestion(input.slug, input.id, Date.now())
        if (withdrawn) ctx.board.refresh()
        return { withdrawn, open: openQuestionViews(input.slug) }
      },
    }),

    // ---- and the two the CARD calls -------------------------------------------------------------
    answerQuestions: mutation({
      input: AnswerQuestionsInput,
      output: AnswerQuestionsResult,
      handler: ({ input }) => audit(
        "answerQuestions",
        () => ({ project: thisProject, thread: input.slug, detail: { answers: input.answers.map((answer) => answerDigest(input.slug, answer)) } }),
        async () => {
          const settled = settleQuestionAnswers(input.slug, input.answers, Date.now())
          await applyMcpGrants(input.slug, settled)
          const answered = settled.map((answer) => answer.questionId)
          // ANSWERING IS NOT DELIVERING. The row is stored answered-but-undelivered and the scheduler
          // hands it over (evalQuestionAnswers), so an answer given while the worker's process is down
          // survives the gap instead of being lost in the same silence the fence lost the question in.
          //
          // BUT THE HUMAN IS RIGHT HERE, so the sweep runs NOW rather than up to a whole tick from now.
          // Waiting for it cost a mean five seconds in which the question card was already gone and the
          // answer had not arrived, and the thread — at rest, with nothing registered any more — drew the
          // residual "Rested without a sign-off" card in the hole (maintainer 2026-08-27: "I get a little
          // card that, for like 5+ seconds, just says that the thread rested without a sign-off before it
          // shows up my answer"). The durable path is unchanged: this only skips the wait.
          //
          // AN ANSWER REOPENS AN ARCHIVED THREAD, as a typed message does. A worker may sign off `done`
          // past a question the human typed past (2026-10-14), so the card can still be answered after
          // the thread is archived — and delivery skips an archived thread, so the answer would sit.
          if (answered.length > 0) {
            const row = ctx.storage.getSession(input.slug)
            if (row) reopenArchivedThreadForFollowUp(ctx, row)
            ctx.board.refresh()
            ctx.scheduler.kick()
          }
          return { answered, open: openQuestionViews(input.slug) }
        },
        (result) => ({ detail: { answered: result.answered } }),
      ),
    }),

    // The card's report on a question's default: the human is working on it, or pressed the countdown's ×.
    holdQuestionDefault: mutation({
      input: HoldQuestionDefaultInput,
      output: HoldQuestionDefaultResult,
      handler: async ({ input }) => {
        const held = ctx.storage.holdQuestionDefault(input.slug, input.id, input.action, Date.now())
        // The countdown on every open surface moves with it.
        if (held) ctx.board.refresh()
        return { held }
      },
    }),

    dismissQuestions: mutation({
      input: DismissQuestionsInput,
      output: DismissQuestionsResult,
      handler: async ({ input }) => {
        const now = Date.now()
        const dismissed: string[] = []
        for (const id of input.ids) {
          const q = ctx.storage.getThreadQuestion(id)
          if (!q || q.thread_slug !== input.slug || q.state !== "open") continue
          // A DANGER-TAGGED QUESTION CANNOT BE DISMISSED, and the refusal lives here rather than only in
          // the card: a generic close icon is not consent for something irreversible, and declining is a
          // real option INSIDE the question. Skipped rather than thrown — the card does not offer the x
          // on one of these, so reaching this line at all means something other than the card called.
          if (parseQuestionSpec(q.spec)?.danger) continue
          if (ctx.storage.dismissThreadQuestion(id, now)) dismissed.push(id)
        }
        // NO WAKE. The human dismissing questions is almost always dismissing several in a row and is
        // sitting right there, so a wake per x would be a turn per click. The worker is told at its next
        // wake, in the same message as any answers (questionAnswerMessage).
        if (dismissed.length > 0) ctx.board.refresh()
        return { dismissed, open: openQuestionViews(input.slug) }
      },
    }),

    // ---- `done`: the completion verb, and the one call ntwine can REFUSE --------------------------
    markOwnDone: mutation({
      input: MarkOwnDoneInput,
      output: MarkOwnDoneResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        // THE GATE. A worker must resolve or drop what it REGISTERED before it can claim to be
        // finished: an unanswered question dies with the done card, and a live wait means the thing it
        // was waiting for has not happened yet. Both are refusals a fence could never make — a fence is
        // a sentence in a message, so by the time anything could object the card has already rendered.
        //
        // REGISTRATIONS ONLY, deliberately. A background shell or a sub-agent the worker never
        // registered does not block this: ntwine cannot tell a build from a dev server, only the worker
        // can, and the registration IS that judgement. Gating on raw liveness would make `done`
        // unreachable for any thread that left a log tail running.
        const blockingQuestions = heldQuestions(input.slug)
        const humanWatchIds = new Set(ctx.storage.listPrWatches(input.slug, { armedOnly: true }).filter((w) => w.registered_by === "human").map((w) => w.id))
        const blockingWatches = [
          ...armedOwnWatchViews(input.slug).map((w) => ({
            id: w.id,
            what: `${w.kind === "agent" ? "sub-agent" : "shell"}: ${w.label ? `${w.label} (${w.target})` : w.target}`,
          })),
          // NOT a watcher the HUMAN armed from the done card (watchDoneRef): that one is theirs, not this
          // worker's outstanding wait, and refusing `done` over it would push the worker to drop it.
          ...armedPrWatchViews(input.slug).filter((w) => !humanWatchIds.has(w.id)).map((w) => ({ id: w.id, what: `${w.kind === "issue" ? "issue" : "pull request"}: ${w.target}` })),
          ...ctx.storage
            .listThreadTimers(input.slug, { armedOnly: true })
            .map((t) => ({ id: t.id, what: `timer, fires ${new Date(t.fire_at).toISOString()}` })),
          ...ctx.storage
            .listCommandWatches(input.slug, { armedOnly: true })
            .map((w) => ({ id: w.id, what: `command watch: ${w.command.trim().replace(/\s+/g, " ").slice(0, 120)}` })),
        ]
        // A quiet finish is refused BEFORE the gate is consulted when it cannot apply at all, so a worker
        // that reached for it on an ordinary thread learns that first.
        if (input.quiet && !row.schedule_id) {
          throw new Error("`quiet` is only for a scheduled run, and this thread is not one. Call `done` without it: your card stays in the user's queue.")
        }
        if (blockingQuestions.length > 0 || blockingWatches.length > 0) {
          return { done: false, blockingQuestions, blockingWatches }
        }
        // A secret the worker did not `rm` itself is finished with once it signs off: drop it now rather
        // than hold it in memory to the TTL (secret-files.ts).
        releaseThreadSecrets(ctx.project.stateDir, input.slug)
        // QUIET: a scheduled run with nothing for the human goes straight to Done, and its body's first
        // line becomes the run's line in the schedule's history (schedules.ts quietDone).
        if (input.quiet) {
          if (!ctx.schedules) throw new Error("Schedules are not available on this server")
          ctx.schedules.quietDone(input.slug, input.body)
          return { done: true, blockingQuestions: [], blockingWatches: [] }
        }
        ctx.storage.markThreadDone(input.slug, input.body, Date.now())
        ctx.board.refresh()
        // Read after the write so a transcript that cannot be read never costs the worker its done.
        let unwritten = false
        let standing = false
        try {
          const messages = readLatestThreadTranscriptPage(ctx.project, ctx.storage, input.slug, ctx.backendFor).messages
          unwritten = nothingWrittenSinceHuman(messages)
          standing = !unwritten && signedOffInPlace(messages)
        } catch {}
        return { done: true, blockingQuestions: [], blockingWatches: [], ...(unwritten ? { unwritten } : {}), ...(standing ? { standing } : {}) }
      },
    }),

    listOwnPrWatches: mutation({
      input: ListOwnPrWatchesInput,
      output: OwnPrWatchesResult,
      handler: async ({ input }) => ({ watches: armedPrWatchViews(input.slug) }),
    }),

    // The SUPERSEDED worker procedures, aliased onto the row above — see SetOwnThreadStopHookInput for
    // why they cannot simply be deleted. A worker's MCP server outlives every server restart, so these
    // three names are still arriving from sessions dispatched before the merge; without them those
    // workers get a bare 404 from the one tool that keeps a long effort moving.
    //
    // `setOwnThreadStopHook` owned the ON-REST trigger.
    setOwnThreadStopHook: mutation({
      input: SetOwnThreadStopHookInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "rest", { prompt: input.prompt, enabled: input.enabled })
      },
    }),

    // `setOwnThreadHeartbeat` owned the ON-SCHEDULE trigger, and `setThreadHeartbeat` is the older build's
    // name for the same call — it omitted `enabled` entirely, so a non-null prompt IS the arming.
    setOwnThreadHeartbeat: mutation({
      input: SetOwnThreadHeartbeatInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "schedule", {
          prompt: input.prompt,
          enabled: input.enabled ?? input.prompt !== null,
          intervalSeconds: input.intervalSeconds,
        })
      },
    }),
    setThreadHeartbeat: mutation({
      input: SetOwnThreadHeartbeatInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "schedule", {
          prompt: input.prompt,
          enabled: input.enabled ?? input.prompt !== null,
          intervalSeconds: input.intervalSeconds,
        })
      },
    }),

    // ASK FOR AN UPDATE — the resting card's verb for a parked thread. A park on running sub-agents never
    // wakes its worker on its own (scheduler evalParkIntegrity); this is the check-in on demand, so the
    // human need not wait for a child's return to hear where a long orchestration stands. The scheduler mints it
    // (SOURCE 12) rather than this handler, so it shares the expiry's status lines, its check-in steps and
    // its dedupe. Refused unless the thread is resting on an awaiting fence: anything else has no park
    // to check in on, and a working thread will report on its own.
    requestParkCheckIn: mutation({
      input: z.object({ slug: ThreadSlug, sessionId: z.string().min(1) }).strict(),
      handler: async ({ input }) => {
        currentOwnedSession(input.slug, input.sessionId)
        const tele = ctx.tailer.get(input.slug)
        const restedAt = tele?.lastAssistantAt
        if (!tele || tele.turn !== "idle" || tele.lastFence?.kind !== "awaiting" || !restedAt) {
          throw new Error("This thread is not waiting on anything; there is no update to ask for")
        }
        if (tele.lastUserAt && Date.parse(tele.lastUserAt) >= Date.parse(restedAt)) {
          throw new Error("This thread already has a message on its way")
        }
        ctx.scheduler.requestCheckIn(input.slug, restedAt)
      },
    }),

    // Delete: the HARD-DELETE verb (Mark as done only files a thread under Done, still listed, still
    // holding its name). Any thread, live or not — a live worker is stopped first, and the web asks
    // before it sends this. See deleteOwnedThread. Idempotent: an already-deleted slug no-ops.
    deleteThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        if (await deleteOwnedThread(ctx, input.slug)) ctx.board.refresh() // the removed row fans out as a delete delta on SSE
      },
    }),

    // Route a link clicked inside the chromeless Chrome --app window to the OS default browser.
    // Without this, http(s) links open within our dedicated user-data-dir profile — the
    // "anonymous Chrome window" the user reported. Validation lives in open-external.ts, which
    // rejects any non-http(s) scheme and spawns `open`/`xdg-open` with an args array (no shell).
    openExternal: mutation({
      input: z.object({ url: z.string() }),
      handler: async ({ input }) => {
        // Awaited so a dead opener (no `xdg-open` on Windows, an editor that is not installed) is
        // the caller's error instead of a swallowed log line (Windows audit 2026-09-11).
        const result = await openExternalUrl(input.url)
        if (!result.opened) throw new Error(result.error)
      },
    }),

    // A local file can be opened only after its canonical real path is contained by the openable roots
    // (home-and-below + temp + project). The HTTP layer already rejects non-local/mismatched origins;
    // this gate means the endpoint never becomes arbitrary remote-origin or whole-filesystem access.
    //
    // When the Local file links app is an editor and a window of it is connected over the editor bridge, the
    // window whose folder holds the file opens it at the position, in-process — no CLI round trip, no
    // guessed window. Otherwise, or when no window answers in time, the opener is spawned with the
    // position (`code -g path:12:3`). A window that answers that it could NOT open the file is the
    // error the page shows; spawning a second opener would fail the same way somewhere less visible.
    openLocalFile: mutation({
      input: z.object({
        path: z.string(),
        image: z.boolean().optional(),
        line: FileLine.optional(),
        column: FileLine.optional(),
        endLine: FileLine.optional(),
      }).strict(),
      output: z.object({ action: z.enum(["opened", "copy"]), path: z.string() }),
      handler: async ({ input }) => {
        const opener = ctx.getSettings().localFileOpener ?? "system"
        const asked = requestedPosition(input)
        // An image goes to the system viewer whatever the setting says, so never to an editor window.
        const kinds = input.image === true ? [] : editorKindsForOpener(opener, process.env)
        const requested = settleWorktreePath(input.path)
        if (ctx.editors && kinds.length > 0) {
          const { path, position } = resolveLocalFileAt(requested, openRoots)
          if (await ctx.editors.openFile(path, asked ?? position, kinds)) return { action: "opened" as const, path }
        }
        return openLocalFile(requested, opener, openRoots, { forceSystem: input.image === true, position: asked })
      },
    }),

    // "Open in editor": the thread's working folder, in the Local file links app when that is an editor and
    // `$EDITOR` otherwise. The folder is the one a terminal on the thread starts in, resolved here.
    //
    // When the thread's recent SUB-AGENTS work in another checkout (thread-cwd.ts subAgentFolders — an
    // orchestrator that stays in the root while its agents build in a sibling worktree), nothing opens:
    // the answer is the CHOICES, and the page asks which (David 2026-10-01: "the open editor should
    // give a dropdown choice"). The pick comes back as `path`, which must be one of the choices — the
    // page still names only folders the server chose.
    openThreadFolder: mutation({
      input: z.object({ slug: ThreadSlug, path: z.string().max(4096).optional() }).strict(),
      output: z.object({
        path: z.string().optional(),
        choices: z.array(z.object({ dir: z.string(), thread: z.boolean(), agents: z.number(), newest: z.string().optional() })).optional(),
      }),
      handler: async ({ input }) => {
        const choices = threadFolderChoices(input.slug)
        if (input.path !== undefined) {
          if (!choices.some((c) => c.dir === input.path)) throw new Error("That folder is no longer one this thread works in")
          return openFolderInEditor(input.path)
        }
        if (choices.length > 1) return { choices }
        return openFolderInEditor(choices[0]!.dir)
      },
    }),

    // The same, for the project itself: `e` with no thread in front of the human opens the project's
    // own folder. No input — the folder is the tenant's, never a path the page names.
    openProjectFolder: mutation({
      input: z.object({}),
      output: z.object({ path: z.string() }),
      handler: async () => openFolderInEditor(workDir),
    }),

    // A local Markdown file's source, for the built-in reader. Same openable-root gate as openLocalFile
    // — the click that reaches here already had to pass it — plus an extension check on BOTH the
    // requested and the canonical path, so this route reads Markdown or nothing. It is the only local
    // gate whose bytes enter the page, which is exactly what a reader is: a link the user clicked,
    // rendered here instead of thrown at the desktop opener.
    localMarkdown: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({ path: z.string(), markdown: z.string(), truncated: z.boolean() }),
      handler: async ({ input }) => readLocalMarkdown(settleWorktreePath(input.path), openRoots),
    }),

    // A file's SOURCE, for the file reader (FileReaderDrawer). The SAME openable roots as the Markdown
    // reader — see readLocalTextFile for why the project-directory-only gate this replaced refused 41%
    // of the files a worker wrote (a worker's checkout is very often a worktree outside the project dir).
    localFile: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({ path: z.string(), text: z.string(), truncated: z.boolean() }),
      handler: async ({ input }) => readLocalTextFile(settleWorktreePath(input.path), openRoots),
    }),

    // Batch-classify path REFERENCES (as they appear in inline code) → their canonical openable path, or
    // null when a candidate doesn't resolve to a real file under the openable roots. The client renders
    // resolved ones as clickable inline code (opened via openLocalFile). Pure read: it only realpath-
    // resolves + stats within the gate, never opening a file nor revealing existence outside it.
    //
    // `base` is the folder the prose's author worked in when that is not the project root — a thread in a
    // worktree, whose `src/a.ts` means its worktree's copy. A relative candidate is tried there first, then
    // at the project root, so a file only the main checkout has (`.ntwine/threads/<id>/notes.md`) still
    // links; the openable-roots gate judges the result either way, so a base outside them resolves nothing.
    resolveLocalPaths: query({
      input: z.object({ paths: z.array(z.string().max(1024)).max(128), base: z.string().max(4096).optional() }).strict(),
      output: z.object({ resolved: z.array(z.object({ input: z.string(), path: z.string().nullable() })) }),
      handler: async ({ input }) => {
        const memo = new Map<string, string | null>()
        const at = (raw: string, dir: string) => resolveOpenableFile(raw, dir, openRoots, homedir(), settleWorktreePath)
        const base = input.base && isAbsolute(input.base) && input.base !== workDir ? input.base : undefined
        const resolved = input.paths.map((raw) => {
          if (!memo.has(raw)) memo.set(raw, (base ? at(raw, base) : null) ?? at(raw, workDir))
          return { input: raw, path: memo.get(raw) ?? null }
        })
        return { resolved }
      },
    }),

    // The sidebar's opener (lib/local-file-links.ts openInHostEditor) hands a path straight to the editor
    // around it, not through the server, so it asks here first: the path as it is while it exists, else
    // the main checkout's copy of a file in a worktree that is gone (settleWorktreePath). Never a realpath
    // — the editor opens what it is given, and a symlink-resolved spelling opens as a file outside its
    // workspace. Says nothing about a path outside the openable roots: that one comes back as asked.
    settleLocalPath: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({ path: z.string() }),
      handler: async ({ input }) => {
        const settled = settleWorktreePath(input.path)
        if (settled === input.path) return { path: input.path }
        try {
          resolveLocalFileAt(settled, openRoots)
          return { path: settled }
        } catch {
          return { path: input.path }
        }
      },
    }),

    // The editor windows connected over the editor bridge — machine-wide, the same answer from every
    // project; the `editors` event pushes each change. Empty when the server has no bridge.
    editorWindows: query({
      output: z.object({ windows: z.array(EditorWindowSummaryOutput) }),
      handler: async () => ({ windows: ctx.editors?.windows() ?? [] }),
    }),

    // WHAT THE HUMAN HAS IN FRONT OF THEM, for a worker (`ntwinectl editor`, cc-worker/lib/ntwine-tools.mjs):
    // the editor windows that have THIS project's folder open — the file in front, the selection and its
    // text, the open tabs, the errors and warnings — the one the human was in last first, and how many
    // windows are connected at all, so "no editor has this project open" can be told from "no editor".
    // Project-scoped by the URL prefix like every worker call. A mutation only because the worker's MCP
    // server POSTs every procedure it calls; it changes nothing.
    //
    // `slug` is the CALLING thread (the worker's MCP server stamps its own, NTWINE_THREAD_SLUG; a model never
    // names it). When that thread works in a checkout of its own — a worktree — the answer says where
    // (`checkout`), so the tool can tell the worker that the file the human has selected is the main
    // checkout's copy and name its own; and a window opened on that checkout counts as this project's even
    // when the checkout sits outside the project folder. An older MCP server sends `{}`, and this answers
    // it as before. Not `.strict()`: an older SERVER must keep answering a newer MCP server's `slug`.
    editorState: mutation({
      input: z.object({ slug: ThreadSlug.optional() }),
      output: EditorStateOutput,
      handler: async ({ input }) => {
        const checkout = input.slug ? editorCheckoutOf(input.slug) : undefined
        const state = ctx.editors?.editorState(workDir, checkout ? [checkout.dir] : []) ?? { windows: [], connected: 0 }
        return checkout ? { ...state, checkout } : state
      },
    }),

    // WHICH GATED TOOLS A WORKER'S MCP SERVER LISTS (cc-worker/bin/ntwine-mcp.mjs): a tool whose capability
    // is absent is left out of `tools/list` rather than paid for on every turn (plans/upstream-superset.md
    // §5). ntwine-mcp asks at its first `tools/list` and then polls, announcing a change with
    // `notifications/tools/list_changed`, so the list follows the human opening and closing their editor.
    // The same predicate gates the contract's sections at a worker's start (dispatch.ts workerCapabilities).
    // `slug` is the calling thread, as for `editorState`: a window on its own checkout counts. A mutation
    // only because the MCP server POSTs every procedure; it changes nothing. A field an older server does
    // not send reads as present on the MCP side, so adding a capability here never hides a tool there.
    workerCapabilities: mutation({
      input: z.object({ slug: ThreadSlug.optional() }),
      output: z.object({ editor: z.boolean() }),
      handler: async ({ input }) => {
        const checkout = input.slug ? editorCheckoutOf(input.slug) : undefined
        return workerCapabilities(ctx.editors, workDir, checkout ? [checkout.dir] : [])
      },
    }),

    // WHAT A BROWSER TAB SHOWS OF THE EDITOR BESIDE IT (shared editor-protocol.ts EditorFront): the file
    // in front of the window this project's agents' `editor` tool would read, and its selection's lines,
    // for the quiet `VS Code: a.ts:12-20` line over the tab's prompt boxes (web EditorLine.tsx). Never the
    // text, until the human clicks the line: `text: true` adds `item`, what an editor's own "Add to ntwine
    // prompt" would send, which the page turns into the same chip. The `editor-front` event says when to
    // ask again. Project-scoped by the URL prefix, like `editorState`, so the window is the one that has
    // THIS project open.
    editorFront: query({
      input: z.object({ text: z.boolean().optional() }).strict(),
      output: z.object({ front: EditorFrontOutput.nullable(), item: EditorComposeInputSchema.optional() }),
      handler: async ({ input }) => {
        const front = ctx.editors?.front(workDir) ?? null
        const item = input.text && front ? ctx.editors?.frontItem(workDir) ?? undefined : undefined
        return { front, ...(item ? { item } : {}) }
      },
    }),

    // A THREAD'S CHANGES AS VS CODE'S MULTI-FILE DIFF (review-target.ts; packages/vscode review.ts).
    //
    // `reviewTarget` is what the editor extension reads when the human asks from the SIDEBAR: the page
    // there names the thread to its host (`ntwine:review`), and the host asks this — so the page never
    // hands the extension a folder. `reviewInEditor` is the ask from a BROWSER TAB: the same target,
    // pushed over the editor bridge to the window that has the thread's checkout (or the project) open,
    // which opens the diff and comes to the front. The page offers it only while a window that can is
    // connected (`editorWindows` … `reviews`); a window that answers it could not (nothing changed, not a
    // repository) is the error the page toasts.
    reviewTarget: query({
      input: z.object({ slug: ThreadSlug, title: z.string().max(500).optional() }).strict(),
      output: EditorReviewTargetSchema,
      handler: async ({ input }) => reviewTarget(input.slug, input.title),
    }),

    reviewInEditor: mutation({
      input: z.object({ slug: ThreadSlug, title: z.string().max(500).optional() }).strict(),
      output: z.object({ ok: z.literal(true) }),
      handler: async ({ input }) => {
        const target = reviewTarget(input.slug, input.title)
        if (target.checkouts.length === 0) throw new Error("This thread hasn't changed any files yet.")
        if (!ctx.editors || !(await ctx.editors.review(target, workDir))) {
          throw new Error("No editor window can show the changes. Open the project in VS Code with the ntwine extension.")
        }
        return { ok: true as const }
      },
    }),

    // TWO COMMITS' CHANGES IN THE HUMAN'S EDITOR, for a worker (`ntwinectl editor-compare`,
    // cc-worker/lib/ntwine-tools.mjs; the frame: editor-protocol.ts `compare`). The worker resolved the
    // PR and fetched both commits into `dir`, its own checkout; the extension shows the diff and can do
    // nothing else with the call — no command, no checkout — so this is safe to hand any worker. A window
    // on the project or the worker's checkout is preferred (editor-bridge.ts `compare`).
    compareInEditor: mutation({
      input: z.object({
        dir: z.string().min(1).max(4096).refine((dir) => isAbsolute(dir), "`dir` must be an absolute path"),
        base: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, "`base` must be a full commit SHA"),
        head: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, "`head` must be a full commit SHA"),
        title: z.string().min(1).max(500),
        view: z.enum(["auto", "gitlens", "diff"]).default("auto"),
      }).strict(),
      output: z.object({ ok: z.literal(true) }),
      handler: async ({ input }) => {
        if (!ctx.editors || !(await ctx.editors.compare(input, workDir))) {
          throw new Error(
            "No editor window can show the diff: none is connected with an up-to-date ntwine extension. " +
            "The user needs VS Code, Cursor or Windsurf open with the ntwine extension (reload the window after an update).",
          )
        }
        return { ok: true as const }
      },
    }),

    // Claim what an editor sent to the prompt box (`compose-pending` announced it on every open
    // project's bus). First caller wins, so of every tab that heard the event, the one the human is in
    // inserts it and the rest get null. No id: the oldest still held.
    composeTake: mutation({
      input: z.object({ id: z.string().min(1).max(200).optional() }).strict(),
      output: z.object({ item: EditorComposeItemOutput.nullable() }),
      handler: async ({ input }) => ({ item: ctx.editors?.takeCompose(input.id) ?? null }),
    }),

    markComplete: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "done"])
        ctx.storage.markRead(input.slug)
        void ctx.board.rebuild().catch(() => {}) // .ntwine changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // Assign ANY status (the "Mark as <status>" split button): the exact ntwine status the human picks.
    // Dismissing also ends the live agent session (same side-effect the Dismiss verb carries).
    setThreadStatus: mutation({
      input: z.object({ slug: ThreadSlug, status: z.enum(["active", "planning", "planned", "needs-human", "blocked", "done", "dismissed"]) }).strict(),
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        if (input.status === "dismissed") {
          const stopped = await stopRuntimeBySlug(ctx.storage, input.slug, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, ctx.acpBridge)
          if (stopped.row && !ctx.storage.setExitedIfCurrent(
            stopped.row.slug,
            stopped.row.session_id,
            stopped.row.runtime_generation ?? 0,
            true,
          )) {
            throw new Error("This thread resumed or was replaced while it was being stopped; the new worker was preserved")
          }
        }
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", input.status])
        if (input.status === "done" || input.status === "dismissed") ctx.storage.markRead(input.slug)
        void ctx.board.rebuild().catch(() => {}) // .ntwine changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // One-click recovery for a malformed thread file: PREPEND minimal frontmatter to a thread .md that
    // has none (see repair.ts for the guards + why it's deliberately conservative), then rebuild the
    // board so the healed thread appears in the queue/status system. Repairs the missing-frontmatter
    // case ONLY — the write hook already blocks compliant workers; this catches the stragglers.
    repairThread: mutation({
      input: z.object({ file: z.string() }),
      output: z.object({ slug: ThreadSlug }),
      handler: async ({ input }) => {
        const candidate = input.file.match(/^([a-z0-9][a-z0-9-]*)\.md$/)?.[1]
        if (candidate) assertLegacyMutationAllowed(candidate)
        const { slug } = repairThreadFile(ntwineDir, input.file)
        void ctx.board.rebuild().catch(() => {}) // .ntwine changed; respond now, fresh snapshot fans out on SSE (watcher also fires)
        return { slug }
      },
    }),

    dismissThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "dismissed"])
        void ctx.board.rebuild().catch(() => {}) // .ntwine changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // Persist a HUMAN display title in ntwine's session registry. This deliberately does not inject a
    // backend slash command: Codex and Claude expose different rename behavior, the process need not
    // be idle/live, and transcript ai-title records must never be allowed to replace explicit intent.
    renameThread: mutation({
      input: RenameThreadInput,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`thread ${input.slug} is not editable`)
        // Names are never duplicated (thread-names.ts), and a human's rename is no exception: the header
        // editor shows this message inline and keeps the draft, so the human picks another.
        // The NAME leads the message: the editor shows it truncated beside the box, and the name is the
        // part that says what to avoid.
        const holder = threadNamer().holder(input.title, input.slug)
        if (holder) throw new Error(`“${holder.name}” is already another open thread's name${holder.project ? ` in ${holder.project}` : ""}`)
        ctx.storage.setTitle(input.slug, input.title)
        ctx.board.refresh() // storage-only overlay; publishes an immediate board delta to every client
      },
    }),

    // The WORKER naming its own thread, from `ntwinectl title`. Same row `renameThread` writes;
    // different caller, and therefore a weaker claim: this name is machine-authored, so it does NOT
    // lock, and a human rename outranks it both before and after. It only NAMES a thread that has no
    // name yet — never renames one, because a name is the `@handle` the board has already shown and a
    // handle never changes once shown (thread-names.ts).
    //
    // Unguarded on session/generation ON PURPOSE, exactly as `setOwnThreadRecurringPrompt` is: the MCP
    // server knows only the slug ntwine stamped into its env, and a model may choose the TEXT but never
    // the thread — there is deliberately no slug parameter it could aim at someone else's row.
    setOwnThreadTitle: mutation({
      input: SetOwnThreadTitleInput,
      output: SetOwnThreadTitleResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        const namer = threadNamer()
        const current = () => namer.threads().find((t) => t.slug === input.slug)?.name || (ctx.storage.getSession(input.slug)?.title?.trim() || input.slug)
        // A human who has renamed the thread owns its name. Report that as a REFUSAL rather than a
        // throw: the worker did nothing wrong, and an error is the one answer it would retry.
        const lockedByHuman = sessionTitleLocked(row)
        if (lockedByHuman) return { accepted: false, title: current(), lockedByHuman }
        // A name is one or two short words that no other open thread carries (thread-names.ts). Each
        // refusal says what to do next; a thread that is already named says "stop".
        const refuse = (refusal: string) => ({ accepted: false, title: current(), lockedByHuman: false, refusal })
        if (rowThreadName(row) !== undefined) {
          return refuse(`this thread is already named "${current()}", and a name never changes once the board has shown it — the user may already be typing it as @${handleOf({ name: current(), slug: row.slug })}. Leave it; do not call this again.`)
        }
        const problem = threadNameProblem(input.title)
        if (problem) {
          return refuse(`"${input.title}" ${problem}. A name is one or two short words naming the subject (e.g. "Shell budgets", typed as @shell-budgets); call again with one.`)
        }
        const holder = namer.holder(input.title, input.slug)
        if (holder) {
          return refuse(`another open thread is already named "${holder.name}" (@${handleOf(holder)}${holder.project ? ` in project ${holder.project}` : ""}). Names are never duplicated; call again with a different one- or two-word subject that sets this thread apart.`)
        }
        const accepted = ctx.storage.setAgentTitle(input.slug, input.title)
        if (accepted) ctx.board.refresh()
        return accepted
          ? { accepted, title: input.title, lockedByHuman: false }
          : { accepted, title: current(), lockedByHuman: sessionTitleLocked(ctx.storage.getSession(input.slug) ?? row) }
      },
    }),

    // ONE THREAD READING ANOTHER BY HANDLE (`ntwinectl read-thread`, thread-mentions.ts): its opening
    // request, its status line and its newest handoff — what "ask @x for context" or "reconcile with @x"
    // needs first, without waking @x at all. Read-only, so it reaches finished threads too.
    readThread: mutation({
      input: ReadThreadInput,
      output: ReadThreadResult,
      handler: async ({ input }) => {
        const threads = threadNamer().threads()
        // `port-the-parser.cache-keys` names a SUB-AGENT of `port-the-parser` (shared thread-handle.ts): the
        // thread resolves first, then the rest of the address down its live children.
        const [threadPart = input.handle, ...childPath] = addressSegments(input.handle)
        const hit = resolveThreadHandle(threadPart, threads)
        const row = hit ? ctx.storage.getSession(hit.slug) : undefined
        // A TERMINAL THREAD (thread-terminals.ts): what it runs and the tail of its screen. An open thread of
        // the same name wins (it was named first; a terminal's handle is minted around the names in use).
        const terminal = childPath.length === 0 && !(hit && row && hit.open) ? terminalByHandle(threadPart) : undefined
        if (terminal) return readTerminal(terminal, input.slug)
        if (!hit || !row) {
          // Another open project's thread is read by that project's own router, and says whose it is.
          const elsewhere = resolveElsewhere(threadPart)
          const other = elsewhere && routersByContext.get(elsewhere.tenant)
          const read = other ? await other.readThread.handler({ input }) : undefined
          if (read?.found) return { ...read, project: elsewhere!.tenant.project.name }
          // Open terminals are handles too: listed after the threads, so a typo of `@pnpm-run-dev` is answered.
          const terminals = (ctx.terminalRunner?.terminals?.() ?? []).filter(({ row }) => row.state === "open" && row.handle && row.slug !== input.slug).map(({ row }) => `@${row.handle} (terminal)`)
          return { found: false, known: [...knownHandles(threads, input.slug), ...terminals.slice(0, 20)] }
        }
        const clip = clipText
        if (childPath.length > 0) return readSubAgent(hit.slug, handleOf(hit), childPath, clip)
        const messages = readThreadTranscript(ctx.project, ctx.storage, hit.slug, ctx.backendFor)
        const said = saidOf
        const opening = openingRequestOf(messages)
        // The newest assistant words: the handoff when it is resting, the latest narration when it is not —
        // and the three before them, which is where the APPROACH lives when the newest is a terse handoff.
        const spoken = messages.filter((m) => m.role === "assistant" && !m.kind && said(m))
        const latest = spoken.at(-1)
        const earlier = spoken.slice(-4, -1).map((m) => clip(said(m), 2_000))
        const archived = row.state === "archived" || row.archived === 1
        const state = archived ? "done" as const : ctx.tailer.get(hit.slug)?.turn === "idle" ? "resting" as const : "running" as const
        const editedFiles = editedFilesOf(messages, workDir).map((f) => f.path).slice(0, 40)
        return {
          found: true,
          handle: handleOf(hit),
          slug: hit.slug,
          state,
          ...(row.status?.trim() ? { status: row.status.trim() } : {}),
          ...(opening ? { request: clip(said(opening), 4_000) } : {}),
          ...(earlier.length ? { earlier } : {}),
          ...(latest ? { latest: clip(said(latest), 8_000), ...(latest.at ? { latestAt: latest.at } : {}) } : {}),
          ...(editedFiles.length ? { editedFiles } : {}),
        }
      },
    }),

    // RESOLVE ANOTHER THREAD BY HANDLE (`ntwinectl --thread @handle`): finds a thread or terminal across
    // this project first, then every other open project, returning its slug and projectId so any per-thread
    // worker command can target it directly.
    resolveThread: mutation({
      input: ResolveThreadInput,
      output: ResolveThreadResult,
      handler: async ({ input }) => {
        const matchTenant = (spec: string) => {
          const want = spec.trim().replace(/^#/, "").toLowerCase()
          const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board, ctx }]
          for (const entry of open) {
            const tenant = entry.ctx ?? (entry.project.id === ctx.project.id ? ctx : undefined)
            if (!tenant) continue
            const slug = listWorkspaces().find((w) => w.id === entry.project.id)?.slug
            if (
              entry.project.id.toLowerCase() === want ||
              entry.project.name.toLowerCase() === want ||
              (slug && slug.toLowerCase() === want)
            ) {
              return tenant
            }
          }
          return undefined
        }
        if (input.project) {
          const specified = matchTenant(input.project)
          if (!specified) {
            return { found: false, known: [] }
          }
          if (specified.project.id !== ctx.project.id) {
            const other = routersByContext.get(specified)
            if (other) return other.resolveThread.handler({ input: { ...input, project: undefined } })
          }
        }
        const threads = threadNamer().threads()
        const [threadPart = input.handle] = addressSegments(input.handle)
        const hit = resolveThreadHandle(threadPart, threads)
        const row = hit ? ctx.storage.getSession(hit.slug) : undefined
        const terminal = !(hit && row && hit.open) ? terminalByHandle(threadPart) : undefined
        const projectSlug = listWorkspaces().find((w) => w.id === ctx.project.id)?.slug ?? ctx.project.name
        if (terminal?.terminal) {
          return {
            found: true,
            slug: terminal.id,
            handle: terminal.terminal.handle ?? terminal.id,
            projectId: ctx.project.id,
            projectName: ctx.project.name,
            projectSlug,
            state: terminal.state === "archived" ? "archived" as const : "open" as const,
            terminal: true,
          }
        }
        if (hit && row) {
          const archived = row.state === "archived" || row.archived === 1
          return {
            found: true,
            slug: hit.slug,
            handle: handleOf(hit),
            projectId: ctx.project.id,
            projectName: ctx.project.name,
            projectSlug,
            sessionId: row.session_id,
            state: archived ? "archived" as const : "open" as const,
            terminal: false,
          }
        }
        if (!input.project) {
          const elsewhere = resolveElsewhere(threadPart)
          const other = elsewhere && routersByContext.get(elsewhere.tenant)
          if (other) {
            const found = await other.resolveThread.handler({ input: { ...input, project: undefined } })
            if (found.found) return found
          }
        }
        const terminals = (ctx.terminalRunner?.terminals?.() ?? [])
          .filter(({ row: r }) => r.state === "open" && r.handle && r.slug !== input.slug)
          .map(({ row: r }) => `@${r.handle} (terminal)`)
        return { found: false, known: [...knownHandles(threads, input.slug), ...terminals.slice(0, 20)] }
      },
    }),

    // FULL CONTROL OF ANY THREAD (`ntwinectl thread ...`): list, inspect, mark as done (archive + stop
    // runtime), reopen, stop, delete, pin/unpin, snooze/unsnooze, rename, compact, change model/permission,
    // spinoff, create/start to-dos, answer/dismiss questions, deliver queued messages, check-in, deadline.
    // Works across all open projects by forwarding to the owning project's router.
    controlThread: mutation({
      input: ControlThreadInput,
      output: ControlThreadResult,
      handler: ({ input }) => audit(
        "controlThread",
        {
          project: thisProject,
          thread: input.slug,
          detail: {
            action: input.action,
            ...(input.handle ? { target: input.handle } : {}),
            ...(input.project ? { project: input.project } : {}),
            ...(input.force ? { force: true } : {}),
          },
        },
        async (): Promise<ControlThreadResult> => {
          const matchTenant = (spec: string) => {
            const want = spec.trim().replace(/^#/, "").toLowerCase()
            const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board, ctx }]
            for (const entry of open) {
              const tenant = entry.ctx ?? (entry.project.id === ctx.project.id ? ctx : undefined)
              if (!tenant) continue
              const wsSlug = listWorkspaces().find((w) => w.id === entry.project.id)?.slug
              if (
                entry.project.id.toLowerCase() === want ||
                entry.project.name.toLowerCase() === want ||
                (wsSlug && wsSlug.toLowerCase() === want)
              ) {
                return entry
              }
            }
            return undefined
          }

          // LIST — across this project, one named project, or every open project.
          if (input.action === "list") {
            const allOpen = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board, ctx }]
            let targets = allOpen
            if (input.project) {
              const found = matchTenant(input.project)
              if (!found) {
                const names = allOpen.map((t) => `#${listWorkspaces().find((w) => w.id === t.project.id)?.slug ?? t.project.name}`).join(", ")
                return { ok: false, refused: true, text: `No open project matches "${input.project}". Open projects: ${names || "(none)"}.` }
              }
              targets = [found]
            } else if (!input.allProjects) {
              targets = allOpen.filter((t) => t.project.id === ctx.project.id)
              if (targets.length === 0) targets = [{ project: ctx.project, board: ctx.board, ctx }]
            }
            const includeDone = input.includeDone === true
            const needle = input.query?.trim().toLowerCase()
            const nowMs = Date.now()
            const entries: ThreadListEntry[] = []
            for (const { project, board, ctx: tenant } of targets) {
              const ownCtx = tenant ?? (project.id === ctx.project.id ? ctx : undefined)
              let snapshot: BoardSnapshot
              try {
                snapshot = await board.snapshot()
              } catch {
                continue
              }
              const projectSlug = snapshot.projectSlug ?? listWorkspaces().find((w) => w.id === project.id)?.slug ?? project.name
              const projectName = snapshot.projectName || project.name
              const namer = ownCtx ? (ownCtx.threadNamer ?? createThreadNamer({ storage: ownCtx.storage })) : undefined
              const namedBySlug = new Map((namer?.threads() ?? []).map((t) => [t.slug, handleOf(t)]))
              for (const t of snapshot.threads) {
                if ((t.kind !== "session" && t.kind !== "terminal") || t.foreign) continue
                const band = threadBandOf(t, nowMs)
                if (band === "done" && !includeDone) continue
                const handle = t.kind === "terminal"
                  ? (t.terminal?.handle ?? t.id)
                  : (namedBySlug.get(t.id) ?? threadHandle(t.title) ?? t.id)
                if (needle) {
                  const hay = `${handle} ${t.id} ${t.title ?? ""} ${t.status ?? ""} ${projectSlug} ${projectName}`.toLowerCase()
                  if (!hay.includes(needle)) continue
                }
                const liveSubAgents = (t.subAgents ?? []).filter((a) => a.state === "running").length
                const liveBgShells = (t.bgShells ?? []).filter((s) => s.state === "running").length
                const openQuestions = (t.questions ?? []).filter((q) => !q.passedOver).length
                entries.push({
                  handle,
                  slug: t.id,
                  title: t.title,
                  projectSlug,
                  projectName,
                  band,
                  kind: t.kind === "terminal" ? "terminal" : "session",
                  ...(t.held ? { held: true } : {}),
                  ...(t.status?.trim() ? { status: t.status.trim() } : {}),
                  ...(t.model ? { model: t.model } : {}),
                  ...(t.effort ? { effort: t.effort } : {}),
                  ...(t.lastFence?.kind === "done" ? { doneCard: true } : {}),
                  openQuestions,
                  liveSubAgents,
                  liveBgShells,
                  ...(t.snoozedUntil ? { snoozedUntil: t.snoozedUntil } : {}),
                })
              }
            }
            return {
              ok: true,
              text: formatThreadList({ entries, multiProject: targets.length > 1, includeDone, query: input.query }),
            }
          }

          // TODO — create a new held to-do thread in this project or another.
          if (input.action === "todo") {
            const prompt = input.prompt?.trim()
            if (!prompt) return { ok: false, refused: true, text: "`--prompt` is required to create a to-do thread." }
            const target = input.project ? await spawnTarget(input.project, undefined) : undefined
            const on = target?.ctx ?? ctx
            const made = on.dispatcher.createHeldThread({
              prompt,
              ...(input.title ? { title: input.title } : {}),
              ...(input.model ? { model: input.model } : {}),
              ...(input.effort ? { effort: input.effort } : {}),
              ...(input.backend ? { backend: input.backend } : {}),
            }, { holder: TODO_HOLDER })
            void on.todoSteps?.write({ slug: made.slug, sessionId: made.sessionId, task: prompt })
            on.board.refresh()
            const handle = await spawnedHandle(made.slug, on)
            const label = handle ? `@${handle}` : made.slug
            const where = target ? ` in #${target.slug}` : ""
            return {
              ok: true,
              handle: handle ?? made.slug,
              slug: made.slug,
              ...(target ? { project: on.project.name } : {}),
              text: `Created to-do ${label}${where} (held in Ready). Start it with \`ntwinectl thread start ${label}\`.`,
            }
          }

          // Every remaining action targets a specific thread by handle.
          if (!input.handle) {
            return { ok: false, refused: true, text: `\`handle\` is required for \`ntwinectl thread ${input.action}\`.` }
          }
          if (input.project) {
            const specified = matchTenant(input.project)
            if (!specified) {
              return { ok: false, refused: true, text: `No open project matches "${input.project}".` }
            }
            const targetCtx = specified.ctx ?? (specified.project.id === ctx.project.id ? ctx : undefined)
            if (targetCtx && targetCtx.project.id !== ctx.project.id) {
              const other = routersByContext.get(targetCtx)
              if (other) {
                const res = await other.controlThread.handler({ input: { ...input, project: undefined } })
                return { ...res, project: targetCtx.project.name }
              }
            }
          }

          const threads = threadNamer().threads()
          const [threadPart = input.handle] = addressSegments(input.handle)
          const hit = resolveThreadHandle(threadPart, threads)
          const row = hit ? ctx.storage.getSession(hit.slug) : undefined
          const terminal = !(hit && row && hit.open) ? terminalByHandle(threadPart) : undefined

          if (!terminal && (!hit || !row)) {
            if (!input.project) {
              const elsewhere = resolveElsewhere(threadPart)
              const other = elsewhere && routersByContext.get(elsewhere.tenant)
              if (other) {
                const res = await other.controlThread.handler({ input: { ...input, project: undefined } })
                return { ...res, project: elsewhere.tenant.project.name }
              }
            }
            const terminals = (ctx.terminalRunner?.terminals?.() ?? [])
              .filter(({ row: r }) => r.state === "open" && r.handle && r.slug !== input.slug)
              .map(({ row: r }) => `@${r.handle} (terminal)`)
            const known = [...knownHandles(threads, input.slug), ...terminals.slice(0, 20)]
            return {
              ok: false,
              refused: true,
              known,
              text: `No thread is called ${input.handle}.${known.length ? `\n\nKnown threads: ${known.join(", ")}` : ""}`,
            }
          }

          const isTerminal = Boolean(terminal?.terminal)
          const slug = isTerminal ? terminal!.id : hit!.slug
          const handle = isTerminal ? (terminal!.terminal!.handle ?? terminal!.id) : handleOf(hit!)
          const sessionId = row?.session_id ?? ""
          const projectSlug = listWorkspaces().find((w) => w.id === ctx.project.id)?.slug ?? ctx.project.name
          const refuse = (text: string): ControlThreadResult => ({ ok: false, refused: true, handle, slug, text })
          const succeed = (text: string): ControlThreadResult => ({ ok: true, handle, slug, text })

          try {
            switch (input.action) {
              case "info": {
                const snapshot = await ctx.board.snapshot()
                const threadView = snapshot.threads.find((t) => t.id === slug) ?? terminal
                if (!threadView) return refuse(`@${handle} could not be read from the board.`)
                const band = threadBandOf(threadView)
                const rp = !isTerminal && row ? resolveRecurringPrompt(row) : null
                let stats: ThreadStats | undefined
                if (!isTerminal && row) {
                  try { stats = await router.threadStats.handler({ input: { slug } }) } catch {}
                }
                let workingDir: ThreadWorkingDir | undefined
                if (!isTerminal) {
                  try { workingDir = threadWorkingDir(slug) } catch {}
                }
                const liveTerminals = (ctx.terminalRunner?.live?.(slug) ?? []).map((t) => ({
                  id: t.id,
                  handle: terminalByHandle(t.id)?.terminal?.handle,
                  command: t.command,
                }))
                const timers = isTerminal ? [] : ctx.storage.listThreadTimers(slug, { armedOnly: true }).map((t) => ({
                  id: t.id,
                  fireAt: new Date(t.fire_at).toISOString(),
                  prompt: t.prompt,
                }))
                const commandWatches = isTerminal ? [] : ctx.storage.listCommandWatches(slug, { armedOnly: true }).map((w) => ({
                  id: w.id,
                  command: w.command,
                  every: formatCommandWatchDuration(w.every_ms),
                  expiresAt: new Date(w.expires_at).toISOString(),
                }))
                return succeed(formatThreadInfo({
                  handle,
                  slug,
                  projectName: ctx.project.name,
                  projectSlug,
                  thread: threadView,
                  band,
                  backend: row?.backend ?? undefined,
                  model: row?.model ?? threadView.model,
                  effort: row?.effort ?? threadView.effort,
                  permissionMode: row?.permission_mode ?? undefined,
                  snoozedUntil: row?.snoozed_until ?? threadView.snoozedUntil ?? null,
                  snoozePrompt: row?.snooze_prompt ?? null,
                  deadline: isTerminal ? null : deadlineView(slug),
                  goal: rp ? {
                    prompt: rp.prompt,
                    stopHook: rp.stopHook,
                    heartbeat: rp.heartbeat,
                    postCompaction: rp.postCompaction,
                    intervalSeconds: rp.intervalSeconds,
                  } : null,
                  openQuestions: isTerminal ? [] : openQuestionViews(slug),
                  watches: isTerminal ? [] : armedOwnWatchViews(slug),
                  prWatches: isTerminal ? [] : armedPrWatchViews(slug),
                  timers,
                  commandWatches,
                  liveTerminals,
                  workingDir,
                  stats,
                }))
              }

              case "done": {
                if (isTerminal) {
                  if (terminal!.state === "archived") return succeed(`Terminal @${handle} is already done.`)
                  await humanFiles(slug, "archived")
                  return succeed(`Marked terminal @${handle} done (stopped and archived).`)
                }
                const alreadyArchived = row!.state === "archived" || row!.archived === 1
                if (alreadyArchived) {
                  if (input.body) {
                    ctx.storage.markThreadDone(slug, input.body, Date.now())
                    ctx.board.refresh()
                    return succeed(`@${handle} was already done; updated its done summary.`)
                  }
                  return succeed(`@${handle} is already done.`)
                }
                const liveTerms = ctx.terminalRunner?.live?.(slug) ?? []
                const stopTerminals = input.stopTerminals ? liveTerms.map((t) => t.id) : undefined
                const result = await router.completeThread.handler({
                  input: {
                    slug,
                    sessionId,
                    terminateLive: input.force === true,
                    ...(stopTerminals?.length ? { stopTerminals } : {}),
                  },
                })
                if (result.needsConfirmation && result.hold) {
                  return {
                    ok: false,
                    refused: true,
                    handle,
                    slug,
                    hold: result.hold,
                    text: formatCompletionHold(handle, result.hold),
                  }
                }
                if (input.body) {
                  ctx.storage.markThreadDone(slug, input.body, Date.now())
                  ctx.board.refresh()
                }
                const extras: string[] = []
                if (input.force) extras.push("stopped live work")
                if (stopTerminals?.length) extras.push(`stopped ${stopTerminals.length} terminal${stopTerminals.length === 1 ? "" : "s"}`)
                return succeed(`Marked @${handle} done (moved to Done${extras.length ? `; ${extras.join(", ")}` : ""}).`)
              }

              case "reopen": {
                await router.setThreadState.handler({ input: { slug, state: "open" } })
                return succeed(`Reopened @${handle}.`)
              }

              case "stop": {
                if (input.op) {
                  if (isTerminal) return refuse(`@${handle} is a terminal, not a session thread with sub-agents or background shells.`)
                  const stopped = await router.stopBackgroundOp.handler({ input: { slug, id: input.op } })
                  const desc = stopped.descendantsStopped > 0 ? ` (plus ${stopped.descendantsStopped} descendant${stopped.descendantsStopped === 1 ? "" : "s"})` : ""
                  if (!stopped.stopped && !stopped.dismissed) {
                    return refuse(stopped.note ?? `No live sub-agent or background shell \`${input.op}\` on @${handle}.`)
                  }
                  return succeed(
                    `Stopped ${input.op} on @${handle}${desc}.${stopped.note ? ` ${stopped.note}` : ""}`,
                  )
                }
                if (isTerminal) {
                  await ctx.terminalRunner.stop(slug)
                  return succeed(`Stopped terminal @${handle}.`)
                }
                await router.killAgent.handler({ input: { slug } })
                return succeed(`Stopped @${handle}'s running worker.`)
              }

              case "delete": {
                if (isTerminal) {
                  await ctx.terminalRunner.remove(slug)
                  return succeed(`Deleted terminal @${handle}.`)
                }
                await router.deleteThread.handler({ input: { slug } })
                return succeed(`Deleted @${handle} (rows and scratchpad removed; handle freed).`)
              }

              case "pin":
              case "unpin": {
                const pinned = input.action === "pin"
                await router.setThreadPinned.handler({ input: { slug, sessionId, pinned } })
                return succeed(`${pinned ? "Pinned" : "Unpinned"} @${handle}.`)
              }

              case "snooze": {
                const nowMs = Date.now()
                let until: string | undefined
                if (input.indefinite || input.for?.trim().toLowerCase() === "indefinite") {
                  until = SNOOZE_INDEFINITE
                } else if (input.until) {
                  const parsed = Date.parse(input.until)
                  if (!Number.isFinite(parsed)) return refuse(`\`--until ${input.until}\` is not a valid ISO-8601 timestamp.`)
                  until = new Date(parsed).toISOString()
                } else if (input.for) {
                  const durMs = parseControlDurationMs(input.for, nowMs)
                  if (durMs === undefined || durMs <= 0) return refuse(`\`--for ${input.for}\` is not a valid duration (e.g. \`30m\`, \`2h\`, \`1d\`, \`indefinite\`).`)
                  until = new Date(nowMs + durMs).toISOString()
                } else {
                  return refuse("`snooze` requires `--for <duration>` (e.g. `2h`, `1d`), `--until <ISO timestamp>`, or `--indefinite`.")
                }
                await router.setThreadSnooze.handler({
                  input: { slug, sessionId, until, prompt: input.prompt?.trim() || null },
                })
                return succeed(
                  isIndefiniteSnooze(until)
                    ? `Snoozed @${handle} indefinitely.`
                    : `Snoozed @${handle} until ${until}${input.prompt?.trim() ? " (with scheduled follow-up prompt)" : ""}.`,
                )
              }

              case "unsnooze": {
                await router.setThreadSnooze.handler({ input: { slug, sessionId, until: null, prompt: null } })
                return succeed(`Cleared snooze on @${handle}.`)
              }

              case "rename": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and cannot be renamed.`)
                if (!input.title?.trim()) return refuse("`--title` is required to rename a thread.")
                await router.renameThread.handler({ input: { slug, title: input.title.trim() } })
                const nextHandle = threadHandle(input.title.trim()) ?? slug
                return succeed(`Renamed @${handle} to "${input.title.trim()}" (@${nextHandle}).`)
              }

              case "compact": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and cannot be compacted.`)
                await router.compactThread.handler({ input: { slug, sessionId } })
                return succeed(`Compaction started on @${handle}.`)
              }

              case "model": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no model.`)
                if (input.upgrade) {
                  const upgraded = await router.upgradeThreadModel.handler({ input: { slug, sessionId } })
                  return succeed(`Scheduled model upgrade on @${handle} to ${upgraded.label} (${upgraded.effect}).`)
                }
                const model = input.model?.trim() || row!.model?.trim()
                if (!model) return refuse("`--model` is required (this thread has no stored model to preserve).")
                const effort = input.effort?.trim() || row!.effort?.trim() || undefined
                const res = await router.setThreadProfile.handler({ input: { slug, model, ...(effort ? { effort } : {}) } })
                return succeed(`Set @${handle} profile to ${model}${effort ? ` (${effort})` : ""} (${res.effect}).`)
              }

              case "permission": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no permission mode.`)
                if (!input.permissionMode) return refuse("`--mode` is required (e.g. `default`, `acceptEdits`, `plan`, `bypassPermissions`, `read-only`, `workspace-write`, `danger-full-access`).")
                const res = await router.setThreadPermission.handler({ input: { slug, permissionMode: input.permissionMode } })
                return succeed(`Set @${handle} permission mode to ${input.permissionMode} (${res.effect}).`)
              }

              case "spinoff": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and cannot be spun off.`)
                const targetProject = input.project ? matchTenant(input.project)?.project.id : undefined
                if (input.project && !targetProject) return refuse(`No open project matches "${input.project}".`)
                const spun = await router.spinoff.handler({
                  input: {
                    slug,
                    sessionId,
                    instructions: input.instructions?.trim() ?? "",
                    ...(targetProject ? { project: targetProject } : {}),
                  },
                })
                const targetCtx = targetProject
                  ? (ctx.activeTenants?.() ?? []).find((t) => t.project.id === targetProject)?.ctx ?? ctx
                  : ctx
                const newHandle = await spawnedHandle(spun.id, targetCtx)
                const label = newHandle ? `@${newHandle}` : spun.id
                return succeed(`Spun off ${label} (${spun.id}) from @${handle}.`)
              }

              case "start": {
                if (isTerminal) {
                  await ctx.terminalRunner.restart(slug)
                  return succeed(`Started terminal @${handle}.`)
                }
                const prompt = input.prompt?.trim() ?? row!.lazy_prompt ?? ""
                if (!prompt.trim()) return refuse(`@${handle} has no held prompt; pass \`--prompt\` to start it.`)
                await router.startHeldThread.handler({
                  input: {
                    slug,
                    sessionId,
                    prompt,
                    ...(input.model ? { model: input.model } : {}),
                    ...(input.effort ? { effort: input.effort } : {}),
                    ...(input.backend ? { backend: input.backend } : {}),
                  },
                })
                return succeed(`Started held thread @${handle}.`)
              }

              case "answer": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no questions.`)
                let answers = input.answers
                if (!answers?.length) {
                  if (!input.questionId || input.answer === undefined) {
                    return refuse("`--answers` (or `--id <qst_id> --answer <text>`) is required.")
                  }
                  const stored = ctx.storage.getThreadQuestion(input.questionId)
                  if (!stored || stored.thread_slug !== slug) {
                    return refuse(`No question \`${input.questionId}\` found on @${handle}.`)
                  }
                  const spec = parseQuestionSpec(stored.spec)
                  const qText = spec?.question ?? input.questionId
                  let parsedArr: unknown
                  if (/^\s*\[/.test(input.answer)) {
                    try { parsedArr = JSON.parse(input.answer) } catch {}
                  }
                  const optionLabels = (spec?.options ?? []).map((o) => o.label)
                  let chosen: string[] = []
                  let text: string | undefined
                  if (Array.isArray(parsedArr) && parsedArr.every((x) => typeof x === "string")) {
                    chosen = parsedArr
                  } else if (optionLabels.length > 0) {
                    const matched = optionLabels.find((l) => l.toLowerCase() === input.answer!.trim().toLowerCase())
                    if (matched) chosen = [matched]
                    else text = input.answer
                  } else {
                    text = input.answer
                  }
                  answers = [{ questionId: input.questionId, question: qText, chosen, ...(text !== undefined ? { text } : {}) }]
                }
                const res = await router.answerQuestions.handler({ input: { slug, answers } })
                if (res.answered.length === 0) {
                  return refuse(`No matching open question on @${handle} was answered. Open: ${res.open.map((q) => q.id).join(", ") || "none"}.`)
                }
                return succeed(`Answered ${res.answered.length} question${res.answered.length === 1 ? "" : "s"} on @${handle} (${res.answered.join(", ")}). ${res.open.length} still open.`)
              }

              case "dismiss_questions": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no questions.`)
                const ids = input.ids ?? openQuestionViews(slug).filter((q) => !q.spec.danger).map((q) => q.id)
                if (ids.length === 0) return succeed(`No dismissible open questions on @${handle}.`)
                const res = await router.dismissQuestions.handler({ input: { slug, ids } })
                return succeed(`Dismissed ${res.dismissed.length} question${res.dismissed.length === 1 ? "" : "s"} on @${handle}${res.dismissed.length ? ` (${res.dismissed.join(", ")})` : ""}. ${res.open.length} still open.`)
              }

              case "deliver": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no queued messages.`)
                const res = await router.deliverQueuedNow.handler({
                  input: { slug, sessionId, ...(input.releaseOnly ? { releaseOnly: true } : {}) },
                })
                if (!res.interrupted && !res.released) return refuse(res.reason ?? `Nothing queued to deliver on @${handle}.`)
                const parts = [
                  res.released ? `released ${res.released} held message${res.released === 1 ? "" : "s"}` : null,
                  res.interrupted ? "interrupted current turn so queued input runs now" : null,
                ].filter(Boolean)
                return succeed(`Delivered on @${handle}: ${parts.join("; ")}.`)
              }

              case "check_in": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and cannot check in.`)
                await router.requestParkCheckIn.handler({ input: { slug, sessionId } })
                return succeed(`Requested immediate check-in from @${handle}.`)
              }

              case "deadline": {
                if (isTerminal) return refuse(`@${handle} is a terminal thread and has no deadline.`)
                if (input.clear) {
                  await router.setThreadDeadline.handler({ input: { slug, deadline: null } })
                  return succeed(`Cleared deadline on @${handle}.`)
                }
                const nowMs = Date.now()
                let deadlineIso: string | undefined
                if (input.at) {
                  const parsed = Date.parse(input.at)
                  if (!Number.isFinite(parsed)) return refuse(`\`--at ${input.at}\` is not a valid ISO-8601 timestamp.`)
                  deadlineIso = new Date(parsed).toISOString()
                } else if (input.for) {
                  const durMs = parseControlDurationMs(input.for, nowMs)
                  if (durMs === undefined || durMs <= 0) return refuse(`\`--for ${input.for}\` is not a valid duration (e.g. \`30m\`, \`2h\`, \`1d\`).`)
                  deadlineIso = new Date(nowMs + durMs).toISOString()
                } else {
                  const current = deadlineView(slug)
                  return succeed(current ? `@${handle} deadline: ${current.at} (set by ${current.setBy}).` : `@${handle} has no deadline.`)
                }
                const res = await router.setThreadDeadline.handler({ input: { slug, deadline: deadlineIso } })
                return succeed(`Set deadline on @${handle} to ${res.deadline?.at ?? deadlineIso}.`)
              }
            }
          } catch (err) {
            return refuse(err instanceof Error ? err.message : String(err))
          }
        },
        (result) => ({ detail: { ok: result.ok, ...(result.handle ? { handle: result.handle } : {}), ...(result.refused ? { refused: true } : {}) } }),
      ),
    }),

    // ONE THREAD MESSAGING ANOTHER (`ntwinectl message-thread`). Delivered through the wake outbox, so
    // it survives a restart and a busy recipient exactly as a timer does, and joins a running turn the
    // way a typed steer does (scheduler THREAD_MESSAGE_FENCE_PREFIX). Refusals are answers, not throws:
    // a worker told "error" retries, and every refusal here says what to do instead.
    messageThread: mutation({
      input: MessageThreadInput,
      output: MessageThreadResult,
      // Audited like every other way words reach a worker (audit.ts). A refusal is an answer here, not a
      // throw, so the record carries whether it went.
      handler: ({ input }) => audit(
        "messageThread",
        { project: thisProject, thread: input.slug, detail: { to: input.handle, message: textDigest(input.message), ...(input.awaitReply ? { awaitReply: true } : {}) } },
        async () => {
          const threads = threadNamer().threads()
          const [threadPart = input.handle, ...childPath] = addressSegments(input.handle)
          const local = resolveThreadHandle(threadPart, threads)
          // A TERMINAL THREAD takes the message as a typed line plus Enter, from the thread that DRIVES it only
          // (plans/terminal-threads.md § Control) — the user included, so its pane is read-only while a thread
          // drives. An open thread of the same name wins, as in readThread.
          const typedInto = childPath.length === 0 && !(local && ctx.storage.getSession(local.slug) && local.open) ? terminalByHandle(threadPart) : undefined
          if (typedInto?.terminal) {
            const terminal = typedInto.terminal
            const handle = terminal.handle ?? typedInto.id
            const controller = terminal.controller ?? "human"
            if (controller !== input.slug) return { sent: false, handle, refusal: notDrivingRefusal(handle, controller, "type into") }
            if (terminal.state !== "running" || !ctx.terminalRunner.write(typedInto.id, `${input.message}\r`)) {
              return { sent: false, handle, refusal: `@${handle} is not running, so there is nothing to type into. \`ntwinectl terminal restart @${handle}\` runs it again.` }
            }
            const self = threads.find((t) => t.slug === input.slug)
            const from = self ? handleOf(self) : input.slug
            const wait = input.awaitReply ? armTerminalWatch(input.slug, handle, `${AWAITING_FOR_MAX_MS / 3_600_000}h`, { atPrompt: true }) : undefined
            return {
              sent: true, handle, from, delivery: "terminal" as const,
              ...(wait?.id && wait.expiresAt ? { timerId: wait.id, waitUntil: wait.expiresAt } : {}),
              ...(wait?.refused ? { refusal: wait.refused } : {}),
            }
          }
          // A handle no thread here carries may name one in another open project; `home` is the
          // RECIPIENT's project from here on, and `ctx` stays the sender's.
          const elsewhere = local && ctx.storage.getSession(local.slug) ? undefined : resolveElsewhere(threadPart)
          // Another project's TERMINAL: only the thread that drives it types into it, and that is one of its own
          // project's threads (a controller is a slug there).
          if (elsewhere?.hit.terminal) {
            const handle = handleOf(elsewhere.hit)
            return { sent: false, handle, project: elsewhere.tenant.project.name, refusal: `@${handle} is a terminal in ${elsewhere.tenant.project.name}, and only the thread there that drives it can type into it. \`ntwinectl read-thread @${handle}\` still reads it.` }
          }
          const hit = elsewhere?.hit ?? local
          const home = elsewhere?.tenant ?? ctx
          const project = elsewhere ? home.project.name : undefined
          const target = hit ? home.storage.getSession(hit.slug) : undefined
          // A SUB-AGENT, `@thread.child`: delivered into the child's MAILBOX (agent-inbox.ts), which its own hook
          // hands it after its next tool call or as it tries to finish — never through the thread's session,
          // where a message from outside would land on the thread's main turn instead (subAgentSteer). Its own
          // parent may use this too. Journalled into the child's drawer like a steer, which is its record.
          if (hit && target && childPath.length > 0) {
            const threadHandle = handleOf(hit)
            const address = `${threadHandle}.${childPath.join(".")}`
            if (elsewhere) return { sent: false, handle: address, refusal: `that is a sub-agent of a thread in ${home.project.name}; a sub-agent can be messaged only from its own project. Message @${threadHandle} instead.` }
            const { agents } = subAgentDirectoryOf(hit.slug)
            const child = resolveSubAgent(childPath, agents)
            if (!child) return { sent: false, handle: address, refusal: `@${threadHandle} has no sub-agent called ${childPath.join(".")}.`, known: subAgentAddresses(threadHandle, agents) }
            const named = agents.find((a) => a.id === child.id)?.address ?? address
            if (input.awaitReply) return { sent: false, handle: named, refusal: "a sub-agent answers in its report to its own thread, not to you, so there is no reply to wait for. Send without --await-reply, and read its report later with `ntwinectl read-thread`." }
            if (ctx.tailer.subAgent(hit.slug, child.id)?.workflow) {
              const inRun = agents.filter((a) => a.parentId === child.id && a.state === "running" && a.address).map((a) => `@${a.address}`)
              return { sent: false, handle: named, refusal: `@${named} is a Workflow run, not an agent; message one of its agents instead${inRun.length ? `: ${inRun.join(", ")}` : ", but none is running now"}.` }
            }
            const box = childMailbox(hit.slug, child.id)
            if (!box) return { sent: false, handle: named, refusal: `@${named} is not running, so there is nobody to deliver to. Read its report with \`ntwinectl read-thread\`.` }
            const nowMs = Date.now()
            const pair = `${input.slug}\u0000${ctx.project.id}\u0000${hit.slug}\u0000${child.id}`
            const recent = (threadMessageLog.get(pair) ?? []).filter((at) => nowMs - at < 3_600_000)
            if (recent.length >= THREAD_MESSAGE_HOURLY_CAP) {
              return { sent: false, handle: named, refusal: `this thread has sent @${named} ${recent.length} messages in the last hour, which is the cap. Stop the exchange here, or ask the user.` }
            }
            const self = threads.find((t) => t.slug === input.slug)
            const from = self ? handleOf(self) : input.slug
            postToAgentInbox(box.sessionDir, box.agentId, { from: hit.slug === input.slug ? "parent" : `@${from}`, text: input.message })
            ctx.storage.recordSubAgentSteer({ slug: hit.slug, subAgentId: child.id, deliveryId: randomUUID(), message: hit.slug === input.slug ? input.message : `From @${from}: ${input.message}`, sentAtMs: nowMs })
            threadMessageLog.set(pair, [...recent, nowMs])
            ctx.board.refresh()
            return { sent: true, handle: named, from, delivery: "mailbox" as const }
          }
          if (!hit || !target) {
            return { sent: false, refusal: `no thread is called ${input.handle}.`, known: knownHandles(threads, input.slug) }
          }
          const handle = handleOf(hit)
          if (!elsewhere && hit.slug === input.slug) return { sent: false, handle, refusal: "that is this thread." }
          if (target.state === "archived" || target.archived === 1) {
            if (!input.reopen) {
              return { sent: false, handle, refusal: `@${handle} is done, and a message would reopen it. Pass \`--reopen\` (or run \`ntwinectl thread reopen @${handle}\` first) to reopen and message it, or read it with \`ntwinectl read-thread\`.` }
            }
            reopenArchivedThreadForFollowUp(home, target)
          }
          const nowMs = Date.now()
          const pair = `${input.slug}\u0000${home.project.id}\u0000${hit.slug}`
          const recent = (threadMessageLog.get(pair) ?? []).filter((at) => nowMs - at < 3_600_000)
          if (recent.length >= THREAD_MESSAGE_HOURLY_CAP) {
            return { sent: false, handle, refusal: `this thread has sent @${handle} ${recent.length} messages in the last hour, which is the cap. Stop the exchange here, or ask the user.` }
          }
          const self = threads.find((t) => t.slug === input.slug)
          const from = self ? handleOf(self) : input.slug
          // THE WAIT FOR THE ANSWER is REGISTERED as a one-off TIMER on the sender: an armed timer already
          // blocks `done`, shows on its card and in `activity`, and is what the sender's ```awaiting fence
          // names under `threads:` (awaiting.ts, thread-mentions.armedTimerKeys). Registering is not parking:
          // the sender's rest still ends with that fence, and its `for:` is the timeout. The answer CANCELS the
          // timer (below, on the other side of the same exchange), so the only wake the sender gets is the
          // answer itself, or the fence's own expiry. The timer lives as long as the longest park on it can
          // stand (AWAITING_FOR_MAX_MS), so it lapses on its own if nothing ever answers. A `for` from an
          // older worker's MCP server is ignored: it only duplicated the fence's. Checked before anything is
          // sent, so a refusal never leaves a message out that nothing is waiting for.
          let wait: { id: string; fireAtMs: number } | undefined
          if (input.awaitReply) {
            if (ctx.storage.listThreadTimers(input.slug, { armedOnly: true }).length >= TIMER_MAX_ARMED) {
              return { sent: false, handle, refusal: `this thread already has ${TIMER_MAX_ARMED} armed timers, and a reply wait is one — cancel one first.` }
            }
            wait = { id: `tmr_${randomUUID().replace(/-/g, "").slice(0, 12)}`, fireAtMs: nowMs + AWAITING_FOR_MAX_MS }
          }
          // …AND THIS MESSAGE MAY BE THE ANSWER to a wait on the recipient's side: every reply wait it holds
          // on THIS thread is settled by it, whatever the message says — the recipient reads it and decides.
          const answered = home.storage.listThreadTimers(hit.slug, { armedOnly: true })
            .filter((t) => isReplyWaitFor(t.prompt, input.slug, elsewhere ? ctx.project.name : undefined))
            .map((t) => home.storage.cancelThreadTimer(hit.slug, t.id, nowMs))
            .some(Boolean)
          enqueueThreadMessageWake(home.storage, {
            slug: hit.slug,
            sessionId: target.session_id,
            fromSlug: input.slug,
            message: threadMessageBody({ fromHandle: from, message: input.message, awaitsReply: Boolean(wait), answersWait: answered, ...(elsewhere ? { fromProject: ctx.project.name } : {}) }),
            nowMs,
          })
          threadMessageLog.set(pair, [...recent, nowMs])
          if (wait) {
            ctx.storage.clearThreadDone(input.slug)
            ctx.storage.armThreadTimer({ id: wait.id, slug: input.slug, prompt: replyWaitPrompt(handle, hit.slug, project), fireAtMs: wait.fireAtMs, createdAtMs: nowMs })
          }
          ctx.board.refresh()
          ctx.scheduler?.kick?.()
          if (elsewhere) {
            home.board.refresh()
            home.scheduler?.kick?.()
          }
          return {
            sent: true, handle, from, ...(project ? { project } : {}),
            ...(wait ? { timerId: wait.id, waitUntil: new Date(wait.fireAtMs).toISOString() } : {}),
            ...(answered ? { answered } : {}),
          }
        },
        (result) => ({ detail: { sent: result.sent, ...(result.handle ? { handle: result.handle } : {}), ...(result.refusal ? { refused: true } : {}) } }),
      ),
    }),

    killAgent: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        // Termination goes through stopRuntimeBySlug's seam, so an app-server Codex thread is stopped
        // with turn/interrupt rather than a kill aimed at a registered runtime it never had. A stop that
        // could not be delivered throws out of here BEFORE setExitedIfCurrent, so the row is never
        // marked exited on the strength of a termination that did not happen.
        const stopped = await stopRuntimeBySlug(ctx.storage, input.slug, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, ctx.acpBridge)
        if (stopped.row && !ctx.storage.setExitedIfCurrent(
          stopped.row.slug,
          stopped.row.session_id,
          stopped.row.runtime_generation ?? 0,
          true,
        )) {
          throw new Error("This thread resumed or was replaced while it was being stopped; the new worker was preserved")
        }
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // The selectable Codex models + PER-MODEL effort options, read fresh (short TTL) from the
    // authoritative ~/.codex/models_cache.json so the picker tracks codex's own catalogue instead of a
    // hand-maintained list. Degrades to a minimal fallback (never throws) when the cache is absent.
    codexModels: query({
      output: z.array(CodexModel),
      handler: async () => readCodexModels(undefined, ctx.codexVersion),
    }),

    // The Claude aliases with the EDITION the pinned runtime resolves each to ("Opus 5.5"), asked of the
    // runtime itself once per server life; the bare family words while it answers (claude-models.ts).
    claudeModels: query({
      output: z.array(ClaudeModel),
      handler: async () => readClaudeModels({ claudeBin: ctx.claudeBin, cwd: workDir, log: (message) => ntwineLog.warn("server", message) }),
    }),

    // The ACP agents ntwine knows how to launch, with `available` for the ones on this machine's PATH.
    // The composer lists the available ones as `acp:<id>` models (plans/acp-backend.md, decision 9).
    acpAgents: query({
      output: z.array(AcpAgent),
      handler: async () => (await listAcpAgentsCached(ctx.getSettings().acpAgents)).map((a) => ({ id: a.id, label: a.label, command: a.command, available: a.bin !== undefined })),
    }),
    // The models one ACP agent advertises — read by opening a throwaway session in the project dir
    // (cached in the bridge), so it is a separate query the composer asks only once a model picker
    // needs it, never on every board load.
    acpAgentModels: query({
      input: AcpAgentModelsInput,
      output: AcpAgentModels,
      handler: async ({ input }) => ctx.acpBridge
        ? ctx.acpBridge.agentModels(input.agentId, workDir, { refresh: input.refresh === true })
        : { agentId: input.agentId, models: [], error: "The ACP bridge is unavailable", probedAt: new Date().toISOString() },
    }),

    // Provider subscription quota (5h + weekly rate-limit windows) for the sidebar status bar. Codex
    // reads live from the app-server's `account/rateLimits/read`, falling back to the rollout JSONL
    // ntwine already tails; Claude reads the OAuth usage endpoint with the machine's own credential
    // (claude-quota.ts — which also says when, and how rarely, it may start Claude Code instead).
    // Never throws — degrades to per-provider "unavailable".
    quota: query({
      input: z.object({ force: z.union([z.boolean(), QuotaProvider]).optional() }).strict().optional(),
      output: QuotaSnapshot,
      handler: async ({ input }) => readQuota({ claudeBin: ctx.claudeBin, codexBin: ctx.codexBin, force: input?.force }),
    }),

    // Per-provider LOCAL credential presence for the new-thread dispatch gate. Distinct from `quota`
    // (whose "unavailable" is overloaded with transient endpoint failures): this reports only whether a
    // credential exists, so a dispatch can be blocked on a genuine "signed-out" without false-blocking
    // on a network blip. Never throws — degrades to per-provider "unknown", on which the gate fails open.
    // `fresh` is a person saying "I've signed in, look again": it re-asks the Claude CLI at once
    // instead of serving the verdict readAuthSnapshot remembers between polls.
    authStatus: query({
      input: z.object({ fresh: z.boolean().optional() }).strict().optional(),
      output: AuthSnapshot,
      handler: async ({ input }) => readAuthSnapshot({ claudeBin: ctx.claudeBin, fresh: input?.fresh }),
    }),

    // Typed provider account action behind the `/logout` alias + confirm dialog (claude-auth plan).
    // Refuses to race a live turn for that provider (account state is process-global), then runs the
    // exact provider CLI argv without a shell and reports the post-attempt credential state.
    accountLogout: mutation({
      input: AccountLogoutInput,
      output: AccountLogoutResult,
      handler: async ({ input }) => {
        const snapshot = await ctx.board.snapshot()
        return runProviderLogout({
          backend: input.backend,
          claudeBin: ctx.claudeBin,
          codexBin: ctx.codexBin,
          liveThreads: liveThreadsForBackend(snapshot.threads, input.backend),
        })
      },
    }),

    // THREAD TERMINALS (thread-terminals.ts). A terminal is opened ON a thread, from its drawer, and runs
    // in the folder that thread's agent is working in; the browser attaches to it over /term/<id>.
    //
    // Where a new terminal would start: the agent's own latest reading of its folder, lifted to the
    // checkout it lies in (thread-cwd.ts). The drawer's folder field opens on this, for the human to
    // confirm or edit before anything runs.
    threadWorkingDir: query({
      input: SlugInput,
      output: ThreadWorkingDir,
      handler: async ({ input }) => threadWorkingDir(input.slug),
    }),

    // THE THREAD INFO VIEW (⋯ menu → Thread info): tokens, turns, requests and cost, read off the
    // thread's transcript on demand (thread-stats.ts says why not off the fold).
    threadStats: query({
      input: SlugInput,
      output: ThreadStats,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`no session registered for ${input.slug}`)
        const backend = row.backend === "codex" ? "codex" : row.backend === "acp" ? "acp" : "claude"
        const source = threadTranscriptSource(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        if (!source) return unrecordedStats(backend)
        return readThreadStats(source, source.backend === "claude" ? ctx.claudeRuntimeIngest?.totalCost(row.session_id) : undefined)
      },
    }),

    terminalStart: mutation({
      input: StartTerminalInput,
      output: StartTerminalResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`no session registered for ${input.slug}`)
        // Checked here, not left to the pty: a folder that does not exist would otherwise surface as a
        // spawn failure on a terminal that already has a row.
        const cwd = input.cwd ? terminalFolder(input.cwd) : threadWorkingDir(input.slug).dir
        return startTerminalThread({ parent: input.slug, startedBy: "human", command: input.command, cwd })
      },
    }),

    // A TOP-LEVEL TERMINAL THREAD: a `$ cmd` in the prompt box on All projects, a project page or Home. No
    // parent; it starts in the folder the box's picker named — one `terminalFolders` lists — or the root.
    terminalThreadStart: mutation({
      input: StartTerminalThreadInput,
      output: StartTerminalResult,
      handler: async ({ input }) => {
        const cwd = input.cwd ? terminalFolder(input.cwd) : workDir
        return startTerminalThread({ startedBy: "human", command: input.command, cwd })
      },
    }),

    // Where a top-level terminal can start (the prompt box's folder picker): the project root, then every
    // `.ntwine/worktrees/*` checkout. A parented terminal keeps following its agent's folder instead.
    terminalFolders: query({
      output: z.array(TerminalFolder),
      handler: async () => terminalFolders(workDir),
    }),

    terminalStop: mutation({
      input: TerminalInput,
      output: z.object({}),
      handler: async ({ input }) => {
        if (!ctx.terminalRunner.has(input.id)) throw new Error(`no terminal ${input.id}`)
        requireHumanDrives(input.id)
        await ctx.terminalRunner.stop(input.id)
        return {}
      },
    }),

    terminalRestart: mutation({
      input: TerminalInput,
      output: z.object({}),
      handler: async ({ input }) => {
        requireHumanDrives(input.id)
        await ctx.terminalRunner.restart(input.id)
        return {}
      },
    }),

    // The terminal drawer's `$` line once a run finished: its next command, in the same folder.
    terminalRun: mutation({
      input: RunTerminalInput,
      output: z.object({}),
      handler: async ({ input }) => {
        requireHumanDrives(input.id)
        await ctx.terminalRunner.run(input.id, input.command)
        return {}
      },
    }),

    terminalRemove: mutation({
      input: TerminalInput,
      output: z.object({}),
      handler: async ({ input }) => {
        await ctx.terminalRunner.remove(input.id)
        return {}
      },
    }),

    // ---- A WORKER'S TERMINALS (`ntwinectl terminal`, plans/terminal-threads.md § Agents, § Control) --------
    // The same terminal threads the human starts, through the same `startTerminalThread`, with the calling
    // thread as parent, starter and first CONTROLLER. Reading, typing and waiting are the thread verbs
    // (readThread, messageThread, `threads:`); these are the rest. RUN, STOP, RESTART and RELEASE reach only
    // a terminal the caller drives, as typing does — whoever started it. Refusals are answers, so `ntwinectl`
    // exits 2 on them.
    ownTerminal: mutation({
      input: OwnTerminalInput,
      output: OwnTerminalResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        // A command that dies on its own arguments dies at once: hold the answer through that window so the
        // caller reads the exit and its error in the reply rather than after its turn ended and the failed
        // run sat in the user's queue (a `nub run dev -- --port` did exactly that, 2026-10-21). A launch that
        // already FAILED is filed under Done here, as `stop` would: this reply is how its agent learns of it,
        // so a Ready card would only tell the user what the agent is already fixing (maintainer 2026-11-12).
        // `restart` and `run` reopen it.
        const settleLaunch = async (id: string, fallbackHandle: string): Promise<OwnTerminalResult> => {
          const settleBy = Date.now() + TERMINAL_START_SETTLE_MS
          while (Date.now() < settleBy && terminalByHandle(id)?.terminal?.state === "running") await new Promise((r) => setTimeout(r, 100))
          const launched = terminalByHandle(id)
          if (launched?.terminal && terminalOutcome(launched.terminal) === "failed") {
            await ctx.terminalRunner.setState(launched.id, "archived")
            return { ...ownTerminalReading(terminalByHandle(launched.id) ?? launched, input.slug, 40), handle: launched.terminal.handle ?? fallbackHandle, id: launched.id, filed: true }
          }
          return { ...ownTerminalReading(launched, input.slug, 40), handle: launched?.terminal?.handle ?? fallbackHandle, id }
        }
        if (input.action === "start") {
          if (row.state === "archived" || row.archived === 1) return { refused: "This thread is done; reopen it before starting a terminal from it." }
          const cwd = input.cwd ? terminalFolder(input.cwd) : threadWorkingDir(input.slug).dir
          const started = await startTerminalThread({ parent: input.slug, startedBy: input.slug, command: input.command, cwd })
          return settleLaunch(started.id, started.handle)
        }
        const t = terminalByHandle(input.handle)
        if (!t?.terminal) {
          const known = (ctx.terminalRunner?.terminals?.() ?? []).filter(({ row }) => row.state === "open" && row.handle).map(({ row }) => `@${row.handle}`)
          return { refused: `No terminal is called ${input.handle}.`, known: known.slice(0, 20) }
        }
        const handle = t.terminal.handle ?? t.id
        if (input.action === "take") {
          moveTerminalControl(t.id, input.slug, "give")
          return ownTerminalReading(terminalByHandle(t.id) ?? t, input.slug, 40)
        }
        if (input.action === "give") {
          const rawTo = input.to.trim()
          let dest: string
          if (rawTo.toLowerCase() === "human" || rawTo.toLowerCase() === "user") {
            dest = "human"
          } else {
            const targetThread = resolveThreadHandle(rawTo, threadNamer().threads())
            if (!targetThread || !ctx.storage.getSession(targetThread.slug)) {
              return { refused: `No thread is called ${input.to}.`, handle, id: t.id }
            }
            dest = targetThread.slug
          }
          moveTerminalControl(t.id, dest, dest === "human" ? "take" : "give")
          return ownTerminalReading(terminalByHandle(t.id) ?? t, input.slug, 40)
        }
        const controller = t.terminal.controller ?? "human"
        if (controller !== input.slug) return { refused: notDrivingRefusal(handle, controller, input.action), handle, id: t.id }
        if (input.action === "release") {
          moveTerminalControl(t.id, "human", "release")
        } else if (input.action === "stop") {
          // A run that already ended has nothing to stop. Its starter has handled it, so it is filed under
          // Done rather than left queued for the user as a failure nobody needs to read again.
          if (t.terminal.state !== "running") {
            await ctx.terminalRunner.setState(t.id, "archived")
            return { ...ownTerminalReading(terminalByHandle(t.id) ?? t, input.slug, 0), screen: undefined, filed: true }
          }
          await ctx.terminalRunner.stop(t.id)
        } else if (input.action === "run") {
          const cwd = input.cwd ? terminalFolder(input.cwd) : undefined
          await ctx.terminalRunner.run(t.id, input.command, cwd)
          return settleLaunch(t.id, handle)
        } else {
          // A restart reopens a terminal marked done (storage restartThreadTerminal); a watch on it stays armed.
          await ctx.terminalRunner.restart(t.id)
          return settleLaunch(t.id, handle)
        }
        return ownTerminalReading(terminalByHandle(t.id) ?? t, input.slug, 40)
      },
    }),

    // CONTROL FROM THE BOARD: Take control (`to: "human"`), Hand back to @thread (`back`), Let an agent drive
    // (a thread slug). The human outranks every driver, so this is never refused for who holds it now.
    terminalControl: mutation({
      input: TerminalControlInput,
      output: z.object({ moved: z.boolean() }),
      handler: async ({ input }) => {
        if (!ctx.terminalRunner.has(input.id)) throw new Error(`no terminal ${input.id}`)
        return { moved: moveTerminalControl(input.id, input.to, input.to === "human" ? "take" : input.back ? "back" : "give") }
      },
    }),

    // `ntwinectl watch terminal @handle --for <d>`: wake this thread when a terminal reaches a prompt, ends or
    // changes hands (scheduler evalTerminalWaits). Any thread may wait on any terminal; the watch lives on the
    // terminal's row, so a terminal holds one at a time. Checked against the live process: a terminal already
    // at a prompt or over has nothing left to wait for, and the worker is told so rather than parked on a wake
    // that cannot come.
    addOwnTerminalWatch: mutation({
      input: AddOwnTerminalWatchInput,
      output: AddOwnTerminalWatchResult,
      handler: async ({ input }) => armTerminalWatch(input.slug, input.handle, input.for),
    }),

    dropOwnTerminalWatch: mutation({
      input: DropOwnTerminalWatchInput,
      output: z.object({ dropped: z.boolean() }),
      handler: async ({ input }) => {
        const hit = ctx.terminalRunner.terminals().find(({ row }) => row.watch_id === input.id && row.watch_slug === input.slug)
        if (!hit) return { dropped: false }
        ctx.storage.setThreadTerminalWatch(hit.row.slug, null)
        ctx.board.refresh()
        return { dropped: true }
      },
    }),

    /**
     * Every project this machine knows about, most recently opened first.
     *
     * Machine-scoped, so which project's app answers it does not matter — the registry is one file
     * and the list is the same list from every board.
     */
    projectsList: query({
      output: z.array(ProjectCard),
      handler: async () =>
        listWorkspaces().map((entry) => projectCard(entry, entry.stale)),
    }),

    /**
     * Each project's queue size and Active-band size, keyed by project id — the rail's counts — plus its
     * ask count (`boardAskThread`), which only the phone's projects list reads.
     *
     * The rail draws one yellow badge per project whose number is `queued`, and names `running` beside
     * it in the square's tooltip (issue #41: which projects still have work in flight). `running` is
     * `activeBandThread` — the rows the sidebar draws below the rule — so the rail and the sidebar
     * beside it count with one rule.
     *
     * MACHINE-WIDE, answered from the boards this process has OPEN. A queue count is a board fact:
     * `needsYou` is derived from the tailer's live view of each session, so a project with no board
     * here has no honest count, and it is left out rather than guessed at. Absent ⇒ no badge; the
     * project the operator is looking at is always present, and the client draws THAT one from its own
     * live board anyway.
     *
     * Every registered project IS opened, so absent is the exception rather than the rule: the server
     * primes the ones the operator has not visited within about a second of boot (tenant-prime.ts), which is
     * what stopped the badges from appearing only after you clicked into each square. What stays absent
     * is a project another live ntwine is serving, one whose directory is gone, and one that would not
     * open — plus every project for the first seconds of a boot, before the pass reaches it.
     *
     * Kept OFF `projectsList` on purpose: that list is one registry-file read, cheap enough to be the
     * home page with forty projects, and this is a walk over live boards. The cached snapshot makes
     * it cheap too — but cheap-and-polled is a different budget from cheap-and-once. And kept off
     * `projectsQueues`, which the rail could count from, for the same budget one step up: that is every
     * open project's every open thread, the page's own read, and the rail polls every 5s on any page
     * (removed with the fork's rail on 2026-09-30, restored with upstream's on 2026-10-06).
     */
    projectsRailCounts: query({
      output: z.record(z.string(), ProjectRailCounts),
      handler: async () => {
        const counts: Record<string, ProjectRailCounts> = {}
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board }]
        for (const { project, board } of open) {
          try {
            const { threads } = await board.snapshot()
            counts[project.id] = {
              queued: threads.filter(queuedThread).length,
              running: threads.filter(activeBandThread).length,
              asks: threads.filter(boardAskThread).length,
            }
          } catch {
            // A board that is stopping mid-walk (its project is being deactivated) is a project with
            // no count this round, not a failed request for every other project.
          }
        }
        return counts
      },
    }),

    /**
     * Every open project's threads, for the All queues page — the machine-wide sibling of
     * `projectsRailCounts`, and answered the same way: from the boards this process has OPEN, never by
     * opening one. A project with no board here has no honest queue, so it is absent
     * rather than empty; the client joins this with `projectsList` and says so.
     *
     * OPEN THREADS, NOT JUST QUEUED ONES. The page draws each project's Working, Waiting and Snoozed rows beside
     * its queue, the way the project's own rail does, so it needs them — and banding is the client's
     * job, done with the same pure `groups.ts` functions the rail uses, so the two cannot disagree about
     * which band a thread is in. Done rows are a COUNT: that band grows without bound. The pinned ones
     * are not — the Pinned band lists every pinned thread whatever its state, so they ride along whole.
     *
     * The slug, name and directory come from each board's own snapshot — the same values that project's
     * page is stamped with — so an action this page takes is addressed exactly as that board would be.
     */
    projectsQueues: query({
      output: z.array(ProjectQueue),
      handler: async () => {
        const out: ProjectQueue[] = []
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board, ctx }]
        for (const { project, board, ctx: tenant } of open) {
          try {
            const snapshot = await board.snapshot()
            // The row's fourth count (ARCHITECTURE.md § Scheduled threads). The launching project's context may be
            // the one asking even when the tenant map did not hand it over.
            const schedules = (tenant ?? (project.id === ctx.project.id ? ctx : undefined))?.schedules?.summary()
            const done: ThreadView[] = []
            const pinnedDone: ThreadView[] = []
            const threads = snapshot.threads.filter((thread) => {
              // Sessions and terminal threads; a foreign session is History's, not a row here.
              if ((thread.kind !== "session" && thread.kind !== "terminal") || thread.foreign) return false
              // Archived is Done unless its worker is still running: shared `sectionOf` lifts that row into
              // Running until it rests (upstream 2026-07-10), so it travels with the open threads and the
              // client bands it with the same function. A PINNED Done thread is the exception the pin makes:
              // the pin outranks Done (web groups.ts `sectionThreads`), so it is a Pinned row, greyed, and
              // rides along whole. Read out before the Done count, it was dropped with the rest of Done, and
              // on All projects a pinned thread finished in any project but the page's had no row at all
              // until that project's board was read (plans/upstream-superset.md §2, "the pinned-Done hole").
              if (sectionOf(thread) === "inactive") {
                done.push(thread)
                if (typeof thread.pinnedAt === "string") pinnedDone.push(thread)
                return false
              }
              return true
            })
            // The Done BAND's count, as the project's own board draws it: without the pinned ones, which
            // that board files under Pinned. Counting them here made the count drop the moment the
            // board was read.
            const doneCount = done.length - pinnedDone.length
            out.push({
              projectId: project.id,
              projectSlug: snapshot.projectSlug ?? project.id,
              projectName: snapshot.projectName || project.name,
              projectDir: snapshot.projectDir || workDirOf(project),
              homeDir: snapshot.homeDir,
              githubRepo: snapshot.githubRepo,
              threads,
              doneCount,
              ...(pinnedDone.length > 0 ? { pinnedDone } : {}),
              recentDone: recentDoneThreads(done),
              ...(schedules ? { schedules } : {}),
            })
          } catch {
            // A board stopping mid-walk is a project missing from this round, not a failed request for
            // every other project — the same rule `projectsRailCounts` keeps.
          }
        }
        return out
      },
    }),

    /**
     * Done threads across every open project, newest rest first, a page at a time — the History tab.
     *
     * Answered from the boards this process has OPEN, like `projectsQueues`: a project with no board here
     * is absent, and one whose board throws mid-walk is skipped rather than failing the page. Each page
     * re-walks the snapshots and slices after the cursor, which is cheap (the snapshot is cached) and
     * keeps no server-side cursor state to expire. The cursor names an exact position — instant, then
     * project id, then thread id — so rows that rested in the same instant are neither repeated nor
     * skipped across a page. A thread that rests or is reopened between pages moves; a log over a live
     * board cannot promise otherwise, and History only promises not to duplicate across one boundary.
     */
    projectsDone: query({
      input: ProjectsDoneInput,
      output: ProjectsDonePage,
      handler: async ({ input }) => {
        const limit = input.limit ?? 50
        const lens = input.projectIds ? new Set(input.projectIds) : undefined
        const cursor = input.before ? decodeDoneCursor(input.before) : undefined
        const rows: (ProjectThreadEntry & { key: DoneKey })[] = []
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board }]
        for (const { project, board } of open) {
          if (lens && !lens.has(project.id)) continue
          try {
            const snapshot = await board.snapshot()
            const projectSlug = snapshot.projectSlug ?? project.id
            const projectName = snapshot.projectName || project.name
            for (const thread of snapshot.threads) {
              if (!historyThread(thread, input.external === true)) continue
              const key = { at: restAt(thread), projectId: project.id, threadId: thread.id }
              if (cursor && compareDoneKeys(key, cursor) <= 0) continue
              rows.push({ projectId: project.id, projectSlug, projectName, thread, key })
            }
          } catch {
            // A board stopping mid-walk is a project missing from this page (projectsQueues' rule).
          }
        }
        rows.sort((a, b) => compareDoneKeys(a.key, b.key))
        const page = rows.slice(0, limit)
        const last = page.at(-1)
        return {
          entries: page.map(({ key: _key, ...entry }) => entry),
          ...(rows.length > limit && last ? { nextBefore: encodeDoneCursor(last.key) } : {}),
        }
      },
    }),

    /**
     * Every open project's threads whose name or slug contains the query, open and Done — the palette's
     * and History's search. Case-insensitive substring over the title, the worker's own title, the slug
     * and every former name. Open threads rank before Done (the one you are after is more often
     * live), then newest rest first. Foreign sessions are left out: they are not threads ntwine can act on.
     */
    threadsSearch: query({
      input: ThreadsSearchInput,
      output: z.array(ThreadSearchEntry),
      handler: async ({ input }) => {
        const needle = input.query.trim().toLowerCase()
        if (!needle) return []
        const limit = input.limit ?? 30
        const hits: ThreadSearchEntry[] = []
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board }]
        for (const { project, board } of open) {
          try {
            const snapshot = await board.snapshot()
            const projectSlug = snapshot.projectSlug ?? project.id
            const projectName = snapshot.projectName || project.name
            for (const thread of snapshot.threads) {
              if ((thread.kind !== "session" && thread.kind !== "terminal") || thread.foreign) continue
              const section = sectionOf(thread)
              if (section === null || !threadMatches(thread, needle)) continue
              hits.push({ projectId: project.id, projectSlug, projectName, thread, done: section === "inactive" })
            }
          } catch {
            // projectsQueues' rule: one stopping board is not a failed search.
          }
        }
        hits.sort((a, b) =>
          a.done !== b.done
            ? (a.done ? 1 : -1)
            : compareDoneKeys(
                { at: restAt(a.thread), projectId: a.projectId, threadId: a.thread.id },
                { at: restAt(b.thread), projectId: b.projectId, threadId: b.thread.id },
              ),
        )
        return hits.slice(0, limit)
      },
    }),

    /**
     * Pin the rail's order.
     *
     * The whole list of ids, not a (from, to) pair: the client has just laid the squares out and knows
     * exactly what it means, whereas an index pair has to be replayed against whatever the server
     * believes the order is — and those disagree the moment a project is registered mid-drag.
     */
    projectsReorder: mutation({
      input: z.object({ ids: z.array(z.string().min(1)).max(500) }),
      output: z.array(ProjectCard),
      handler: async ({ input }) => {
        // Home has no registry entry to hold a position, so reorderWorkspaces records its place beside them.
        reorderWorkspaces(input.ids)
        return listWorkspaces().map((entry) => projectCard(entry, entry.stale))
      },
    }),

    /**
     * Delete a project — ntwine's record of it, never the folder it names.
     *
     * TWO LEVELS, and the difference is the whole design. The default forgets the registry entry and
     * closes the tenant: the project leaves the project list and the rail, and everything it ever held is
     * still sitting in `~/.ntwine/projects/<id>/`, so adding the folder back restores the same board
     * under the same id. `deleteData` is the irreversible one — it stops that project's live workers
     * and removes that directory.
     *
     * WHAT IS NEVER TOUCHED is the project's own directory. Not its files, not its `.ntwine/.id`.
     * ntwine is an index over folders somebody else owns, and a "delete" that reached into a working
     * tree would be a different product.
     *
     * THE LAUNCHING PROJECT CAN BE FORGOTTEN, BUT ITS DATA CANNOT BE DELETED. This process publishes
     * exactly one `server.lock` — that project's — and it is the address every worker daemon on the
     * machine resolves the port out of (see AppContext.launchProjectId); the launcher's own lease and
     * sign-in sessions sit beside it. Removing that directory is not one card disappearing; it is
     * every live worker losing the server, so `deleteData` is refused there.
     *
     * Forgetting it was refused too until 2026-10-10, and the operator could not act on the refusal:
     * a `ntwine` run from `$HOME` or an unadopted folder was then hosted on the most recently opened
     * project (launcher.ts `resolveLaunchIntent`; ntwine's own folder since 2026-10-11), so "the
     * launching project" was routinely one nobody chose, and "restart from another folder" picked the
     * same one again. Forgetting needs none of what the
     * refusal protects — only the registry entry goes. The tenant itself stays open until the process
     * ends, because it is also the app every unprefixed request is answered by: its card and its URL
     * are gone at once, and its tailer and timers stop with the server rather than with the click.
     *
     * Idempotent: an id the registry has already forgotten reports `removed: false` rather than
     * failing, so a double-click and a stale tab both land softly.
     */
    projectRemove: mutation({
      input: z.object({ id: z.string().min(1), deleteData: z.boolean().optional() }).strict(),
      output: z.object({
        removed: z.boolean(),
        deletedData: z.boolean(),
        /** Live worker daemons this actually killed — 0 unless `deleteData`. Reported, not guessed at. */
        stoppedWorkers: z.number().int().nonnegative(),
      }),
      handler: async ({ input }) => audit(
        "projectRemove",
        // Read BEFORE the removal, which forgets the very entry that names the folder.
        () => ({ project: { id: input.id, dir: findById(input.id)?.path ?? null }, detail: { deleteData: input.deleteData === true } }),
        async () => {
          if (isHomeWorkspace(input.id)) throw new Error(`${HOME_WORKSPACE_NAME} is built into ntwine, so it cannot be deleted.`)
          const entry = findById(input.id)
          if (!entry) return { removed: false, deletedData: false, stoppedWorkers: 0 }
          const deleteData = input.deleteData === true
          if (ctx.launchProjectId === entry.id) {
            // The message deliberately does NOT name the project: the confirmation's title already
            // does, and naming it here reads "ntwine is running from ntwine" in this very repository.
            // It names another PROJECT's folder because any other folder is hosted on the most
            // recently opened project, which is this one.
            if (deleteData) {
              throw new Error("ntwine keeps its own running state with this project, so its threads and history cannot be deleted right now. Delete it without them, or quit ntwine and start it from inside another project's folder.")
            }
            // No teardown: the tenant is the server's own (see above), and the state dir is kept.
            return { removed: forgetProject(entry.id), deletedData: false, stoppedWorkers: 0 }
          }
          // The resources go FIRST and in one call, because their order matters and the server owns it:
          // a worker is stopped through its own tenant's broker, and `ui.db` is released before the
          // directory holding it is unlinked (see AppContext.teardownProject).
          const { stoppedWorkers } = (await ctx.teardownProject?.(entry.id, { stopWorkers: deleteData, deleteState: deleteData }))
            ?? { closed: false, stoppedWorkers: 0 }
          // The registry entry goes LAST, and deliberately: it is how anything finds this project again,
          // so dropping it first would strand whatever the teardown above missed.
          return { removed: forgetProject(entry.id), deletedData: deleteData, stoppedWorkers }
        },
        (result) => ({ detail: result }),
      ),
    }),

    /**
     * Give a project an icon of the operator's choosing.
     *
     * The bytes land in the project's STATE DIR, never in the repository: a picture chosen for a rail
     * square is ntwine's business, and writing one into someone's working tree would show up in their
     * `git status` for a UI preference they set in another app.
     *
     * Same trust gates as `/attach` — an extension allowlist and a size cap, and the on-disk name is
     * ours rather than the client's. `icon<ext>` is a fixed name, so re-uploading replaces rather than
     * accumulating; the registry's version stamp is what makes the new bytes visible past the cache.
     */
    /**
     * Choose this project's icon from a native dialog ALREADY STANDING IN THE PROJECT.
     *
     * A browser file input cannot be aimed anywhere — the OS picks, and it lands wherever you last
     * were. A project's icon is nearly always inside the project (a logo in the repo, a screenshot of
     * it), so the picker should open where ntwine already knows the project lives. The browser input
     * stays as the fallback for a platform with no native dialog.
     */
    projectIconPick: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: DirectoryPickResult,
      handler: async ({ input }) => {
        const { startIn, prompt } = iconPicker(input.id)
        const picked = await pickImageFile(startIn, prompt)
        if (picked.kind !== "picked") return picked
        return { kind: "picked" as const, project: setProjectIconFromFile(input.id, picked.path) }
      },
    }),

    /**
     * Build that image picker now: the project's icon menu has opened, and "Choose an icon…" is one
     * move away. The same split as `projectPickWarm` — on macOS the click then only shows a panel that
     * is already built (see directory-picker.ts); everywhere else this answers `false`.
     */
    projectIconPickWarm: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: z.object({ warming: z.boolean() }),
      handler: async ({ input }) => ({ warming: warmImagePicker(iconPicker(input.id).startIn) }),
    }),

    projectIconSet: mutation({
      input: z.object({
        id: z.string().min(1),
        /** The file's name, for its extension only. */
        name: z.string().min(1),
        data: z.string().max(PROJECT_ICON_MAX_BASE64_CHARS),
      }),
      output: ProjectCard,
      handler: async ({ input }) =>
        storeProjectIcon(input.id, input.name, Buffer.from(input.data, "base64")),
    }),

    /**
     * Drop the operator's icon and let the scan decide again.
     *
     * One action, not two: "remove this picture" and "go and look for one" are the same wish, because
     * a project with no icon at all falls back to its monogram either way.
     *
     * The scan runs HERE, and the card carries its answer. Clearing alone left the looking to the
     * square's image request, and the square makes none once its last request failed — so "Look for an
     * icon again" did nothing at all after a miss earlier in the same page (2026-10-11). A fresh
     * `iconVersion` is also a fresh URL, which no earlier failure or browser cache entry answers for.
     */
    projectIconClear: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: ProjectCard,
      handler: async ({ input }) => {
        for (const extension of PROJECT_ICON_EXTENSIONS) {
          rmSync(customIconPath(input.id, `.${extension}`), { force: true })
        }
        if (!clearProjectIcon(input.id)) throw new Error("No such project.")
        resolveProjectIcon(input.id, (root) => detectProjectIcon(root)?.path)
        const updated = findById(input.id)
        if (!updated) throw new Error("No such project.")
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    /**
     * Rename a project — the name ntwine shows and the URL it answers on, and, only when asked, the
     * folder itself.
     *
     * The name is the registry's display override, cleared again when it matches the folder so the
     * card keeps following a later `mv`. The slug follows the name on purpose: a rename is the one
     * time an operator has said what this project is called, and `deriveSlug`'s never-re-derive rule
     * exists to protect bookmarks from SILENT changes, not from this one. A taken or reserved slug is
     * refused with the registry's own message, and nothing is written.
     *
     * `renameDirectory` is opt-in and the dialog only offers it when the folder is already named after
     * the project (maintainer 2026-09-18: "without actually changing the directory name by default").
     * It moves the folder to a sibling of the same name and re-registers the id there, then closes
     * the tenant so the next request reopens it at the new path — a context built on the old one
     * would spawn every worker into a directory that no longer exists. The launching project is
     * refused: this process is standing in it, and its context is pinned to the old path.
     */
    projectRename: mutation({
      input: z.object({
        id: z.string().min(1),
        name: z.string().trim().min(1).max(120),
        renameDirectory: z.boolean().optional(),
      }).strict(),
      output: ProjectCard,
      handler: async ({ input }) => {
        if (isHomeWorkspace(input.id)) throw new Error(`${HOME_WORKSPACE_NAME} is built into ntwine, so it cannot be renamed.`)
        const entry = findById(input.id)
        if (!entry) throw new Error("No such project.")
        const name = input.name.trim()
        let path = entry.path
        if (input.renameDirectory && name !== basename(entry.path)) {
          if (ctx.launchProjectId === entry.id) {
            throw new Error("ntwine is running from this project's folder, so the folder cannot be renamed right now. Quit ntwine and start it from inside another project's folder first.")
          }
          path = moveProjectDirectory(entry.id, name).path
          // Detached workers keep running through the rename (their cwd follows the inode); only
          // ntwine's own view of the project has to be rebuilt, and the slug route does that lazily.
          await ctx.teardownProject?.(entry.id, {})
        }
        const updated = renameProject(entry.id, { name: name === basename(path) ? null : name, slug: name })
        if (!updated) throw new Error("No such project.")
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    /**
     * Put a project on the backburner, or take it off (RegistryEntry.backburner). Nothing about the
     * project itself changes — its board stays open and its workers run on; only where All projects, the
     * dock and the prompt box's picker show it.
     */
    projectBackburner: mutation({
      input: z.object({ id: z.string().min(1), backburner: z.boolean() }).strict(),
      output: ProjectCard,
      handler: async ({ input }) => {
        if (isHomeWorkspace(input.id)) throw new Error(`${HOME_WORKSPACE_NAME} is built into ntwine, so it cannot go on the backburner.`)
        const updated = renameProject(input.id, { backburner: input.backburner })
        if (!updated) throw new Error("No such project.")
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    /**
     * Open the machine's own folder picker, and add whatever comes back.
     *
     * The SERVER opens it. That is not a shortcut: the browser's File System Access API deliberately
     * withholds the absolute path, and a project IS a path (see directory-picker.ts). One round trip
     * rather than pick-then-add, because someone who has chosen a folder has already said yes.
     */
    projectPick: mutation({
      input: z.object({}),
      output: ProjectPickResult,
      handler: async () => {
        const picked = await pickDirectory()
        // Folders tend to be added several at a time (2026-10-03: three dialogs inside 33 seconds), so
        // the next panel is built while this one's board loads. One that is never asked for dies idle.
        if (picked.kind !== "unavailable") warmDirectoryPicker()
        if (picked.kind !== "picked") return picked
        const added = await audit(
          "projectPick",
          { project: { id: null, dir: picked.path }, detail: { path: picked.path } },
          () => addProjectAtPath(picked.path),
          addedProjectResult,
        )
        return added.kind === "added" ? { kind: "picked" as const, project: added.project } : added
      },
    }),

    /**
     * Build the folder picker now: the pointer or keyboard focus has reached "Add a project", and the
     * click is a moment away. On macOS a cold panel takes ~0.9s to draw and a built one ~0.09s (see
     * directory-picker.ts); everywhere else nothing is built ahead and this answers `false`.
     */
    projectPickWarm: mutation({
      input: z.object({}),
      output: z.object({ warming: z.boolean() }),
      handler: async () => ({ warming: warmDirectoryPicker() }),
    }),

    /**
     * Register a directory as a project, from the add-project dialog (a typed path).
     *
     * The same authority as running `ntwine` in that directory, and strictly less: this registers and
     * resolves an id, it dispatches nothing. The root comes from chosenProjectRoot — a folder inside
     * a checkout resolves to the checkout, but an adopted plain-directory ancestor never captures the
     * pick. When that resolution would swap in an enclosing root, the answer is `enclosed` and nothing
     * is written; `exact` then adds the folder itself as a project of its own.
     */
    projectAdd: mutation({
      input: z.object({ path: z.string().min(1), exact: z.boolean().optional() }),
      output: ProjectAddResult,
      handler: async ({ input }) =>
        audit(
          "projectAdd",
          { project: { id: null, dir: input.path }, detail: { path: input.path, ...(input.exact ? { exact: true } : {}) } },
          () => addProjectAtPath(input.path, undefined, { exact: input.exact }),
          addedProjectResult,
        ),
    }),

    /**
     * What is at a half-typed path, and which folders continue it — the add-project dialog's
     * autocomplete and its "this folder exists" hint (path-complete.ts). Folder names only.
     */
    pathComplete: query({
      input: z.object({ path: z.string().max(4096) }),
      output: z.object({ status: z.enum(["directory", "file", "missing", "empty"]), suggestions: z.array(z.string()) }),
      handler: async ({ input }) => completePath(input.path),
    }),

    /**
     * Find which project owns a thread slug.
     *
     * EVERY URL FROM THE PER-PROJECT ERA IS UNPREFIXED. `localhost:4917/thread/fix-auth` used
     * to be unambiguous because the PORT named the project; one server for the machine makes that
     * same path resolve against whichever project happened to launch it, so a bookmark that worked
     * yesterday reports "not found" today. It is not lost — it is one directory over, and this is how
     * the page finds it instead of blaming the operator.
     *
     * Runs only on a miss: one indexed lookup in the unified database, then the registry names the
     * projects it found (2026-08-27 — until then this opened each project's own file read-only).
     */
    threadLocate: query({
      input: z.object({ slug: z.string().min(1) }),
      output: z.array(ThreadLocation),
      handler: async ({ input }) => {
        const owners = new Set(
          ctx.storage.db.prepare<[string], { project_id: string }>(
            "SELECT DISTINCT project_id FROM session WHERE slug = ?",
          ).all(input.slug).map((row) => row.project_id),
        )
        const found: ThreadLocation[] = []
        for (const entry of listWorkspaces()) {
          if (entry.stale || !owners.has(entry.id)) continue
          found.push({ projectSlug: entry.slug, projectName: entry.name ?? entry.slug })
        }
        return found
      },
    }),

    settingsGet: query({
      output: Settings,
      handler: async () => ctx.getSettings(),
    }),

    settingsSet: mutation({
      input: Settings,
      output: Settings,
      handler: async ({ input }) => ctx.setSettings(input),
    }),

    // The project's NTWINE.md, read and written by the agent settings panel's "Project instructions"
    // editor. The file IS the setting (see project-instructions.ts): a write names the revision it was
    // based on and is refused, with the file's current content, if a worker changed it meanwhile.
    projectInstructionsGet: query({
      output: z.object({ content: z.string(), revision: z.string(), editable: z.boolean() }),
      handler: async () => readProjectInstructions(ctx.project.dir),
    }),

    projectInstructionsSet: mutation({
      input: z.object({ content: z.string(), baseRevision: z.string() }).strict(),
      output: z.object({
        ok: z.boolean(),
        reason: z.enum(["conflict", "tooLarge", "notAFile"]).optional(),
        content: z.string(),
        revision: z.string(),
      }),
      handler: async ({ input }) => writeProjectInstructions(ctx.project.dir, input.content, input.baseRevision),
    }),

    // Clear the stored settings blob so defaults (incl. the shipped default preamble) apply again.
    settingsReset: mutation({
      input: z.object({}),
      output: Settings,
      handler: async () => ctx.resetSettings(),
    }),

    dispatchPreferencesGet: query({
      output: DispatchPreferences,
      handler: async () => ctx.getDispatchPreferences(readCodexModels(undefined, ctx.codexVersion)),
    }),

    dispatchPreferenceSet: mutation({
      input: SetDispatchPreferenceInput,
      output: DispatchPreferences,
      handler: async ({ input }) => ctx.setDispatchPreference(input, readCodexModels(undefined, ctx.codexVersion)),
    }),

    // ---- GitHub ----

    // gh availability: installed (cache-warmed resolveInstalled) + inRepo/nameWithOwner (cache-warmed
    // resolveRepo) + a LIVE authed re-check (never cached — a mid-session `gh auth login` reflects on
    // the next query). The repo is resolved only when authed (gh repo view needs auth), so a
    // cached-negative inRepo from an unauthed/racy boot never sticks; neither does a cached-negative
    // installed. Never throws (all probes degrade to false/null).
    githubStatus: query({
      output: GithubStatus,
      handler: async () => {
        const installed = await resolveInstalled()
        if (!installed) return { installed: false, inRepo: false, nameWithOwner: null, authed: false }
        const authed = await ghAuthed()
        const nameWithOwner = authed ? await resolveRepo() : (ctx.github?.nameWithOwner ?? null)
        return { installed: true, inRepo: nameWithOwner !== null, nameWithOwner, authed }
      },
    }),

    // Hovercard data for every GitHub reference the client autolinked into the prose on screen —
    // ONE request for a whole page of refs, answered from a process-lifetime cache (see
    // github-hovercard.ts). The client asks as the prose renders, so the hover itself never waits on
    // the network; `refresh` is its revalidation of the handful it is actually pointing at.
    //
    // Never throws: a missing gh, an unauthenticated one, a rate limit and a network stall all come
    // back as `error` with whatever cards the cache already holds, and the anchor stays a plain link.
    githubRefPreview: query({
      input: GithubRefPreviewInput,
      output: GithubRefPreviewResult,
      handler: async ({ input }) => await githubHovercards.preview(input.refs, { refresh: input.refresh }),
    }),

    // SCHEDULED THREADS (ARCHITECTURE.md § Scheduled threads): the human's schedule surface and the worker's
    // `schedule` tool — schedule-router.ts.
    ...scheduleProcedures(ctx),

    // ---- OTHER MACHINES (plans/thread-handoff.md): pairing, and moving a resting thread to one ----
    // Machine-wide like projectsList: every project's router answers the same, from the one service.
    peersState: query({
      output: PeersState,
      handler: async () => peerService().state(),
    }),
    // Pairing lets another machine send threads INTO this one, so both halves need a person at THIS
    // machine — the same rule as minting a sign-in code (restart-supervisor SUPERVISOR_ACCESS_CODE_PATH):
    // a phone signed in through the public origin can do nearly anything else, but not this.
    peerPairCode: mutation({
      input: z.object({}).strict(),
      output: PeerPairCode,
      handler: async () => {
        refusePublicPairing()
        return peerService().mintPairCode()
      },
    }),
    peerPairJoin: mutation({
      input: PeerPairJoinInput,
      output: PeerView,
      handler: async ({ input }) => {
        refusePublicPairing()
        return peerService().join(input.url, input.code)
      },
    }),
    peerUnpair: mutation({
      input: PeerIdInput,
      handler: async ({ input }) => {
        await peerService().unpair(input.id)
      },
    }),
    peerSetAddress: mutation({
      input: PeerSetAddressInput,
      output: PeerView,
      handler: async ({ input }) => peerService().setAddress(input.id, input.url),
    }),
    peerSetSync: mutation({
      input: PeerSetSyncInput,
      output: PeerView,
      handler: async ({ input }) => {
        refusePublicPairing()
        return peerService().setSync(input.id, input.enabled)
      },
    }),
    peerSyncNow: mutation({
      input: PeerSyncNowInput,
      output: PeerSyncStatus,
      handler: async ({ input }) => peerService().syncNow(input.id),
    }),
    peerSetListener: mutation({
      input: PeerListenerInput,
      output: PeerListener,
      handler: async ({ input }) => {
        refusePublicPairing()
        return peerService().setListener(input.enabled, input.port)
      },
    }),
    peerPing: mutation({
      input: PeerIdInput,
      output: PeerPingResult,
      handler: async ({ input }) => peerService().ping(input.id),
    }),
    // A mutation, not a query: it asks the other machine, and must never be served from a cache.
    threadMovePreview: mutation({
      input: ThreadMoveInput,
      output: ThreadMovePreview,
      handler: async ({ input }) => peerService().preview(ctx, input.slug, input.peerId),
    }),
    threadMove: mutation({
      input: ThreadMoveInput,
      output: ThreadMoveResult,
      handler: async ({ input }) => {
        const result = await peerService().move(ctx, input.slug, input.peerId)
        ctx.board.refresh()
        return result
      },
    }),
    // Scoped cross-machine handoff (Remote Spinoff): preview destination project (or Home), then dispatch.
    threadRemoteSpinoffPreview: mutation({
      input: ThreadHandoffPreviewInput,
      output: ThreadHandoffPreview,
      handler: async ({ input }) => peerService().previewHandoff(ctx, input.slug, input.peerId),
    }),
    threadRemoteSpinoff: mutation({
      input: ThreadHandoffInput,
      output: ThreadHandoffResult,
      handler: async ({ input }) => {
        const named = threadNamer().threads().find((t) => t.slug === input.slug)
        const parentHandle = named ? handleOf(named) : undefined
        const parentDigest = input.includeContext === false ? undefined : spinoffParentDigest(input.slug)
        const result = await peerService().handoff(ctx, {
          slug: input.slug,
          peerId: input.peerId,
          instructions: input.instructions,
          includeContext: input.includeContext,
          waitForCompletion: input.waitForCompletion,
          ...(parentHandle ? { parentHandle } : {}),
          ...(parentDigest ? { parentDigest } : {}),
        })
        ctx.board.refresh()
        return result
      },
    }),
    // "Resume here" on a thread that moved away: the machine holding it hands it back. Not in
    // MOVED_THREAD_REFUSES, since the stub is exactly what it acts on.
    threadMoveRecall: mutation({
      input: ThreadMoveSlugInput,
      output: ThreadMoveResult,
      handler: async ({ input }) => {
        const result = await peerService().recall(ctx, input.slug)
        ctx.board.refresh()
        return result
      },
    }),
    // A move whose answer never came back holds the thread on neither machine; this keeps it here.
    threadMoveKeepHere: mutation({
      input: ThreadMoveSlugInput,
      handler: async ({ input }) => {
        peerService().keepHere(ctx, input.slug)
        ctx.board.refresh()
      },
    }),
  }
  // A THREAD THAT MOVED TO ANOTHER MACHINE IS READ-ONLY HERE (plans/thread-handoff.md): every human verb
  // that would run it, reopen it or change what it does refuses, naming where it went. The broker's own
  // guard (context.ts) is the backstop for anything that reaches a worker by another road.
  for (const name of MOVED_THREAD_REFUSES) {
    const proc = router[name] as { handler: (args: { input: unknown }) => Promise<unknown> }
    const inner = proc.handler
    proc.handler = (args) => {
      const slug = (args.input as { slug?: unknown } | null)?.slug
      if (typeof slug === "string") {
        const row = ctx.storage.getSession(slug)
        const refusal = ctx.peers?.blocked(ctx.project.id, row) ?? movedAwayBlock(row?.moved_to)
        if (refusal) throw new Error(refusal)
      }
      return inner(args)
    }
  }
  // Every verb the HUMAN performs on a thread stamps `interacted_at` before it runs — what deleting old
  // threads counts from (thread-retention.ts). One wrapper over a named list rather than a line in each
  // handler, so a new human verb is one word here; worker verbs (`*Own*`, ask, markOwnDone,
  // messageThread) are left off, because an agent keeping itself busy is not the human touching it.
  for (const name of HUMAN_THREAD_ACTS) {
    const proc = router[name] as { handler: (args: { input: unknown }) => Promise<unknown> }
    const inner = proc.handler
    proc.handler = async (args) => {
      const slug = (args.input as { slug?: unknown } | null)?.slug
      if (typeof slug === "string" && ctx.storage.getSession(slug)) ctx.storage.setInteractedAt(slug, new Date().toISOString())
      const result = await inner(args)
      ctx.peers?.notifyChange(ctx.project.id, typeof slug === "string" ? slug : undefined)
      return result
    }
  }
  for (const name of ["dispatch", "deleteThread"] as const) {
    const proc = router[name] as { handler: (args: { input: unknown }) => Promise<unknown> }
    const inner = proc.handler
    proc.handler = async (args) => {
      const result = await inner(args)
      const slug = (args.input as { slug?: unknown } | null)?.slug
      ctx.peers?.notifyChange(ctx.project.id, typeof slug === "string" ? slug : undefined)
      return result
    }
  }
  routersByContext.set(ctx, router)
  return router
}

/** The human verbs a moved-away thread refuses (see the wrapper at the end of createRouter). Reading it,
 *  pinning it, archiving it and deleting it stay open: the stub is the human's to put away. */
const MOVED_THREAD_REFUSES = [
  "followUp", "deliverQueuedNow", "setThreadPermission", "setThreadProfile", "upgradeThreadModel",
  "setThreadState", "completeThread", "markComplete", "setThreadStatus", "dismissThread", "setThreadSnooze",
  "setThreadRecurringPrompt", "setThreadHeartbeat", "watchDoneRef", "requestParkCheckIn", "answerQuestions",
  "dismissQuestions", "holdQuestionDefault", "renameThread", "killAgent", "subAgentSteer", "subAgentStop",
  "stopBackgroundOp", "interactionResolve", "interactionCancel", "terminalStart", "terminalRun",
  "updateHeldPrompt", "startHeldThread", "setThreadDeadline", "threadRemoteSpinoff",
] as const

/** The thread verbs only the human's own surfaces call (see the wrapper at the end of createRouter). */
const HUMAN_THREAD_ACTS = [
  "followUp", "unqueueFollowUp", "deliverQueuedNow", "setThreadPermission", "setThreadProfile", "upgradeThreadModel",
  "archiveThread", "markRead", "threadSeen", "setThreadState", "completeThread", "markComplete", "setThreadStatus",
  "dismissThread", "setThreadSnooze", "setThreadPinned", "setThreadRecurringPrompt", "setThreadHeartbeat",
  "watchDoneRef", "requestParkCheckIn", "answerQuestions", "dismissQuestions", "holdQuestionDefault", "renameThread",
  "killAgent", "subAgentSteer", "subAgentStop", "stopBackgroundOp", "interactionResolve",
  "interactionCancel", "terminalStart", "terminalRun", "openThreadFolder", "reviewInEditor", "updateHeldPrompt", "startHeldThread",
  "setThreadDeadline", "threadRemoteSpinoff",
] as const satisfies readonly (keyof ReturnType<typeof createRouter>)[]

export type AppRouter = ReturnType<typeof createRouter>
