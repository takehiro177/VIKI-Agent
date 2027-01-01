/** Compose generation-scoped session views with durable, independent editor buffers.
 * Turn submission uses the encrypted draft service and durable command ledger.
 * Claude Code's own permissions, transcript reads and all external actions remain server-owned.
 */
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Rest } from "./api";
import type { AccountApis } from "./clients/app/accountApi";
import type { AgentChangesApi } from "./clients/app/agentChangesApi";
import type { CliUpdatesApi } from "./clients/app/cliUpdatesApi";
import type {
  ClaudeAccountView,
  CreateVaultResult,
  ShellApi,
  ShellApiError,
  WorkspaceJson,
} from "./clients/app/shellApi";
import {
  lastAttempts,
  openRuns,
  type RoutineItem,
  type RoutinesApi,
} from "./clients/automation/routinesApi";
import {
  type CardCheckItem,
  type CardLineApi,
  CardLineApiError,
  type CardPublishJson,
} from "./clients/code/cardLineApi";
import type { ChecksApi } from "./clients/code/checksApi";
import { type CodeApi, CodeApiError } from "./clients/code/codeApi";
import type { IssuesApi } from "./clients/code/issuesApi";
import type { OutsideApi } from "./clients/code/outsideApi";
import type { PrActionsApi } from "./clients/code/prActionsApi";
import type { PreviewsApi } from "./clients/code/previewsApi";
import type { PullsApi } from "./clients/code/pullsApi";
import type { ReviewApi } from "./clients/code/reviewApi";
import {
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type WorktreeJson,
} from "./clients/code/rootsApi";
import type { StorageApi } from "./clients/code/storageApi";
import type { SyncApi } from "./clients/code/syncApi";
import type { BetweenChatsApi } from "./clients/conversations/betweenChatsApi";
import type { ChatArchivesApi } from "./clients/conversations/chatArchivesApi";
import type { ContextApi } from "./clients/conversations/contextApi";
import type { ConversationSearchApi } from "./clients/conversations/conversationSearchApi";
import {
  type CommandReceipt,
  type DurableApi,
  DurableApiError,
} from "./clients/conversations/durableApi";
import type { HandoversApi } from "./clients/conversations/handoversApi";
import type { InventoryApi } from "./clients/conversations/inventoryApi";
import type { McpServersApi } from "./clients/conversations/mcpServersApi";
import type { RunsApi } from "./clients/conversations/runsApi";
import type {
  SessionColor,
  SessionMetadata,
  SessionMetadataApi,
  SessionMetadataPatch,
} from "./clients/conversations/sessionMetadataApi";
import type { SessionPrefsApi } from "./clients/conversations/sessionPrefsApi";
import {
  type SessionWindowsApi,
  SessionWindowsError,
} from "./clients/conversations/sessionWindowsApi";
import type { SubagentsApi } from "./clients/conversations/subagentsApi";
import {
  type DecisionLoopApi,
  DecisionLoopApiError,
  type ItemAction,
  type ItemView,
  type LauncherView,
  type PageFacts,
} from "./clients/decisionLoop/types";
import type { AssetsApi } from "./clients/media/assetsApi";
import type { AvatarsApi } from "./clients/media/avatarsApi";
import type { BotLearningApi } from "./clients/messaging/botLearningApi";
import { type BotRow, type BotsApi, BotsApiError } from "./clients/messaging/botsApi";
import type { BotUsageApi } from "./clients/messaging/botUsageApi";
import type { MessagingApi } from "./clients/messaging/messagingApi";
import type { NativeAssetsApi } from "./clients/profiles/nativeAssetsApi";
import type { ProfileApi } from "./clients/profiles/profileApi";
import {
  type PreparedProfilePreview,
  type ProfileLaunchApi,
  ProfileLaunchApiError,
  type ProfileSessionIdentity,
} from "./clients/profiles/profileLaunchApi";
import type { CapturesApi } from "./clients/vaults/capturesApi";
import { type CommandId, commandFor, type Navigation, type View } from "./commands";
import { AgentIcon, ChatMark } from "./components/AgentMark/AgentMark";
import { connectionName, isConnectionModel, runsOn } from "./components/AgentMark/chatModel";
import { createAvatarUrls } from "./components/Avatar/avatarUrls";
import { boundIdentity, createBoundIdentityCache } from "./components/Avatar/boundIdentity";
import { type Identity, IdentityContext } from "./components/Avatar/identity";
import { botAgentOf, botsRunOn, useBotAgents } from "./components/Bots/BotAgent";
import { BotChatBar } from "./components/Bots/BotChatBar";
import { BotFace } from "./components/Bots/BotFace";
import { BotMemoryDialog } from "./components/Bots/BotMemoryDialog";
import type { BotRoutinesProps } from "./components/Bots/BotRoutines";
import { BotsView } from "./components/Bots/BotsView";
import { BotTaskSplit } from "./components/Bots/BotTaskSplit";
import { BotThreadPane } from "./components/Bots/BotThreadWorkspace";
import {
  assigningHues,
  BOT_HUES_KEY,
  BOT_ICONS_KEY,
  type BotHueControls,
  BotHuesContext,
  createBotLookQueue,
  hueAssigner,
  parseBotHues,
  parseBotIcons,
} from "./components/Bots/botHues";
import { BOT_MCP_OFF_KEY, parseBotMcpOff, readBotMcpOff } from "./components/Bots/botMcpOff";
import { botStatus, type TeamLive } from "./components/Bots/botStatus";
import { botTaskLabel, type TaskLabelOf, taskCopies } from "./components/Bots/botTaskLabel";
import { fillStarterTeam } from "./components/Bots/seatBots";
import { ThreadParticipants } from "./components/Bots/ThreadParticipants";
import { botName, type SeatId, teamRoster } from "./components/Bots/team";
import { useTeamReadiness } from "./components/Bots/teamReadiness";
import { BotUsage } from "./components/Bots/usage/BotUsage";
import { CapabilitiesView } from "./components/Capabilities/CapabilitiesView";
import { CaptureInboxRow } from "./components/Captures/CaptureInboxRow";
import { CaptureTriage } from "./components/Captures/CaptureTriage";
import type { TriageChoice } from "./components/Captures/triage";
import {
  AccountControls,
  AccountMessage,
  accountFileMessage,
} from "./components/Cards/AccountSignIn";
import { AgentContinuation } from "./components/Cards/AgentContinuation";
import { BlockedCard } from "./components/Cards/BlockedCard";
import {
  answerTooLong,
  approvalSaveFailed,
  CAPACITY_FAILED,
  PermissionCard,
  QuestionCard,
  REQUEST_OVER,
  UNCERTAIN_RESULT,
} from "./components/Cards/Cards";
import { ErrorCard, RateLimitCard } from "./components/Cards/ErrorCard";
import { SignInStrip } from "./components/Cards/SignInStrip";
import { AgentChip } from "./components/Composer/AgentChip";
import type { ComposerActivity } from "./components/Composer/Composer";
import { commandState, DraftRecovery, excerptRefusal } from "./components/Composer/DraftRecovery";
import { withExcerpt } from "./components/Composer/ExcerptChips";
import { McpServersButton } from "./components/Composer/McpServers";
import { MediaComposer, type MediaComposerProps } from "./components/Composer/MediaComposer";
import {
  accountBlockedReason,
  claudeBlockedReason,
  handOverAgents,
  offersHandOver,
} from "./components/Composer/mention";
import { useModelChoice } from "./components/Composer/modelChoice";
import { NewChatAccount } from "./components/Composer/NewChatAccount";
import { type Held, type PrestartChip, usePrestartChip } from "./components/Composer/prestartChip";
import { ContextMeter } from "./components/Context/ContextMeter";
import { ContextView } from "./components/Context/ContextView";
import { DecisionTab, type RequestedCall } from "./components/Context/DecisionTab";
import { type ChatPlace, ChatPlaceChip } from "./components/Conversation/ChatPlaceChip";
import { Conversation, Reply, type SavedScroll } from "./components/Conversation/Conversation";
import { ConversationHeader } from "./components/Conversation/ConversationHeader";
import { ReplyContexts, renderLiveHandovers } from "./components/Conversation/Handovers";
import { MarkdownParserContext } from "./components/Conversation/markdownParser";
import { cutPromptNotice, RetryReview } from "./components/Conversation/RetryReview";
import { SkillTurnActions } from "./components/Conversation/SkillTurnActions";
import { EmptyState, HistoryNote } from "./components/Conversation/States";
import {
  ArchivePreview,
  ArchiveTools,
  SelectionBar,
} from "./components/ConversationTools/ConversationTools";
import { RevisionSearch } from "./components/ConversationTools/RevisionSearch";
// The component itself fixes the name `DataView`; it shadows the unrelated
// global (a typed-array view constructor this file never uses), as its own module does.
// biome-ignore lint/suspicious/noShadowRestrictedNames: see above
import { DataView } from "./components/Data/DataView";
import { DecisionLoopPage } from "./components/DecisionLoop/DecisionLoopPage";
import { DecisionPage } from "./components/DecisionLoop/DecisionPage";
import { useDecisionChat } from "./components/DecisionLoop/decisionChat";
import { startKey } from "./components/DecisionLoop/ItemCard";
import { LAUNCHER_SIZE, Launcher } from "./components/DecisionLoop/Launcher";
import { LauncherChat } from "./components/DecisionLoop/LauncherChat";
import {
  type LauncherMenuChoice,
  LauncherPanel,
  type ReviewChoice,
} from "./components/DecisionLoop/LauncherPanel";
import { firstRun, pageFacts } from "./components/DecisionLoop/pageFacts";
import { useLauncherPosition } from "./components/DecisionLoop/useLauncherPosition";
import {
  launcherShortcutHint,
  useLauncherShortcuts,
} from "./components/DecisionLoop/useLauncherShortcuts";
import { type PresenceNote, usePresence } from "./components/DecisionLoop/usePresence";
import { createApprovalExecutor } from "./components/Decisions/approvalExecutor";
import { DecisionInbox } from "./components/Decisions/DecisionInbox";
import { DecisionSection, type ProposalRow } from "./components/Decisions/DecisionSection";
import { decisionLine } from "./components/Decisions/decisionQueue";
import { ProposalInspector } from "./components/Decisions/ProposalInspector";
import { QuestionProposalInspector } from "./components/Decisions/QuestionProposalInspector";
import { SkillProposalInspector } from "./components/Decisions/SkillProposalInspector";
import { ConfirmDialog } from "./components/Dialog/ConfirmDialog";
import { HeaderTrail, modeName, type ToolsToggle } from "./components/Header/HeaderTrail";
import { VaultBanner } from "./components/Header/VaultBanner";
import { HelpCenter } from "./components/Help/HelpCenter";
import { Icon } from "./components/Icon/Icon";
import {
  CardCheckRunner,
  type CheckLaunchResult,
  type PublishLaunchResult,
} from "./components/Kanban/CardCheckRunner";
import { CardHealRunner, type HealLaunchResult } from "./components/Kanban/CardHealRunner";
import { CardStartRunner, type StartLaunchResult } from "./components/Kanban/CardStartRunner";
import type { CheckAction } from "./components/Kanban/cardChecks";
import type { HealView, OpsAction, RetryAction } from "./components/Kanban/cardHeals";
import type { CardCopyState, PublishAction } from "./components/Kanban/cardPublishes";
import {
  firstStartMissing,
  type StartAction,
  type StartMessage,
} from "./components/Kanban/cardStarts";
import { type CardTitles, KanbanNeedsCount } from "./components/Kanban/KanbanNeedsCount";
import {
  type CardPublishValues,
  KanbanView,
  type KanbanViewProps,
} from "./components/Kanban/KanbanView";
import { cardDate, mergedCard, readCard } from "./components/Kanban/kanbanBody";
import type { KanbanCard } from "./components/Kanban/kanbanCards";
import {
  checkThreadMessage,
  fixThreadMessage,
  handoffThreadMessage,
  opsThreadMessage,
  resumePlainThreadMessage,
  resumeThreadMessage,
  startPlainThreadMessage,
  startThreadMessage,
  waitOverThreadMessage,
} from "./components/Kanban/kanbanMessage";
import { autoSlugs, type CardCopyFacts } from "./components/Kanban/reviewRoute";
import { holds, type WakeResult } from "./components/Kanban/useCardAnswer";
import { AgentsSection } from "./components/LeftRail/AgentsSection";
import { ArchiveBar } from "./components/LeftRail/ArchiveBar";
import { BotsSection, type ThreadRow } from "./components/LeftRail/BotsSection";
import { HandedOver } from "./components/LeftRail/HandedOver";
import { LeftRail, type RailDestination } from "./components/LeftRail/LeftRail";
import { LiveNow } from "./components/LeftRail/LiveNow";
import { elsewhereMap, rowState } from "./components/LeftRail/rowState";
import { SessionList } from "./components/LeftRail/SessionList";
import { SessionMenu } from "./components/LeftRail/SessionMenu";
import { StateMark } from "./components/LeftRail/StateMark";
import { useRailBots } from "./components/LeftRail/useRailBots";
import { useTestWaits } from "./components/LeftRail/useTestWaits";
import { MessagingView } from "./components/Messaging/MessagingView";
import { FolderPickerProvider } from "./components/Onboarding/FolderPicker";
import { OnboardingView } from "./components/Onboarding/OnboardingView";
import { PathForm } from "./components/Onboarding/PathForm";
import { VaultSwitchBlocked } from "./components/Onboarding/useVaultAction";
import type { DropPayload } from "./components/Panes/paneDrop";
import { type AgentsSectionId, AgentsView } from "./components/Profiles/AgentsView";
import type { BotMcpOffStore } from "./components/Profiles/BotMcpServers";
import {
  type ConnectionLabel,
  modelLabel,
  useConnectionLabels,
} from "./components/Profiles/modelLabel";
import { NativeAssets } from "./components/Profiles/NativeAssets";
import { ProfileSessionReview } from "./components/Profiles/ProfileSessionReview";
import { ProfilesView } from "./components/Profiles/ProfilesView";
import { type RunningRow, RunningWork } from "./components/Profiles/RunningWork";
import { ToolsInventory } from "./components/Profiles/ToolsInventory";
import { AddProjectDialog } from "./components/Projects/AddProjectDialog";
import {
  DraftProject,
  draftProjectMatches,
  useDraftProjects,
} from "./components/Projects/DraftProject";
import { ProjectPage } from "./components/Projects/ProjectPage";
import { ProjectSettings } from "./components/Projects/ProjectSettings";
import {
  type ProjectActionTarget,
  type ProjectsPageTools,
  type ProjectsSelection,
  ProjectsView,
} from "./components/Projects/ProjectsView";
import { PROOF_COMMANDS, proofPolicies } from "./components/Projects/ProofCommand";
import { StageMark } from "./components/Projects/StageMark";
import { StoragePanel, type StorageRowName } from "./components/Projects/StoragePanel";
import { WorktreeChip } from "./components/Projects/WorktreeChip";
import { baseBranch } from "./components/Projects/WorktreeFacts";
import { WorktreePage } from "./components/Projects/WorktreePage";
import { doneRefusalText, outcomeWords, refusalText } from "./components/Projects/WorktreeTable";
import { RecoveryView } from "./components/Recovery/RecoveryView";
import { AgentRuns } from "./components/RightRail/AgentRuns";
import { BetweenChats } from "./components/RightRail/BetweenChats";
import { BotHome } from "./components/RightRail/BotHome";
import { BotWork } from "./components/RightRail/BotWork";
import { BotWrittenFiles } from "./components/RightRail/BotWrittenFiles";
import { BranchTree, TREE_FOLD } from "./components/RightRail/BranchTree";
import { cardWorktrees } from "./components/RightRail/botHomeWork";
import { ChatHome, OUTLINE_FOLD } from "./components/RightRail/ChatHome";
import { ConnectorsTab } from "./components/RightRail/ConnectorsTab";
import { Explorer, type ProjectViewData, type WorktreeLine } from "./components/RightRail/Explorer";
import { heldWorktrees } from "./components/RightRail/explorerSources";
import { FilesTab } from "./components/RightRail/FilesTab";
import { HomeTab } from "./components/RightRail/HomeTab";
import { NeedsMark } from "./components/RightRail/NeedsMark";
import { NeedsYou, proposalLine } from "./components/RightRail/NeedsYou";
import { useProposalAttention } from "./components/RightRail/proposalAttention";
import { RailSection } from "./components/RightRail/RailSection";
import { UpNextSection } from "./components/RightRail/RailSections";
import { type RailTabId, RailTabs } from "./components/RightRail/RailTabs";
import { RightRail } from "./components/RightRail/RightRail";
import { useRunStops } from "./components/RightRail/RunStop";
import { railSubject } from "./components/RightRail/railSubject";
import { useRunRequests } from "./components/RightRail/runRequests";
import {
  chatCheckouts,
  SHARED_FOLD,
  SharedProjects,
  sharedCheckouts,
  WorkCheckoutPicker,
} from "./components/RightRail/SharedProjects";
import { SkillActivity } from "./components/RightRail/SkillActivity";
import {
  readVaultSkills,
  SkillsSummary,
  VaultSkillReferences,
} from "./components/RightRail/SkillsSummary";
import { NOTES_FOLD, VaultChanges } from "./components/RightRail/VaultChanges";
import { VaultWork } from "./components/RightRail/VaultWork";
import { WorkBranch } from "./components/RightRail/WorkBranch";
import { MainCheckoutPull, WorkPullRequest } from "./components/RightRail/WorkPullRequest";
import { WorkTab } from "./components/RightRail/WorkTab";
import { RoutinesRail } from "./components/Routines/RoutinesRail";
import { RoutinesView } from "./components/Routines/RoutinesView";
import { SearchPalette } from "./components/Search/SearchPalette";
import { MissingSessions } from "./components/Sessions/MissingSessions";
import { SessionRenameDialog } from "./components/Sessions/SessionRenameDialog";
import {
  SessionTabs,
  type SessionTabsProps,
  type TabMenuItem,
  useSessionMetadata,
} from "./components/Sessions/Sessions";
import { AppearancePage } from "./components/Settings/AppearancePage";
import {
  type AppearanceValues,
  appearanceFromSettings,
  applyAppearance,
  usePrefersLight,
} from "./components/Settings/appearance";
import { BotsPage } from "./components/Settings/BotsPage";
import { accountPicking, extraAccounts, offersPick } from "./components/Settings/claudeAccounts";
import { DiagnosticsPage } from "./components/Settings/DiagnosticsPage";
import { PersonaPage } from "./components/Settings/PersonaPage";
import { PolicyPanel } from "./components/Settings/PolicyPanel";
import { ProvidersPage } from "./components/Settings/ProvidersPage";
import { ReviewPanel } from "./components/Settings/ReviewPanel";
import { SettingsView } from "./components/Settings/SettingsView";
import { starterReview } from "./components/Settings/starterHandoff";
import { VaultPage } from "./components/Settings/VaultPage";
import { vaultAutoOn } from "./components/Settings/vaultAuto";
import { AgentChanges } from "./components/Shell/AgentChanges";
import { ChatOnlyBanner } from "./components/Shell/ChatOnlyBanner";
import { ReadinessBanner } from "./components/Shell/ReadinessBanner";
import { ReconnectBanner } from "./components/Shell/ReconnectBanner";
import { Shell, type ShellPanes } from "./components/Shell/Shell";
import { StaleWindow } from "./components/Shell/StaleWindow";
import { useLayoutMode } from "./components/Shell/useLayoutMode";
import { VaultUpdateNotice } from "./components/Shell/VaultUpdateNotice";
import { ChatSources } from "./components/Sources/ChatSources";
import { usePublishSources } from "./components/Sources/publishSources";
import type { NoteDraft } from "./components/Sources/saveAsNote";
import { useSourcesEnv } from "./components/Sources/sourcesEnv";
import { GitChip } from "./components/StatusBar/GitChip";
import { notReadyNotice } from "./components/StatusBar/notReady";
import { PlanLimitMeter } from "./components/StatusBar/PlanLimitMeter";
import { StatusBar } from "./components/StatusBar/StatusBar";
import { isAppChord } from "./components/Terminals/appKeys";
import { NewTerminalMenu } from "./components/Terminals/NewTerminalMenu";
import type { RunInPlace } from "./components/Terminals/RunInMenu";
import { TerminalPane } from "./components/Terminals/TerminalPane";
import { TerminalScreens } from "./components/Terminals/TerminalScreens";
import { type LiveSessionSummary, SessionLimitToast } from "./components/Toast/SessionLimitToast";
import { AppMenu } from "./components/TopBar/AppMenu";
import { HelpMenu } from "./components/TopBar/HelpMenu";
import { TopBar } from "./components/TopBar/TopBar";
import {
  VaultBrowser,
  type VaultNavigationHandle,
  type VaultNavigationSnapshot,
} from "./components/VaultBrowser/VaultBrowser";
import { VaultNoteTab } from "./components/VaultBrowser/VaultNoteTab";
import { CodePreview } from "./components/Workbench/CodePreview";
import {
  type CodeOpenRequest,
  type CodeQuote,
  codeFolderKey,
} from "./components/Workbench/CodeSidebar";
import { FilePalette, isFileFinderKey } from "./components/Workbench/FilePalette";
import type { PullChatTarget, ReviewPulls } from "./components/Workbench/PullRequest";
import {
  quoteTurn,
  type ReadOnlyConversationArchive,
  selectedArchive,
} from "./context/conversationTools";
import { t, tf } from "./i18n/t";
import { isMac, platformKind } from "./platform";
import type { SessionRow } from "./protocol";
import type { SessionHandoff } from "./sessionHandoff";
import { type AgentAccount, useAgentAccount } from "./state/agentAccount";
import { limitedUntil } from "./state/agentLimit";
import { createAnswerDrafts } from "./state/answerDrafts";
import { type AnswerOutcome, createApprovalStore } from "./state/approvals";
import { shellRows } from "./state/backgroundShells";
import { startTaskThreads, type TaskThreadDeps } from "./state/botTasks";
import {
  createBotThreadStore,
  displayThreadTurn,
  hasUnsent,
  type TeamThread,
  threadDisplayOrder,
  threadMembers,
  threadOptions,
} from "./state/botThreads";
import {
  BOTS_FOLD,
  botFoldKey,
  botTree,
  CHATS_FOLD,
  foldOpen,
  olderFoldKey,
} from "./state/botTree";
import { branchTree } from "./state/branchTree";
import { listingNote } from "./state/catalog";
import type { AccountAgent, AgentMode } from "./state/chatAgents";
import {
  ACCOUNT_AGENTS,
  accountChoices,
  agentLabel,
  CHAT_AGENTS,
  CHAT_CAPABILITIES,
  type ChatAgent,
  type ContinuationPlace,
  codexModelOption,
  continuationPlace,
  defaultChatAgent,
  hasOwnAccount,
  runsProfile,
  sessionAgent,
  useAgentDrafts,
  viewAgent,
} from "./state/chatAgents";
import {
  confirmMode,
  reportedMode,
  type SwitchDraft,
  switchBlocked,
  useChatSwitch,
} from "./state/chatSwitch";
import { editorOwner, getBuffer, useCodeBuffers } from "./state/codeBuffers";
import { applyHistoryAnchorPage } from "./state/conversationSearch";
import { useDecisionLauncher } from "./state/decisionLoop";
import { type Covered, lastMessage, queueRows, requestId } from "./state/decisionQueue";
import { canAnswerFromSummary, collectDecisions, type NativeDecision } from "./state/decisions";
import {
  type DecisionsApi,
  isActionProposalItem,
  isChangeProposalItem,
  isQuestionProposalItem,
} from "./state/decisionsApi";
import {
  createEditorStore,
  type DispatchRefusalCode,
  draftFits,
  type EditorEntry,
} from "./state/editors";
import type { ExcerptApi, VaultExcerptPart } from "./state/excerptApi";
import { chatMarks, type GitLetter, vaultLetters } from "./state/explorerTree";
import {
  type ExplorerChoice,
  explorerChoice,
  explorerViews,
  rememberChoice,
  type ViewInput,
} from "./state/explorerViews";
import * as forkDrafts from "./state/forkDrafts";
import { observeGit } from "./state/git";
import { askingChats, handedFacts, placeHandedOver, withHandedOver } from "./state/handedOver";
import {
  createHandoversStore,
  handoverBlocks,
  isOpenEntry,
  movedRecords,
  NO_RECORDS,
  useHandoverSync,
} from "./state/handovers";
import {
  createLauncherItems,
  type LauncherItemsStore,
  type LauncherNotice,
} from "./state/launcherItems";
import { liveSessionIds, maxLiveFrom } from "./state/live";
import {
  chatRowKey,
  chatState,
  handoverWait,
  type LiveNowLookups,
  type LiveNowPlaces,
  type LiveNowRow,
  type LiveNowSession,
  type LiveNowState,
  type LiveNowWho,
  liveNowOf,
  type Pin,
  placeLiveNow,
} from "./state/liveNow";
import { createModePicks } from "./state/modePicks";
import {
  commitBack,
  type NavigationContext,
  type NavigationHistory,
  peekBack,
  recordTransition,
} from "./state/navigation";
import { needsYou, type ProposalNeed, threadNeedsAnswer } from "./state/needsYou";
import { outgoingOf, stillOutgoing, useOutgoing } from "./state/outgoing";
import {
  clearActive,
  closeTab,
  FILE_PANE_MIN,
  focusedGroup,
  focusGroup,
  freeFileId,
  groupOf,
  isChatTab,
  isTerminalTab,
  isThreadTab,
  keepTab,
  kindOf,
  MAX_PANES,
  MAX_TABS,
  moveTab,
  type OpenIntent,
  openFileTab,
  openTab,
  openTerminal,
  openThread,
  PANE_MIN,
  type PaneGroup,
  type PaneLayout,
  groups as paneGroups,
  pinTab,
  rebindTerminal,
  replaceChatTab,
  resize as resizePane,
  retainTabs,
  splitFile,
  terminalOf,
  terminalTabOf,
  threadOf,
  threadTabOf,
  type Zone,
} from "./state/panes";
import type { PrimaryAction } from "./state/primaryAction";
import {
  actionLabel,
  arrowWords,
  type ChatActivity,
  chatProjectRow,
  cleanUpBody,
  createProjectsStore,
  keptReasonText,
  mergeOf,
  type ProjectRow,
  type ProjectsSnapshot,
  projectRows,
  removeBody,
  stageLabel,
} from "./state/projects";
import { useDocumentVisible, usePullRefresh } from "./state/pullRefresh";
import { pullSummary } from "./state/pullSummary";
import { createRestStore } from "./state/rest";
import { browserNotifier, useRoutineNotifications } from "./state/routineNotifications";
import { createRoutinesStore, type RoutinesSnapshot } from "./state/routines";
import { rowAgents } from "./state/rowAgents";
import {
  groupSessions,
  hereNowLabel,
  isNewerCli,
  menuCommands,
  rosterRunning,
  runningAgents,
  timeLabel,
  titleIsPrompt,
} from "./state/rows";
import { groupRuns, runKey } from "./state/runGroups";
import { useCardArrivals, useRunNotifications } from "./state/runNotifications";
import { rememberSent } from "./state/sentExcerpts";
import {
  isArchiveOnly,
  missingRecords,
  sessionLabel as nativeSessionLabel,
  organizedSessions,
  promptTitle,
  taskTitle,
} from "./state/sessionOrganization";
import {
  codeFolderOf,
  folderLabel,
  noteRoot,
  noteWorktree,
  refreshRoots,
  useRoots,
  workTreeOf,
} from "./state/sessionRoots";
import { shareable, sharedIds } from "./state/sharedProjects";
import { createShellStore, type ReadStatus, vaultSurfaces } from "./state/shell";
import type { SkillProposalsApi } from "./state/skillProposalsApi";
import { chatDigest } from "./state/sources";
import type { GitOperation } from "./state/stage";
import { remainingTasks, taskRoom } from "./state/taskSplit";
import { useTerminalNotices } from "./state/terminalNotices";
import type { TerminalRow } from "./state/terminalProtocol";
import type { TerminalStreams } from "./state/terminalStreams";
import type { StartTerminalResult, Terminals, TerminalsSnapshot } from "./state/terminals";
import {
  folderCaption,
  readLast,
  refusalWords,
  rememberLast,
  runInDefault,
  staleTerminalTabs,
  terminalFolder,
  terminalLiveRows,
  terminalTabMark,
} from "./state/terminalTabs";
import { useTreeRefresh } from "./state/treeRefresh";
import { turnCues } from "./state/turnCues";
import { terminalAtWork, unsavedWork } from "./state/unload";
import { confirmLeaveUnsaved, useHasUnsavedWork } from "./state/unsavedWork";
import { useChatParts } from "./state/useChatParts";
import { LAYOUT_SETTING, usePanes } from "./state/usePanes";
import type { VaultApi } from "./state/vaultApi";
import type { VaultKnowledgeApi } from "./state/vaultKnowledgeApi";
import type { VaultOpsApi } from "./state/vaultOpsApi";
import { vaultChangeState, vaultRows } from "./state/vaultRows";
import { seenOf, useVaultUpdates } from "./state/vaultUpdates";
import {
  type Card,
  presence,
  promptCut,
  type RoutingBlock,
  rejoinPrompt,
  type SessionView,
  type Turn,
  turnStartedAt,
} from "./state/view";
import { useSnapshot, type Viki } from "./state/viki";
import { type CardNeed, waitingRows } from "./state/waitingRows";
import { workWhy } from "./state/workWhy";
import type { Attachment } from "./turnInput";
import { DictationContext } from "./voice/dictationContext";
import { HandsFreeNotice, HandsFreeStrip, VoiceControl } from "./voice/HandsFreeControls";
import { HANDS_FREE_OFF } from "./voice/handsFree";
import { useHandsFree } from "./voice/useHandsFree";
import { useReadAloudSettings } from "./voice/useReadAloudSettings";
import { sentWords } from "./voice/voiceRecall";
import "./styles/app.css";

/** Caps how many missing-record ids this app ever inspects for a profile draft in one page
 * load: reading every missing record's launch would scale with however many labels this app
 * happens to still hold. */
const MAX_MISSING_INSPECT = 8;

/** Caps how many archive-only missing records (`isArchiveOnly`: nothing but the Archive mark)
 * this app inspects, and deletes on a 404 `not_found`, in one page load. A budget of their own,
 * so they never take a labelled record's inspect; larger, because such a label is cleared
 * rather than listed, and Claude Code removing old transcripts can leave many at once; still
 * bounded, because each one costs an inspect and a DELETE, sent one at a time. One past it stays
 * listed until a later page load. */
const MAX_ARCHIVE_ONLY_CLEARS = 64;

/** Match the encrypted draft service's UTF-8 body limit before starting a target. */
const TOO_LONG_NOTE =
  "Too large to send (up to 1 MiB per message). The text stays in the message box";

/** A failed pre-start save keeps the user's picks and text for an explicit retry. */
const PREFS_NOT_SAVED =
  "Couldn't save this chat's settings. Check the account, model and effort, then send again.";

/** viki.ts's own storage key, not exported there: mirrored here (not imported) because
 * clearing it is App.tsx's job — a per-launch token the server just refused must not survive
 * to be replayed by the next reload — while writing it is viki.ts's (readToken). */
const TOKEN_STORAGE_KEY = "viki.token";
/** Which session this window was looking at, so a reload comes back to it. */
const SELECTED_STORAGE_KEY = "viki.selected";
/** Which view, settings page and data panel this window was on, so a reload lands there. */
const VIEW_STORAGE_KEY = "viki.view";
const BOT_STORAGE_KEY = "viki.bot";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CHAT_NAVIGATION: Navigation = {
  view: "chat",
  page: "general",
  panel: "locations",
  onboardingMode: "choose",
};

const SETTINGS_PAGES = [
  "general",
  "appearance",
  "chat",
  "providers",
  "workspaces",
  "bots",
  "persona",
  "privacy",
  "diagnostics",
];
const DATA_PANELS = ["locations", "export", "import", "reset"];

/** What App reads in place of the routines store when it has no routines client. */
const NO_ROUTINES: RoutinesSnapshot = { status: "idle", items: [], scheduler: null, error: null };
const noRoutinesStore = { subscribe: () => () => {}, getSnapshot: () => NO_ROUTINES };

const NO_TERMINALS: TerminalsSnapshot = {
  ready: false,
  supported: false,
  windowsBuild: null,
  rows: [],
};
const noTerminalsStore = { subscribe: () => () => {}, getSnapshot: () => NO_TERMINALS };

/** What App reads in place of the Projects store when it has no roots client. */
const NO_PROJECTS: ProjectsSnapshot = { status: "idle", pending: [], decisions: new Map() };
const noProjectsStore = { subscribe: () => () => {}, getSnapshot: () => NO_PROJECTS };

function fixConflictsDraft(conflicts: number, operation: GitOperation | null): string {
  if (conflicts > 0 && (operation === null || operation === "merge"))
    return conflicts === 1
      ? t("projects.fix.draft_one")
      : tf("projects.fix.draft", { n: conflicts });
  if (conflicts > 0 && operation === "rebase")
    return conflicts === 1
      ? t("projects.fix.draft_rebase_one")
      : tf("projects.fix.draft_rebase", { n: conflicts });
  return tf("projects.fix.draft_operation", {
    operation: (operation ?? "merge").replace("_", "-"),
  });
}

/** The card-line refusals that say the Bot's profile can't start a chat until it is repaired. */
const CARD_LAUNCH_CODES = [
  "provider_unavailable",
  "models_unread",
  "model_unlisted",
  "launch_blocked",
];

/** The card-line refusals an automatic start (and a heal) waits out: they clear by themselves or
 * once the owner frees worktrees, the Bot's profile can't start a chat yet, or a card read failed
 * (`vault_unavailable`). */
const CARD_START_WAITS = [
  "card_held",
  "card_busy",
  "tasks_full",
  "unavailable",
  "overloaded",
  "card_cleaning",
  "limit",
  "folder_busy",
  ...CARD_LAUNCH_CODES,
  "vault_unavailable",
];

/** What the heal runner reads from a refused or lost retry or Ops delivery:
 * `held` for `auto_held`, `auto_full`, `ops_busy` and `ops_capped`, which every card of that kind
 * would get; `unready` for `CARD_LAUNCH_CODES`, asked again like `busy` but left to the owner
 * meanwhile; `busy` (the session is kept) for `retry_early`, the other `CARD_START_WAITS` and a
 * lost answer, any error that is not the client's own; `used` for `retry_used` and `ops_given`; `spent` for
 * `auto_budget`; `unapproved` for a first Start still waiting on the owner;
 * `stopped` for `owner_stopped`; `failed` for `no_thread` (the claim landed but no
 * thread started); `refused` for every other code. */
function healAnswer(error: unknown): HealLaunchResult {
  if (!(error instanceof CardLineApiError)) return "busy";
  const { code } = error;
  if (code === "no_thread") return "failed";
  if (["auto_held", "auto_full", "ops_busy", "ops_capped"].includes(code)) return "held";
  if (CARD_LAUNCH_CODES.includes(code)) return "unready";
  if (code === "retry_used" || code === "ops_given") return "used";
  if (code === "auto_budget") return "spent";
  if (code === "auto_unapproved") return "unapproved";
  if (code === "owner_stopped") return "stopped";
  return code === "retry_early" || CARD_START_WAITS.includes(code) ? "busy" : "refused";
}

/** What Clean up or Remove from list did: removed, or archived with its branch kept. */
function doneText(decision: DecisionJson): string {
  return t(decision.action === "remove" ? "projects.done.removed" : "projects.done.archived");
}

/** The remembered navigation, field by field. A stored `recovery` or `onboarding` reads as the
 * chat: recovery is decided by this launch's capabilities and never by a previous tab, and the
 * onboarding view is entered once per launch by its own rule. Any other view
 * comes back only when it is in `restorable`, the views this window can render. */
function storedNavigation(restorable: readonly View[]): Navigation {
  let raw: unknown;
  try {
    const text = window.sessionStorage.getItem(VIEW_STORAGE_KEY);
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return CHAT_NAVIGATION; // storage refused, or a value another build wrote: start at the chat
  }
  if (raw === null || typeof raw !== "object") return CHAT_NAVIGATION;
  const stored = raw as Record<string, unknown>;
  return {
    view: restorable.includes(stored.view as View) ? (stored.view as View) : "chat",
    page:
      typeof stored.page === "string" && SETTINGS_PAGES.includes(stored.page)
        ? (stored.page as Navigation["page"])
        : CHAT_NAVIGATION.page,
    panel:
      typeof stored.panel === "string" && DATA_PANELS.includes(stored.panel)
        ? (stored.panel as Navigation["panel"])
        : CHAT_NAVIGATION.panel,
    onboardingMode: CHAT_NAVIGATION.onboardingMode,
  };
}

/** A callback ref for a heading App renders itself: being module-level it keeps one identity,
 * so React calls it when the element mounts (entering the view) and not on every render. */
function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}

/** True for a keydown target that takes typed text: an input, a textarea or a contenteditable
 * element. macOS Option+N is skipped there so its dead key (ñ, ã, õ) still reaches the
 * field instead of opening a session. A terminal's screen is not one (`isTerminalTarget`): its
 * hidden textarea only carries keys to the terminal, which lets the app's chords through. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || isTerminalTarget(target)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
}

/** A turn's export checkbox is an input, but Escape there leaves selection mode. */
function isTurnSelectBox(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.classList.contains("turn-select-box");
}

/** True for xterm's hidden textarea: the keydown target while a terminal's screen has the keyboard. */
function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.classList.contains("xterm-helper-textarea");
}

function rememberNavigation(nav: Navigation): void {
  try {
    window.sessionStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify(nav));
  } catch {
    // the app is not worth failing over a remembered view
  }
}

function storedSelection(): string | null {
  try {
    return window.sessionStorage.getItem(SELECTED_STORAGE_KEY);
  } catch {
    return null; // storage refused (private mode, quota): nothing to restore, not an error
  }
}

function rememberSelection(sessionId: string | null): void {
  try {
    if (sessionId === null) window.sessionStorage.removeItem(SELECTED_STORAGE_KEY);
    else window.sessionStorage.setItem(SELECTED_STORAGE_KEY, sessionId);
  } catch {
    // the app is not worth failing over a remembered selection
  }
}

function storedBot(): string | null {
  try {
    const value = window.sessionStorage.getItem(BOT_STORAGE_KEY);
    return value !== null && UUID.test(value) ? value : null;
  } catch {
    return null;
  }
}

export interface AppProps {
  /** Startup progress until the first usable screen or an actionable error. */
  onLaunchChange?: (message: string | null) => void;
  /** The first settings read has applied the user's motion preference and zoom. */
  onLaunchAppearance?: () => void;
  sessionHandoff?: SessionHandoff;
  sessionWindowsApi?: SessionWindowsApi;
  profileLaunchApi?: ProfileLaunchApi;
  /** A chat's model and effort before its process runs: the chip's read, and a new chat's pick
   * written before its first start. Without it the chip shows only once a session has started. */
  sessionPrefsApi?: SessionPrefsApi;
  profileApi?: ProfileApi;
  nativeAssetsApi?: NativeAssetsApi;
  inventoryApi?: InventoryApi;
  /** Optional folder-scoped controls for Claude Code. Agents can report tools through inventoryApi. */
  mcpServersApi?: McpServersApi;
  /** A subagent run's own transcript: the run list's Peek and its rows' time and tokens. Without
   * it the rows render with no Peek and no reads. */
  subagentsApi?: SubagentsApi;
  /** Per-chat open tool-permission requests, and stopping a run (src/viki_agent/conversations/runs_api.py). Without it the run
   * list's rows and Peek show no Stop, and a card is attributed to a run only by matching agent
   * type rather than by the request's own run id. */
  runsApi?: RunsApi;
  handoversApi?: HandoversApi;
  vaultApi?: VaultApi;
  /** Bot memory the app keeps in its own data folder for a Bot whose vault is not ordinary. */
  appMemoryApi?: Pick<VaultApi, "entries" | "note" | "metadata">;
  /** The note operations and recovery, offered only where Save is. */
  vaultOpsApi?: VaultOpsApi;
  /** Memory, keep-in-vault and backup; Data passes it on to every platform. */
  vaultKnowledgeApi?: VaultKnowledgeApi;
  /** 00-inbox captures: the triage dialog the inbox tile opens, and VIKI's suggested
   * destinations. Without it the tile opens the Vault browser at 00-inbox instead. */
  capturesApi?: CapturesApi;
  assets?: AssetsApi;
  avatars?: AvatarsApi;
  organization?: SessionMetadataApi;
  archives?: ChatArchivesApi;
  conversationSearch?: ConversationSearchApi;
  /** The proposal half of the decision inbox: its section and inspector. Without it the inbox
   * holds native cards only, as it did before. */
  decisions?: DecisionsApi;
  /** Make this a skill/Propose this skill on a finished reply, and the skill proposal inspector
   * in the inbox. Renders only together with `decisions`. */
  skillProposals?: SkillProposalsApi;
  /** Vault excerpts: the chips above the composer, the citations in a sent turn, and the Vault
   * view's Attach excerpt. Without it none of the three renders. */
  excerpts?: ExcerptApi;
  /** Routines: the live tab, its view and the rail section. Without it the rail keeps the
   * `/api/rails` rows the frozen suites render. */
  routinesApi?: RoutinesApi;
  /** The window's terminals (its own shell, or a listed CLI agent, in a trusted code folder):
   * the live list behind the terminal tabs and the ways into them. Without both this and
   * `terminalStreams` no way into a terminal is drawn and a restored terminal tab is dropped. */
  terminals?: Terminals;
  /** Terminals' output streaming and its input/resize, over the same socket `terminals`
   * subscribes on. */
  terminalStreams?: TerminalStreams;
  /** Code folders' files: a chat's folder in the right sidebar's Files tab, a project's Files tab
   * and quoting a line into the draft. With `rootsApi` it gives the window its Projects view. */
  codeApi?: CodeApi;
  /** Sessions in code folders and their worktrees: the Projects view, its chats and the folder
   * labels on the rail, the tabs and the header. Without it none of them shows. */
  rootsApi?: RootsApi;
  /** Worktrees Git holds outside VIKI Agent, listed on a project's Worktrees tab. */
  outsideApi?: OutsideApi;
  /** A worktree's changes on its page. Without it a worktree's page is not drawn. */
  reviewApi?: ReviewApi;
  /** Git health on every worktree row and page, Update from base, Pull, Sync, Abort merge, and New
   * worktree's fetch of the base. Without it rows show no git facts and New worktree starts from
   * the current checkout. */
  syncApi?: SyncApi;
  checksApi?: ChecksApi;
  /** A project's GitHub issues. Without it a project's page has no Issues tab. */
  issuesApi?: IssuesApi;
  /** A worktree branch's GitHub pull request in Review's push panel, and its Send to chat; the
   * Projects rows' pull requests, one read per project. */
  pullsApi?: PullsApi;
  /** A worktree page's Publish draft PR, Open draft PR, Mark ready and Merge. Without it those
   * have no button. */
  prActionsApi?: PrActionsApi;
  /** A Kanban code card's Start, Publish and release (the card line). Without it Kanban offers
   * none of them. */
  cardLineApi?: CardLineApi;
  previewsApi?: PreviewsApi;
  /** The work home's sizes and Reclaim build output: the Projects header's Storage panel. Without
   * it the panel's button is not shown. */
  storageApi?: StorageApi;
  /** Opens Claude Code's sign-in console from a not-signed-in card; without it, or
   * off Windows, the card's own words are all. */
  accountApis?: AccountApis;
  /** Settings > Providers' Update all card; without it the page has none. */
  cliUpdatesApi?: CliUpdatesApi;
  /** Pending settings/routine changes a chat's agent CLI asked the window to make: the Apply
   * card right after the readiness banner. Without it nothing renders there. */
  agentChangesApi?: AgentChangesApi;
  /** The context report client: the status bar's context meter and the Context & loadout page.
   * Without it neither renders. */
  contextApi?: ContextApi;
  /** The plan-limit reading client: the status bar's plan meter. Without it the meter is
   * absent. */
  /** The Decision page and its left-rail destination. Without it neither shows. */
  decisionApi?: DecisionLoopApi;
  /** The optional Mattermost bot's launch status and the user's stop request. */
  messagingApi?: MessagingApi;
  /** Named Bots and their existing profile conversations and routines. */
  botsApi?: BotsApi;
  /** The Bot usage dashboard: token/cost summaries and per-session traces. Without it the Bots
   * page's "Usage" section and nav button are absent. */
  botUsageApi?: BotUsageApi;
  /** A Bot's reflect and dream runs and the proposals waiting for the owner. Without it the Bot
   * page shows no Learning card. */
  botLearningApi?: BotLearningApi;
  /** The read-only client for what recent chats received from other Claude Code sessions. Without
   * it the right rail's Between chats fold is absent. */
  betweenChatsApi?: BetweenChatsApi;
  viki: Viki;
  rest: Rest;
  durable: DurableApi;
  /** The shell's own client. Optional: without it the app is exactly the base app — no
   * capabilities, no settings, every command the shell always offered still enabled — which is
   * what the frozen `<App viki rest durable />` suites render. */
  shell?: ShellApi;
}

/** The live report can arrive before the session subscription accepts controls. */
function runningStatus(view: SessionView | undefined): RunningRow["status"] {
  if (view?.openRefused) return "unavailable";
  if (!view?.synced) return "syncing";
  if (presence(view) !== "idle") return "busy";
  return (view.background ?? 0) > 0 ? "working" : "idle";
}

/** Running work's `since`: the first NON-HISTORY user turn's own timestamp, never a clock App
 * reads itself — session.started carries no time, so a session with no turn yet has nothing to
 * show. History turns are skipped: their `at` is the transcript's own old timestamp, copied in
 * by applyHistoryPage (state/sessionReducer.ts), not when this process's session went live —
 * that is exactly the server's own `since` semantics (SessionActor.since, session.py), just not
 * one the protocol carries yet. */
function firstUserAt(view: SessionView): string {
  for (const turn of view.turns) {
    if (turn.history) continue;
    if (turn.user) return turn.user.at;
  }
  return "";
}

/** The mark a shared thread shows, on its Bots-section row and on its tab (the one function both
 * read): needs while one of its members has a question open or the thread waits for its owner (the
 * paused states the Needs you list shows as rows), working while its relay runs, else none. */
function threadStateOf(
  thread: TeamThread,
  sessions: Readonly<Record<string, SessionView>>,
): LiveNowState | null {
  if (thread.members.some((member) => member.sessionId && sessions[member.sessionId]?.cards.length))
    return "needs";
  if (threadNeedsAnswer(thread)) return "needs";
  return thread.phase === "running" ? "working" : null;
}

/** When a thread last had a message, for its row's age; null before its first message. */
function threadActiveAt(thread: TeamThread): string | null {
  let latest: string | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const message of thread.messages) {
    const time = Date.parse(message.at);
    if (Number.isFinite(time) && time > latestTime) {
      latest = message.at;
      latestTime = time;
    }
  }
  return latest;
}

/** Running work's `inspect` without a `profileLaunchApi`: answers exactly what a real 404 would,
 * so every row stays an ordinary (non-profile) one instead of RunningWork treating a missing
 * client as some other failure. */
function inspectNever(): Promise<PreparedProfilePreview> {
  return Promise.reject(new ProfileLaunchApiError(404, "not_found"));
}

/** `BotsApi.files` is optional; narrowing the client itself (not a fresh wrapper object) keeps the
 * "Written by" section's read effect from re-running on every render. */
function hasBotFiles(api: BotsApi | undefined): api is BotsApi & Required<Pick<BotsApi, "files">> {
  return api?.files !== undefined;
}

/** `make()`'s value, kept while `key` stays the same: App builds the Explorer's view data on every
 * streamed token from values that are new each render (`projectGroups`), and the Explorer's memoised
 * bodies re-render only when the object they get is a new one. */
function useKeyed<T>(key: string, make: () => T): T {
  const kept = useRef<{ key: string; value: T } | null>(null);
  if (kept.current === null || kept.current.key !== key) kept.current = { key, value: make() };
  return kept.current.value;
}

/** Stands in for the code client in a window without one: no chat or project view exists then, and
 * only those two views read through it. */
const NO_CODE_API = {} as CodeApi;
const NO_LETTERS: ReadonlyMap<string, GitLetter> = new Map();

/** The history note's copy for each error code; any other code (too_large) gets the generic
 * sentence. */
function historyErrorCopy(
  code: NonNullable<SessionView["historyError"]>,
  agent: ChatAgent,
): string {
  switch (code) {
    case "busy":
      return "Loading past conversations is busy right now. Try again in a moment.";
    case "transcript_missing":
      return CHAT_CAPABILITIES[agent].appRecord
        ? "Can't find this chat's record. It may have been deleted or moved."
        : `Can't find the conversation record. ${agentLabel(agent)} may have deleted it or moved it.`;
    case "tail_budget":
      return "Older conversations can't be shown because the record is too large.";
    case "unavailable":
      return "Couldn't load past conversations. Select Try again.";
    default:
      return "Couldn't load past conversations.";
  }
}

/** What the history note says about tool steps the server left out, or null when none were. The
 * note sits above the transcript, so it says "this reply" only for the reply right under it. */
function omittedStepsCopy(turns: SessionView["turns"]): string | null {
  const steps = turns.reduce((sum, turn) => sum + (turn.omittedSteps ?? 0), 0);
  if (steps === 0) return null;
  const where = turns[0]?.omittedSteps === steps ? "in this reply" : "in a reply below";
  const replies = turns.filter((turn) => turn.omittedSteps).length;
  return `${steps} older ${steps === 1 ? "step" : "steps"} ${
    replies > 1 ? "in replies below" : where
  } ${steps === 1 ? "isn't" : "aren't"} shown.`;
}

/** The draft is safe either way, so say that first, then why the send did not happen, then
 * the one thing to do about it. Never names a control by its label. */
function dispatchRefusalCopy(code: DispatchRefusalCode): string {
  switch (code) {
    case "turn_running":
      return "Can't send while a reply is in progress. Stop it or wait for it to finish, then send.";
    case "closed":
      return "Can't send because this conversation is closed.";
    case "stale_generation":
      return "Can't send because the conversation was updated. Send again.";
    case "unsupported_attachment":
      return "Can't send because the attached image doesn't meet the size or format requirements. Remove the attachment, or replace it with an image that meets them.";
    case "attachment_unavailable":
      return "Can't send because the attached image is no longer on this PC. Remove the attachment, or replace the image.";
    case "capacity":
      return t("shell.send_history_full");
  }
}

/** MediaComposer's `blockedReason`, checked in this order: an unconfirmed prior send outranks a
 * conflict, which outranks an in-flight one. `submitDisabled` disables the button for the same
 * three conditions as one unordered check, so it is not this precedence: while a send's POST is
 * out, `pendingCommand` and `submitting` are both set, and this order is what decides that the
 * confirm-first sentence shows rather than Sending…, which shows only during the draft
 * save that precedes the POST. */
function composerBlockedReason(editor: EditorEntry | undefined): string | undefined {
  if (editor?.pendingCommand) {
    return "The previous send is being confirmed. Use Check send result to see its state.";
  }
  if (editor?.conflictRevision != null) {
    return "The draft changed in another window. Review the saved draft.";
  }
  if (editor?.submitting) return "Sending…";
  return undefined;
}

/** ArrowUp recalls this window's last prompt, or nothing when this window holds only a cut copy
 * of it. Older transcript prompts stay in history; recovering an accepted submission is an
 * explicit action in DraftRecovery. */
function lastUserText(view: SessionView): string {
  for (let i = view.turns.length - 1; i >= 0; i--) {
    const turn = view.turns[i];
    if (turn?.history) continue;
    if (turn?.user) return promptCut(turn) ? "" : sentWords(rejoinPrompt(turn.user));
  }
  return "";
}

type NavigationOpenerIdentity = (
  | { attribute: "id" | "data-page" | "data-region"; value: string }
  | { tag: string; role: string | null; name: string }
) &
  ({ scope: "view" } | { scope: "right-rail-panel"; tab: string });

const navigationControls =
  "button,input,textarea,select,a[href],summary,[tabindex],[contenteditable=true]";

function navigationControlName(element: HTMLElement): string | null {
  const label = element.getAttribute("aria-label");
  if (label !== null) return label;
  return element.matches("button,a[href],summary,[role=button],[role=tab],[role=menuitem]")
    ? element.textContent
    : null;
}

function navigationOpenerIdentity(element: HTMLElement): NavigationOpenerIdentity | null {
  if (!element.matches(navigationControls)) return null;
  const panel = element.closest<HTMLElement>(
    '[data-region="right-rail"] [role="tabpanel"][data-tab]',
  );
  const scope: { scope: "view" } | { scope: "right-rail-panel"; tab: string } = panel
    ? { scope: "right-rail-panel", tab: panel.dataset.tab ?? "" }
    : { scope: "view" };
  for (const attribute of ["id", "data-page", "data-region"] as const) {
    const value = element.getAttribute(attribute);
    if (value) return { attribute, value, ...scope };
  }
  const name = navigationControlName(element);
  return name ? { tag: element.tagName, role: element.getAttribute("role"), name, ...scope } : null;
}

function eligibleNavigationOpener(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    !element.matches(navigationControls) ||
    element.closest("[disabled],[aria-disabled=true],[hidden],[inert],[aria-hidden=true]")
  )
    return false;
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = window.getComputedStyle(current);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    )
      return false;
  }
  return true;
}

/** File tab `id`'s file, or undefined for a chat tab. Only an own key of `files` counts: a drag
 * payload can name any string, `constructor` included. */
function fileOf(
  files: PaneLayout["files"],
  id: string,
): { workspaceId: string; ref: string } | undefined {
  return Object.hasOwn(files, id) ? files[id] : undefined;
}

/** The thread tab active in the pane the shell gives the message box (`focusedChat`, else
 * `focused`, as `paneSlots` computes its focused pane), when that pane is among `drawn`; else
 * null. */
export function focusedThreadTabOf(l: PaneLayout, drawn: readonly PaneGroup[]): string | null {
  const active = drawn.find((group) => group.id === (l.focusedChat ?? l.focused))?.active ?? null;
  return active !== null && isThreadTab(active) ? active : null;
}

/** The front shared thread's tab: the one thread whose pane draws a message box and whose history
 * the store loads. `drawn` is the groups on screen in layout order and `last` the tab that was in
 * front before. Three steps, each only when the one before gave nothing: the thread tab active in
 * the focused pane; `last`, while it is still the active tab of a drawn group (focus moved to a
 * chat pane, which keeps the thread's box); the active thread tab of the first drawn group that
 * has one (a restored layout loads its thread without a click). Null only when no drawn group
 * shows a thread tab. */
export function frontThreadTabOf(
  l: PaneLayout,
  drawn: readonly PaneGroup[],
  last: string | null,
): string | null {
  const focused = focusedThreadTabOf(l, drawn);
  if (focused !== null) return focused;
  if (last !== null && drawn.some((group) => group.active === last)) return last;
  return (
    drawn
      .map((group) => group.active)
      .find((active): active is string => active !== null && isThreadTab(active)) ?? null
  );
}

/** `l` with chat `id` open and active on the chat side, or (null) that side's active tab cleared
 * unless it is a terminal or thread tab: in the pane already holding the chat, else in the focused chat pane (`focusedChat`). With only
 * file panes, a chat gets a new pane beside the focused one (a mismatched centre drop splits
 * right), or no tab when none fits. File panes keep their tabs and active files as they are. */
function openChatIn(l: PaneLayout, id: string | null): PaneLayout {
  if (id !== null && groupOf(l, id)) return openTab(l, id);
  const chat = l.focusedChat;
  if (chat === null) {
    if (id === null) return l;
    const placed = moveTab(l, id, { group: l.focused, zone: "center" });
    return placed === l ? l : openTab(placed, id);
  }
  // A terminal or thread on screen in the chat pane stays there when the selection clears:
  // showing either never depends on the selected chat.
  const shown = paneGroups(l).find((group) => group.id === chat)?.active ?? null;
  if (id === null && shown !== null && !isChatTab(shown)) return l;
  const onChat = chat === l.focused ? l : focusGroup(l, chat);
  return id === null ? clearActive(onChat) : openTab(onChat, id);
}

/** A draft occupies its final tab position, but has no session to restore on another launch. */
function openDraftIn(layout: PaneLayout, key: string): PaneLayout {
  const next = openChatIn(layout, key);
  if (next.drafts?.[key] || !groupOf(next, key)) return next;
  const number = Math.max(0, ...Object.values(next.drafts ?? {})) + 1;
  return { ...next, drafts: { ...next.drafts, [key]: number } };
}

/** `l` with a new tab for `file` moved into pane `groupId` at `zone` (a centre drop joins that
 * pane's strip, whatever it holds, as `moveTab` does); `l` itself when the tabs are at their cap
 * or the move does not fit. */
function withFileTab(
  l: PaneLayout,
  file: { workspaceId: string; ref: string },
  groupId: string,
  zone: Zone,
): PaneLayout {
  if (paneGroups(l).flatMap((group) => group.tabs).length >= MAX_TABS) return l;
  const id = freeFileId(l.files);
  const added = { ...l, files: { ...l.files, [id]: file } };
  const next = moveTab(added, id, { group: groupId, zone });
  return next === added ? l : next;
}

function fileName(ref: string): string {
  return ref.split(/[\\/]/).pop() ?? ref;
}

/** `SessionTabs` whose file tab rows carry their file's name, path, unsaved-changes dot
 * (`getBuffer`) and preview mark (`preview`, kept by a double click through `onKeep`). A file tab
 * names no folder, unless another file tab in this strip has the same name: then its ref's parent
 * directory tells them apart. Chat tabs keep `folderOf`. It re-renders on a code buffer change by
 * itself, so typing in a code editor does not re-render the whole App. */
function TabStrip({
  files,
  preview,
  sessions,
  folderOf,
  ...props
}: SessionTabsProps & { files: PaneLayout["files"]; preview: PaneLayout["preview"] }) {
  useCodeBuffers();
  const names = sessions.flatMap((row) => {
    const file = fileOf(files, row.session_id);
    return file ? [fileName(file.ref)] : [];
  });
  return (
    <SessionTabs
      {...props}
      folderOf={(id) => {
        const file = fileOf(files, id);
        if (!file) return folderOf?.(id) ?? null;
        const name = fileName(file.ref);
        if (names.filter((other) => other === name).length < 2) return null;
        return file.ref.slice(0, Math.max(0, file.ref.length - name.length - 1));
      }}
      sessions={sessions.map((row) => {
        const file = fileOf(files, row.session_id);
        if (!file) return row;
        const name = fileName(file.ref);
        const dirty = getBuffer(file.workspaceId, file.ref) !== undefined;
        const fileRow = { name, ref: file.ref, dirty };
        return {
          ...row,
          title: name,
          file: preview.includes(row.session_id) ? { ...fileRow, preview: true } : fileRow,
        };
      })}
    />
  );
}

/** How long after the last keystroke the launcher still holds a nudge's pulse. */
const TYPING_HOLD_MS = 3_000;
const HOUR_MS = 60 * 60 * 1000;

/** The settings one of the launcher menu's choices writes: a 24-character UTC stamp an hour out or
 * at 08:00 local tomorrow (the Decision page's own Pause until tomorrow), or "" to end a pause or
 * a Focus spell. */
function launcherMenuChanges(
  choice: Exclude<LauncherMenuChoice, "open_decision">,
  now: Date,
): Record<string, string> {
  const inAnHour = new Date(now.getTime() + HOUR_MS).toISOString();
  switch (choice) {
    case "pause_hour":
      return { "decision.paused_until": inAnHour };
    case "pause_tomorrow": {
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8);
      return { "decision.paused_until": tomorrow.toISOString() };
    }
    case "resume":
      return { "decision.paused_until": "" };
    case "focus_hour":
      return { "decision.focus_until": inAnHour };
    case "end_focus":
      return { "decision.focus_until": "" };
  }
}

/** Reduced motion as ActivityOrb/useActivityPresentation.ts reads it: Settings › Appearance's own
 * override or the system's preference. */
function launcherReducedMotion(): boolean {
  return (
    document.documentElement.dataset.motion === "reduce" ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}

/** Whether the answer never came: the server goes on with what it was asked. */
function unheard(error: DecisionLoopApiError): boolean {
  return error.code === "timeout" || (error.code === "unavailable" && error.status === 0);
}

/** The panel's line for a refused start (missions.py's MISSION_ERROR_CODES, api.py's
 * _MISSION_CODES): `busy` (429, two of VIKI's chats already running, or this item already has
 * one) and `limit` (409, today's own start limit, a separate cap) each get their own line, since
 * only `limit` is the one the user can simply wait out till tomorrow; a start with no answer
 * (`unheard`) may still be under way; anything else keeps the generic line. */
function startRefusal(error: unknown): string {
  if (!(error instanceof DecisionLoopApiError)) return "VIKI couldn't start that chat.";
  if (error.code === "busy")
    return "VIKI can't start that chat yet: two are already running, or this item has one. Try again soon.";
  if (error.code === "limit") return "VIKI can't start another chat today: today's limit is used.";
  if (unheard(error))
    return "VIKI may still be starting that chat. It will appear in your session list.";
  return "VIKI couldn't start that chat.";
}

/** The launcher's own starts that are not chats: a Bot's Start, Run checks and Suggest
 * destinations. */
type WorkStart = "start_seat" | "run_checks" | "suggest_inbox";

/** Each work start's line for a refusal. A Bot's start refused `limit` (today's team limit, a
 * separate cap the user can only wait out) says so, as `startRefusal` does for a chat. */
const WORK_REFUSALS: Record<WorkStart, string> = {
  start_seat: "VIKI couldn't start that Bot.",
  run_checks: "VIKI couldn't run those checks.",
  suggest_inbox: "VIKI couldn't ask for those suggestions.",
};

/** What a `busy` refusal means for each start: something of that kind is already running. */
const WORK_BUSY: Record<WorkStart, string> = {
  start_seat:
    "VIKI can't start that Bot yet: it is already running, or too many Bots are. Try again soon.",
  run_checks:
    "VIKI can't run those checks yet: they are already running, or too many checks are. Try again soon.",
  suggest_inbox:
    "VIKI can't ask for those suggestions yet: a suggestion run is already going. Try again soon.",
};

/** What a start whose answer never came may still lead to, and where it shows. */
const WORK_TIMEOUT: Record<WorkStart, string> = {
  start_seat: "VIKI may still be starting that Bot. Its run will appear in Routines.",
  run_checks:
    "VIKI may still be starting those checks. They will appear in the Checks tab, with Run in set to This folder.",
  suggest_inbox:
    "VIKI may still be asking for those suggestions. They will appear when you triage your inbox.",
};

function workRefusal(start: WorkStart, error: unknown): string {
  const code = error instanceof DecisionLoopApiError ? error.code : null;
  if (start === "start_seat" && code === "limit")
    return "VIKI can't start another Bot today: today's limit is used.";
  if (code === "busy") return WORK_BUSY[start];
  if (error instanceof DecisionLoopApiError && unheard(error)) return WORK_TIMEOUT[start];
  return WORK_REFUSALS[start];
}

/** Why the app could not follow a Decision item's open_* action. */
const OPEN_UNAVAILABLE = "That page isn't available here.";
const OPEN_OTHER_VAULT = "That is in another vault. Switch to it to open this.";

/** The launcher button: what the panel takes the focus from and gives it back to. */
function launcherButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>("button.dloop-launcher");
}

/** Only the full-window launcher needs a modal origin for VaultBrowser's canLeave. */
function launcherPanelOrigin(): HTMLElement | undefined {
  return document.querySelector<HTMLElement>('.dloop-panel[aria-modal="true"]') ?? undefined;
}

/** Ctrl+K's palette closes only after its choice has navigated, so the Vault's canLeave needs it
 * named. */
function paletteOrigin(): HTMLElement | undefined {
  return document.querySelector<HTMLElement>('.palette[aria-modal="true"]') ?? undefined;
}

interface DecisionLauncherProps {
  api: DecisionLoopApi;
  /** This App mount's window id, sent with every presence report. */
  windowId: string;
  /** The chat on screen and its title, the vault note on screen, and the page's own facts. */
  chat: string | null;
  chatTitle: string | null;
  note: PresenceNote | null;
  page: PageFacts | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Starts or ends VIKI's voice conversation (useLauncherShortcuts' own "voice"); absent, Alt+T
   * does nothing. */
  onVoice?: () => void;
  /** The open panel's Escape, asked first (LauncherPanel's own `onEscape`): true keeps the panel
   * open, as when it ends VIKI's voice conversation. */
  onPanelEscape: () => boolean;
  /** `layout.launcher` as the settings document holds it. */
  savedPosition: unknown;
  /** `layout.launcher_panel` as the settings document holds it. */
  savedPanelSize: unknown;
  /** Whether a settings write can run now: the menu and the position write only then. */
  writable: boolean;
  patch: (changes: Record<string, unknown>) => Promise<unknown>;
  /** Follows an item's open_* action to its place in the app; answers why it could not. */
  onNavigate: (action: ItemAction) => string | null;
  /** Puts a draft action's text in its message box; answers whether it was put there. */
  onDraft: (action: ItemAction) => boolean;
  onDraftSkill: (action: ItemAction) => Promise<boolean>;
  /** A start or a stop has settled, so what the Decision page lists may have changed. */
  onWorkSettled: () => void;
  /** Shows the action's chat and adds its text to that chat's draft; false when nothing was
   * added, null when the chat was not shown, as when the user stays on the page. */
  onDraftChat: (action: ItemAction) => Promise<boolean | null>;
  /** Opens Decision on what waits, or on the given row of its settings. */
  onOpenDecision: (row?: string) => void;
  /** The launcher view's `started`, space-joined ("" for none), for the session list. */
  onStarted: (sessionIds: string) => void;
  /** Where the Decision page finds what this lists. */
  items: LauncherItemsStore;
  onNotice: (notice: LauncherNotice | null) => void;
  /** VIKI's chat, drawn at the open panel's foot. */
  renderChat: (view: LauncherView | null, checking: boolean, refresh: () => void) => ReactNode;
}

/** VIKI's launcher and its panel. A component of its own so
 * that what changes often (the launcher's reads, a drag, the presence hook's keystrokes)
 * re-renders this rather than the whole App. It reads the launcher view while the page is
 * visible, reports this window's presence, keeps the launcher's position, re-checks as the panel
 * opens, answers the items and starts or stops VIKI's chats itself, and hands every way out (an
 * item's open_* action, Open Decision, the weekly check) back to App. */
function DecisionLauncher({
  api,
  windowId,
  chat,
  chatTitle,
  note,
  page,
  open,
  onOpen,
  onClose,
  onVoice,
  onPanelEscape,
  savedPosition,
  savedPanelSize,
  writable,
  patch,
  onNavigate,
  onDraft,
  onDraftSkill,
  onWorkSettled,
  onDraftChat,
  onOpenDecision,
  onStarted,
  items,
  onNotice,
  renderChat,
}: DecisionLauncherProps): ReactElement | null {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
  const launcher = useDecisionLauncher(api, { visible });
  const { view, checking, observe, refresh } = launcher;
  const { lastInputMs } = usePresence(api, {
    window: windowId,
    focused,
    chat,
    chatTitle,
    note,
    launcher: open,
    page,
  });
  const position = useLauncherPosition({
    saved: typeof savedPosition === "string" ? savedPosition : null,
    writable,
    onSave: (value) => void patch({ "layout.launcher": value }).catch(() => {}),
    size: LAUNCHER_SIZE,
  });

  const startedKey = view?.started.join(" ") ?? "";
  useEffect(() => {
    onStarted(startedKey);
  }, [onStarted, startedKey]);
  useEffect(() => () => onStarted(""), [onStarted]);

  // Every item the open panel lists once its re-check has settled, each episode of an item once
  // per opening: a showing makes the item cost more the next time it is weighed.
  const shownItems = open && !checking ? view?.items : undefined;
  const shownRef = useRef(new Set<string>());
  useEffect(() => {
    if (!open) shownRef.current.clear();
    const fresh = (shownItems ?? []).filter((item) => !shownRef.current.has(item.episode_id));
    if (fresh.length === 0) return;
    for (const item of fresh) shownRef.current.add(item.episode_id);
    observe(
      "shown",
      fresh.map((item) => item.item_key),
    );
  }, [open, observe, shownItems]);

  // Whether the panel now open was opened by Alt+V/Alt+T rather than a click
  // (useLauncherShortcuts): read once by the panel at mount to send its very first focus into
  // Message VIKI instead of its usual first control (the panel's own `initialFocus`, below).
  const [keyOpened, setKeyOpened] = useState(false);

  function toggle(): void {
    setKeyOpened(false);
    if (open) {
      onClose();
      return;
    }
    // The panel gives the focus back to whatever held it as it opened: the launcher, even when
    // the press moved no focus there.
    launcherButton()?.focus({ preventScroll: true });
    launcher.open();
    onOpen();
  }

  /** Alt+V/Alt+T opening the panel: unlike the click's own toggle() above, the focus stays
   * wherever it already was — the panel then restores it there on close — since the panel's
   * own initialFocus="message" (below) sends the very first focus into Message VIKI instead. */
  function openFromKey(): void {
    setKeyOpened(true);
    launcher.open();
    onOpen();
  }

  function notify(text: string, item?: ItemView): void {
    onNotice({ text, itemKey: item?.item_key ?? null });
  }

  // The starts still on their way. Held here rather than in a card, which goes when the panel
  // closes, and shared with the Decision page's cards: a second press would only be refused `busy`
  // and read as a failure.
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  function pressAction(action: ItemAction, item: ItemView): void {
    const request = handleAction(action, item);
    if (!request) return;
    const key = startKey(item, action);
    setPending((now) => new Set(now).add(key));
    const settle = () =>
      setPending((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    void request.then(settle, settle);
  }

  function settled(): void {
    refresh();
    onWorkSettled();
  }

  /** One start's request. A refusal reads again too: work that started without an answer in time
   * shows that way, with no second press. */
  function startWork(
    item: ItemView,
    request: Promise<unknown>,
    refusal: (error: unknown) => string,
  ): Promise<void> {
    return request
      .then(
        () => observe("acted", [item.item_key]),
        (error: unknown) => notify(refusal(error), item),
      )
      .then(settled);
  }

  /** One stop's request. Work that had already ended (`unknown_item`) is stopped. */
  function stopWork(item: ItemView, request: Promise<unknown>, failure: string): void {
    void request
      .catch((error: unknown) => {
        const heard = error instanceof DecisionLoopApiError && !unheard(error);
        if (!heard) notify("No answer came. The list shows what is still running.", item);
        else if (error.code !== "unknown_item") notify(failure, item);
      })
      .then(settled);
  }

  function handleAction(action: ItemAction, item: ItemView): Promise<void> | undefined {
    onNotice(null);
    if (action.type === "start_prepare" || action.type === "start_run") {
      return startWork(
        item,
        api.startMission(item.item_key, action.type === "start_prepare" ? "prepare" : "run"),
        startRefusal,
      );
    }
    if (action.type === "draft_chat") {
      const skill = item.candidate === "skill_suggest";
      return (skill ? onDraftSkill : onDraftChat)(action).then((inserted) => {
        if (inserted === null) return;
        if (!inserted) {
          notify(
            skill
              ? "Could not verify this skill for the current vault chat. Check the chat and refresh."
              : t("pulls.draft_busy"),
            item,
          );
          return;
        }
        observe("acted", [item.item_key]);
        onClose();
      });
    }
    // A draft never starts anything by itself: it only fills a composer, so it counts as acted
    // on, the same as a started chat, not merely opened. It places none when the user chooses not
    // to leave the page; the item then stays as it was.
    if (action.type === "draft_new") {
      if (!onDraft(action)) return;
      observe("acted", [item.item_key]);
      onClose();
      return;
    }
    if (action.type === "start_seat") {
      const routineId = action.routine_id;
      if (!routineId) return;
      return startWork(item, api.startSeat(routineId), (error) => workRefusal("start_seat", error));
    }
    if (action.type === "run_checks") {
      const workspaceId = action.workspace_id;
      if (!workspaceId) return;
      return startWork(item, api.runChecks(workspaceId), (error) =>
        workRefusal("run_checks", error),
      );
    }
    // Opening the triage from this item uses what VIKI prepared, so it counts as acted on.
    if (action.type === "open_triage") {
      const refusal = onNavigate(action);
      if (refusal) {
        notify(refusal, item);
        return;
      }
      observe("acted", [item.item_key]);
      onClose();
      return;
    }
    if (action.type === "suggest_inbox") {
      return startWork(item, api.suggestInbox(item.item_key), (error) =>
        workRefusal("suggest_inbox", error),
      );
    }
    observe("opened", [item.item_key]);
    if (action.type === "stop_seat") {
      if (action.routine_id)
        stopWork(item, api.stopSeat(action.routine_id), "VIKI couldn't stop that Bot.");
      return;
    }
    if (action.type === "stop_checks") {
      if (action.workspace_id)
        stopWork(item, api.stopChecks(action.workspace_id), "VIKI couldn't stop those checks.");
      return;
    }
    if (action.type === "stop_mission") {
      if (action.mission_id)
        stopWork(item, api.stopMission(action.mission_id), "VIKI couldn't stop that chat.");
      return;
    }
    // The panel closes only on an action that opened something; else its line says why.
    const refusal = onNavigate(action);
    if (refusal) notify(refusal, item);
    else onClose();
  }

  function choose(choice: LauncherMenuChoice): void {
    if (choice === "open_decision") {
      onClose();
      // While VIKI is off there is one thing to do there: turn it on.
      onOpenDecision(view?.state === "off" ? "proactive" : undefined);
      return;
    }
    if (!writable) {
      notify("Couldn't save that change.");
      return;
    }
    onNotice(null);
    void patch(launcherMenuChanges(choice, new Date())).then(refresh, () =>
      notify("Couldn't save that change."),
    );
  }

  /** The weekly check card: Check opens Decision at How VIKI is doing; Skip
   * this week posts review_seen and refreshes the launcher view. */
  function handleReview(choice: ReviewChoice): void {
    if (choice === "check") {
      onClose();
      onOpenDecision("how");
      return;
    }
    onNotice(null);
    void api
      .preference({ name: "review_seen" })
      .then(refresh, () => notify("Couldn't save that change."));
  }

  // The Decision page lists the same items from the same reads (`launcherItems.ts`), and its
  // buttons do what the panel's do, with this render's own handlers.
  const own = useRef({ launcher, pressAction });
  own.current = { launcher, pressAction };
  const listed = view?.items ?? null;
  const { error } = launcher;
  useEffect(() => {
    items.set({
      items: listed,
      error,
      pending,
      act: (action, item) => own.current.pressAction(action, item),
      feedback: (item, value, reason) =>
        own.current.launcher.feedback({ item_key: item.item_key }, value, reason, "page"),
      shown: (keys) => own.current.launcher.observe("shown", keys),
      retry: () => own.current.launcher.open(),
    });
  }, [items, listed, error, pending]);
  useEffect(() => () => items.set(null), [items]);

  // Alt+V opens or closes the panel from anywhere in the window; Alt+T, while a voice
  // handler is given, opens the panel first when it is closed, then starts or ends VIKI's voice
  // conversation. The panel can retry a failed read even when there are no suggestions yet.
  useLauncherShortcuts(visible, {
    panel: () => (open ? onClose() : openFromKey()),
    ...(onVoice
      ? {
          voice: () => {
            if (!open) openFromKey();
            onVoice();
          },
        }
      : {}),
  });

  return (
    <>
      <Launcher
        view={view}
        open={open}
        onToggle={toggle}
        position={position}
        typingUntilMs={lastInputMs === null ? 0 : lastInputMs + TYPING_HOLD_MS}
        reducedMotion={launcherReducedMotion()}
        shortcut={launcherShortcutHint("panel")}
      />
      {open ? (
        <LauncherPanel
          view={view}
          onRetry={launcher.open}
          loadError={launcher.error}
          feedbackFailed={view !== null && launcher.error !== null}
          checking={checking}
          anchor={{ right: position.right, bottom: position.bottom, size: LAUNCHER_SIZE }}
          returnFocus={launcherButton}
          onClose={onClose}
          onEscape={onPanelEscape}
          onAction={pressAction}
          pending={pending}
          onFeedback={(item, value, reason) =>
            launcher.feedback({ item_key: item.item_key }, value, reason)
          }
          onMenu={choose}
          onReview={handleReview}
          chat={renderChat(view, checking, refresh)}
          nowMs={Date.now()}
          savedSize={typeof savedPanelSize === "string" ? savedPanelSize : null}
          onSaveSize={(value) => {
            if (writable) void patch({ "layout.launcher_panel": value }).catch(() => {});
          }}
          initialFocus={keyOpened ? "message" : "first"}
        />
      ) : null}
    </>
  );
}

/** Unknown completions can be reviewed in this view, but cannot match reconstructed results. */
function runReviewIdentities(sessions: Readonly<Record<string, SessionView>>) {
  const identities = new Map<string, string | RoutingBlock>();
  for (const [sessionId, view] of Object.entries(sessions)) {
    for (const turn of view.turns) {
      for (const block of turn.blocks) {
        // Its chat may go on in another session.
        if (block.kind === "handover") identities.set(block.id, block.id);
        if (block.kind !== "routing" || block.status === "running") continue;
        identities.set(
          runKey(sessionId, block.id),
          view.generation !== null && block.completionSeq !== undefined
            ? `${view.generation}:${block.completionSeq}`
            : block,
        );
      }
    }
  }
  return identities;
}

/** Keep each pane's model controls and pending picks with its own mounted editor. */
function SessionMediaComposer({
  sessionId,
  preferenceKey,
  sessionView,
  binding,
  newChat,
  prefsApi,
  modelCatalog,
  refreshKey,
  actions,
  prestarts,
  picks,
  destinationLabel,
  accounts,
  offersAccount,
  choices,
  ...props
}: Omit<MediaComposerProps, "destinationLabel"> & {
  destinationLabel: (connections: readonly ConnectionLabel[]) => string;
  editorKey: string;
  preferenceKey: string;
  sessionId: string | null;
  sessionView: SessionView | undefined;
  binding: ProfileSessionIdentity | null | "unbound" | undefined;
  newChat: boolean;
  prefsApi: SessionPrefsApi | undefined;
  modelCatalog: Parameters<typeof usePrestartChip>[0]["models"];
  refreshKey: unknown;
  actions: Viki["actions"];
  prestarts: RefObject<Map<string, PrestartChip>>;
  picks: Map<string, Held>;
  /** The extra Claude accounts this launch runs. */
  accounts: readonly ClaudeAccountView[];
  /** Whether a new chat here has an account to choose (`offersPick` for its folder). */
  offersAccount: boolean;
  choices?:
    | {
        model: string;
        models: NonNullable<MediaComposerProps["models"]>;
        effort: string;
        efforts: readonly string[];
        defaultEffort: string | null;
        onDraftModel: (value: string) => void;
        onDraftEffort: (value: string) => void;
      }
    | undefined;
}): ReactElement {
  const info = sessionView?.info ?? null;
  const connections = useConnectionLabels(Boolean(info?.model.startsWith("viki-llm/")), refreshKey);
  const prestart = usePrestartChip({
    api: prefsApi,
    models: modelCatalog,
    chatKey: preferenceKey,
    picks,
    enabled:
      !choices &&
      prefsApi !== undefined &&
      info === null &&
      binding === "unbound" &&
      (sessionId !== null || newChat),
    refreshKey,
  });
  useLayoutEffect(() => {
    prestarts.current.set(preferenceKey, prestart);
    return () => {
      prestarts.current.delete(preferenceKey);
    };
  }, [prestarts, preferenceKey, prestart]);
  const choice = useModelChoice({
    sessionId: sessionId ?? "",
    allowCurrentModel: info === null,
    model: choices?.model ?? info?.model ?? prestart.chip?.model ?? "",
    effort: choices?.effort ?? info?.effort ?? prestart.chip?.effort ?? "",
    // Before the first process, the chip itself already shows the saved effort.
    nextEffort: info && !choices ? sessionView?.nextEffort : undefined,
    error: sessionView?.error ?? null,
    setModel: (id, value) => actions.setModel(id, value).finally(prestart.refresh),
    setEffort: (id, value) => actions.setEffort(id, value).finally(prestart.refresh),
    labelOf: (value) =>
      (choices?.models ?? info?.models ?? prestart.chip?.models)?.find((m) => m.value === value)
        ?.label ?? value,
    agentsWorking: (sessionView?.background ?? 0) > 0,
  });
  const chip = info ?? prestart.chip;
  const modelReviewRequired = sessionView?.openRefused === "model_review_required";
  const profile = binding !== undefined && binding !== "unbound";
  // Only a chat that has not started can choose: the server refuses an account for one that has.
  const choosesAccount =
    !choices &&
    offersAccount &&
    prefsApi !== undefined &&
    sessionId === null &&
    newChat &&
    info === null &&
    binding === "unbound";
  return (
    <MediaComposer
      {...props}
      skillSource={
        choosesAccount && props.skillSource && prestart.account
          ? { ...props.skillSource, account: prestart.account }
          : props.skillSource
      }
      {...(choosesAccount
        ? {
            accountControl: (
              <NewChatAccount
                accounts={accounts}
                value={prestart.account}
                onChange={(value) => prestart.hold("account", value)}
              />
            ),
          }
        : {})}
      destinationLabel={destinationLabel(connections.labels)}
      // A chat on a saved model connection sends its work nowhere else.
      {...(isConnectionModel(info?.model ?? prestart.chip?.model ?? "")
        ? { handOver: undefined }
        : {})}
      {...(choices && profile
        ? {}
        : choices
          ? {
              models: choices.models,
              model: choices.model,
              onModel: sessionId
                ? (value) => {
                    if (value) choice.pickModel(value);
                  }
                : choices.onDraftModel,
              effort: choices.effort,
              modelEfforts: choices.efforts,
              modelDefaultEffort: choices.defaultEffort,
              onEffort: sessionId ? choice.pickEffort : choices.onDraftEffort,
              modelNote: choice.note,
              modelDisabledReason:
                sessionId && !sessionView?.synced ? t("common.state.loading") : undefined,
            }
          : chip
            ? {
                ...(!profile ? { models: chip.models } : {}),
                model: chip.model,
                effort: chip.effort,
                onModel: sessionId ? choice.pickModel : (value) => prestart.hold("model", value),
                onEffort: sessionId ? choice.pickEffort : (value) => prestart.hold("effort", value),
                modelNote: choice.note,
                modelDisabledReason: modelReviewRequired
                  ? t("llm.reopen")
                  : sessionId && !sessionView?.synced
                    ? t("common.state.loading")
                    : undefined,
              }
            : {})}
    />
  );
}

function focusedMessageBox(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      'section.pane[data-focused] textarea[aria-label="Message"]',
    ) ??
    document.querySelector<HTMLElement>(
      'main.conversation > .composer-slot textarea[aria-label="Message"]',
    )
  );
}

export function App({
  onLaunchChange,
  onLaunchAppearance,
  viki,
  rest,
  durable,
  shell,
  assets,
  avatars,
  organization,
  archives,
  conversationSearch,
  vaultApi,
  appMemoryApi,
  vaultOpsApi,
  vaultKnowledgeApi,
  capturesApi,
  profileApi,
  profileLaunchApi,
  sessionPrefsApi,
  nativeAssetsApi,
  inventoryApi,
  mcpServersApi,
  subagentsApi,
  runsApi,
  handoversApi,
  decisions,
  skillProposals,
  excerpts,
  routinesApi,
  terminals,
  terminalStreams,
  codeApi,
  rootsApi,
  outsideApi,
  reviewApi,
  syncApi,
  checksApi,
  issuesApi,
  pullsApi,
  prActionsApi,
  cardLineApi,
  previewsApi,
  storageApi,
  accountApis,
  cliUpdatesApi,
  agentChangesApi,
  contextApi,
  decisionApi,
  messagingApi,
  botsApi: botsClient,
  botUsageApi,
  botLearningApi,
  betweenChatsApi,
  sessionHandoff,
  sessionWindowsApi,
}: AppProps) {
  const [launchHandoff] = useState<SessionHandoff>(() => sessionHandoff ?? { kind: "none" });
  const [handoffActive, setHandoffActive] = useState(launchHandoff.kind !== "none");
  const explicitVisit = useRef<{ id: string; requestId: string | null } | null>(null);
  const restoredSeen = useRef(0);
  const restorationVisits = useRef(new Set<string>());
  const [visitSerial, setVisitSerial] = useState(0);
  const handoffOpened = useRef(false);
  const handoffRecorded = useRef(false);
  const windowCalls = useRef(new Map<string, AbortController>());
  const [windowPending, setWindowPending] = useState<ReadonlySet<string>>(new Set());
  const [windowErrors, setWindowErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [tabWindowNote, setTabWindowNote] = useState<string | null>(null);
  // A terminal start under way (`startTerminal`): its status line while it runs, and a refusal's
  // banner until dismissed. The New menu's open state lives here so Alt+Shift+N can open it.
  const [sessionActionNote, setSessionActionNote] = useState("");
  const [terminalStarting, setTerminalStarting] = useState<string | null>(null);
  const [terminalRefused, setTerminalRefused] = useState<string | null>(null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  // Selection mode entered from the row menu; a ticked turn also turns it on.
  const [selectMode, setSelectMode] = useState(false);
  const selectionBar = useRef<HTMLElement | null>(null);
  // Focus that can only land after the next commit mounts its target.
  const [focusWanted, setFocusWanted] = useState<"composer" | "selection" | null>(null);
  useEffect(() => {
    if (!focusWanted) return;
    (focusWanted === "composer" ? focusedMessageBox() : selectionBar.current)?.focus();
    setFocusWanted(null);
  }, [focusWanted]);
  const exportTools = useRef<HTMLElement | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsButton = useRef<HTMLButtonElement | null>(null);
  const toolsPanelId = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Abort requests if their API instance is replaced as well as on unmount.
  useEffect(() => {
    setWindowPending(new Set());
    setWindowErrors(new Map());
    setTabWindowNote(null);
    return () => {
      for (const call of windowCalls.current.values()) call.abort();
      windowCalls.current.clear();
    };
  }, [sessionWindowsApi]);
  const [archiveOpen, setArchiveOpen] = useState<ReadOnlyConversationArchive | null>(null);
  /** The chat this window last sent in, for its transcript to go to the message. */
  const [lastSent, setLastSent] = useState<{ session: string; serial: number } | null>(null);
  const [selectedTurns, setSelectedTurns] = useState<ReadonlySet<string>>(new Set());
  const [turnJump, setTurnJump] = useState<{ turnId: string; request: number; blockId?: string }>();
  // The run list's reviewed results, held here rather than in
  // AgentRuns so a mark outlives the right rail, which unmounts whenever another view is open.
  const [reviewedResults, setReviewedResults] = useState<
    ReadonlyMap<string, string | RoutingBlock>
  >(new Map());
  /** `chats.views` of the last render. */
  const drawnChats = useRef<Readonly<Record<string, SessionView>>>({});
  // Stable, and unchanged when every result is already marked: AgentRuns calls this from an
  // effect that lists it as a dependency.
  const markReviewed = useCallback((keys: readonly string[]) => {
    const current = runReviewIdentities(drawnChats.current);
    const marks = keys.flatMap((key) => {
      const identity = current.get(key);
      return identity === undefined ? [] : [[key, identity] as const];
    });
    setReviewedResults((prev) =>
      marks.every(([key, identity]) => prev.get(key) === identity)
        ? prev
        : new Map([...prev, ...marks]),
    );
  }, []);
  const [showArchived, setShowArchived] = useState(false);
  const [restStore] = useState(() => createRestStore(rest, viki.store));
  const [shellStore] = useState(() => createShellStore(shell ?? null, viki.store));
  const shellSnapshot = useSnapshot(shellStore);
  const activeWorkspaceId = shellSnapshot.capabilities?.workspace.active?.id ?? null;
  const activeWorkspaceIdentity = useRef(activeWorkspaceId);
  const activeWorkspaceGeneration = useRef(0);
  if (activeWorkspaceIdentity.current !== activeWorkspaceId) {
    activeWorkspaceIdentity.current = activeWorkspaceId;
    activeWorkspaceGeneration.current += 1;
  }
  const activeWorkspaceEpoch = activeWorkspaceGeneration.current;
  // The tabs and their panes. The layout is saved to `layout.panes` through the same gate as the
  // rail widths below: a ready, writable settings document that lists the key.
  const panesSettings = shellSnapshot.settingsStatus === "ready" ? shellSnapshot.settings : null;
  const panes = usePanes({
    enabled: Boolean(organization),
    handoff: launchHandoff.kind !== "none",
    settings: panesSettings,
    save:
      typeof shell?.patchSettings === "function" &&
      panesSettings?.keys[LAYOUT_SETTING] &&
      !panesSettings.read_only &&
      panesSettings.values !== null &&
      !shellSnapshot.recovery
        ? (text) => shellStore.patch({ [LAYOUT_SETTING]: text })
        : null,
    refresh: () => shellStore.refreshSettings(),
  });
  // Every layout change goes through `updatePanes`: it applies each op to the newest layout,
  // including a change made earlier in the same event or effect, and returns the result.
  const newestPanes = useRef(panes.layout);
  newestPanes.current = panes.layout;
  const panesUpdate = useRef(panes.update);
  panesUpdate.current = panes.update;
  const updatePanes = useCallback((op: (l: PaneLayout) => PaneLayout): PaneLayout => {
    const next = op(newestPanes.current);
    if (next !== newestPanes.current) {
      newestPanes.current = next;
      panesUpdate.current(() => next);
    }
    return next;
  }, []);
  // False until the first `terminal.list` since mount has pruned the terminal tabs a restored
  // layout names: until then those tabs stay in the layout but nothing shows or counts them.
  const [terminalsListed, setTerminalsListed] = useState(false);
  // Tab pins are the strip's own, apart from the session metadata pin the rail shows.
  const pinnedTabs = useMemo(() => new Set(panes.layout.pinned), [panes.layout.pinned]);
  // Chats this window opened existing-only on its own account (a restored layout, a dropped
  // tab): a refusal drops their tab silently instead of showing the unavailable view.
  const quietOpens = useRef(new Set<string>());
  // Restored file tabs, by tab id with the file each held then. `uncheckedFiles` wait for this
  // window's code folder listing, which drops those outside a registered, available folder;
  // `quietFiles` close without a word when their first read answers not_found or private_path.
  const uncheckedFiles = useRef(new Map<string, { workspaceId: string; ref: string }>());
  const quietFiles = useRef(new Map<string, { workspaceId: string; ref: string }>());
  // When each project's pull requests were last asked for on behalf of an automatic publish, so an unreadable answer is asked again at most once a minute, with no timer.
  const copyPullsAsked = useRef(new Map<string, number>());
  // Each file tab's preview request, kept until its folder's registration (`codeFolderKey`) or
  // the code client changes, so a pane reads its file again only then (`paneRequest`).
  const fileRequests = useRef(new Map<string, CodeOpenRequest>());
  // Draws a new request of an open tab, which changes no layout.
  const [, setRereads] = useState(0);
  // How often each note tab was opened again, which reads its note again.
  const noteRereads = useRef(new Map<string, number>());
  // What a closed file tab held goes with it, so a tab given its id later starts from its own open.
  useEffect(() => {
    for (const held of [fileRequests.current, noteRereads.current])
      for (const id of held.keys()) if (!fileOf(panes.layout.files, id)) held.delete(id);
  }, [panes.layout.files]);
  // The file tab the user just opened (`focusOpenedFile`): its preview takes the keyboard focus
  // as it mounts in the commit that shows it. Every commit clears it, so a later mount of that
  // preview (a restore, a layout change, its tab chosen again) leaves the focus alone.
  const freshFileTab = useRef<string | null>(null);
  // The terminal tab the user just chose (`focusTerminalTab`), the same way: its screen takes the
  // keyboard in the commit that shows it, and a restore or another pane's change leaves it alone.
  const freshTerminalTab = useRef<string | null>(null);
  // The layout a quote from a file tab asked for (`quotePane`): the Message box it brings back
  // takes the keyboard in the commit that shows that layout, since the box is not drawn before.
  const messageBoxWish = useRef<PaneLayout | null>(null);
  useEffect(() => {
    freshFileTab.current = null;
    if (messageBoxWish.current !== null && messageBoxWish.current === newestPanes.current) {
      messageBoxWish.current = null;
      const active = focusedGroup(newestPanes.current).active;
      (
        focusedMessageBox() ??
        (active === null ? null : document.getElementById(`session-tab-${active}`))
      )?.focus();
    }
    // A tab whose terminal the list does not name yet (a start whose reply beat the list) shows
    // an empty body, so its wish waits for the screen to mount while the tab stays on show.
    const tab = freshTerminalTab.current;
    const id = tab === null ? undefined : terminalOf(newestPanes.current, tab);
    const waiting =
      id !== undefined &&
      paneGroups(newestPanes.current).some((group) => group.active === tab) &&
      !terminals?.getSnapshot().rows.some((row) => row.terminal_id === id);
    if (!waiting) freshTerminalTab.current = null;
  });
  // File panes read through this client: the code client itself, except that a first read
  // finding a quiet tab's file gone or private also closes that tab.
  const fileApi = useMemo((): CodeApi | undefined => {
    if (!codeApi) return undefined;
    const settle = (workspaceId: string, ref: string, error: unknown) => {
      const gone =
        error instanceof CodeApiError &&
        (error.code === "not_found" || error.code === "private_path");
      const closing: string[] = [];
      for (const [id, file] of quietFiles.current) {
        if (file.workspaceId !== workspaceId || file.ref !== ref) continue;
        quietFiles.current.delete(id);
        if (gone) closing.push(id);
      }
      if (closing.length === 0) return;
      updatePanes((l) =>
        closing.reduce((next, id) => {
          const file = fileOf(next.files, id);
          return file?.workspaceId === workspaceId && file.ref === ref ? closeTab(next, id) : next;
        }, l),
      );
    };
    return {
      ...codeApi,
      file: (workspaceId, ref, signal) =>
        codeApi.file(workspaceId, ref, signal).then(
          (file) => {
            settle(workspaceId, ref, null);
            return file;
          },
          (error: unknown) => {
            // An aborted read says nothing about the file.
            if (!signal?.aborted) settle(workspaceId, ref, error);
            throw error;
          },
        ),
    };
  }, [codeApi, updatePanes]);
  const currentFileApi = useRef(fileApi);
  currentFileApi.current = fileApi;
  type RailSide = "left" | "right";
  const railKeys = { left: "layout.left_rail_width", right: "layout.right_rail_width" };
  const [railChanges, setRailChanges] = useState<
    Partial<Record<RailSide, { value: number | null; dirty: boolean }>>
  >({});
  const currentRailChanges = useRef(railChanges);
  const railGate = useRef({ pending: false, mounted: true });
  const [railProblem, setRailProblem] = useState(false);
  useEffect(() => {
    railGate.current.mounted = true;
    return () => {
      railGate.current.mounted = false;
    };
  }, []);
  function updateRailChanges(changes: typeof railChanges) {
    currentRailChanges.current = changes;
    setRailChanges(changes);
  }
  // One write at a time. A second drag supersedes only its own side. A stale revision
  // leaves both measurements local until the user explicitly retries.
  async function saveRailWidths(refresh = false) {
    const gate = railGate.current;
    if (gate.pending) return;
    gate.pending = true;
    setRailProblem(false);
    try {
      if (refresh) await shellStore.refreshSettings();
      while (gate.mounted) {
        const changes = currentRailChanges.current;
        const sides = (["left", "right"] as const).filter((side) => changes[side]?.dirty);
        if (!sides.length) return;
        const snapshot = shellStore.getSnapshot();
        const settings = snapshot.settings;
        if (!shell?.patchSettings || snapshot.recovery || settings?.read_only) return;
        if (
          snapshot.settingsStatus !== "ready" ||
          !settings?.values ||
          sides.some((side) => !settings.keys[railKeys[side]])
        ) {
          setRailProblem(true);
          return;
        }
        await shellStore.patch(
          Object.fromEntries(sides.map((side) => [railKeys[side], changes[side]?.value ?? null])),
        );
        if (!gate.mounted) return;
        const remaining = { ...currentRailChanges.current };
        for (const side of sides) {
          if (remaining[side] === changes[side]) delete remaining[side];
        }
        updateRailChanges(remaining);
      }
    } catch {
      if (gate.mounted) setRailProblem(true);
    } finally {
      gate.pending = false;
    }
  }
  function commitRailWidth(side: RailSide, value: number | null) {
    if (value !== null && (!Number.isFinite(value) || value <= 0)) return;
    updateRailChanges({ ...currentRailChanges.current, [side]: { value, dirty: true } });
    if (!railProblem) void saveRailWidths();
  }
  const railWidths = { left: null as number | null, right: null as number | null };
  for (const side of ["left", "right"] as const) {
    const change = railChanges[side];
    const stored =
      typeof shell?.patchSettings === "function" && shellSnapshot.settings?.keys[railKeys[side]]
        ? shellSnapshot.settings.values?.[railKeys[side]]
        : null;
    railWidths[side] = change
      ? change.value
      : typeof stored === "number" && Number.isFinite(stored)
        ? stored
        : null;
  }
  const railSaveNotice = railProblem ? (
    <div className="rail-save-notice" role="status">
      Sidebar size saved for this window only.
      <button type="button" className="btn txt sm" onClick={() => void saveRailWidths(true)}>
        Retry
      </button>
      <button type="button" className="btn txt sm" onClick={() => setRailProblem(false)}>
        Dismiss
      </button>
    </div>
  ) : null;
  // One avatar object-URL cache per App, reached through IdentityContext by every reader;
  // disposed on unmount so no blob: URL outlives the window.
  const [avatarUrls] = useState(() => (avatars ? createAvatarUrls(avatars) : null));
  useEffect(() => {
    return () => avatarUrls?.dispose();
  }, [avatarUrls]);
  // Optional normal-mode clients wait for observed capabilities; an unread mode is unknown.
  // The shell-absent harness keeps its existing startup behavior.
  const normalMode = shell === undefined || shellSnapshot.capabilities?.app.mode === "normal";
  const chats = useChatParts(viki, restStore, durable);
  drawnChats.current = chats.views;
  const metadata = chats.labelled(useSessionMetadata(normalMode ? organization : undefined));
  const archiveMetadataReady =
    !organization || (normalMode && !metadata.loading && metadata.error === null);
  const archivedIds = useMemo(
    () => new Set(metadata.sessions.filter((row) => row.archived).map((row) => row.session_id)),
    [metadata.sessions],
  );
  const archivingNow = useRef(new Set<string>());
  const [archivingIds, setArchivingIds] = useState<ReadonlySet<string>>(new Set());
  const metadataPending = new Set([...metadata.pending, ...archivingIds]);
  const [routinesStore] = useState(() => (routinesApi ? createRoutinesStore(routinesApi) : null));
  const routinesSnapshot = useSnapshot(routinesStore ?? noRoutinesStore);
  useEffect(() => {
    if (!routinesStore || !normalMode) return;
    routinesStore.start();
    return () => routinesStore.stop();
  }, [routinesStore, normalMode]);
  const [notifier] = useState(browserNotifier);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [noticePending, setNoticePending] = useState(false);
  const [noticeError, setNoticeError] = useState<
    | "shell.needs_you.notice_request_failed"
    | "routines.controls.permission_denied"
    | "routines.controls.permission_default"
    | "routines.controls.permission_unsupported"
    | "routines.controls.save_failed"
    | null
  >(null);
  const noticeInFlight = useRef(false);
  const [selectedRoutine, setSelectedRoutine] = useState<string | null>(null);
  const [routineVisit, setRoutineVisit] = useState(0);
  const selectedRoutineRef = useRef<string | null>(null);
  // Which profile a chat session is a Bot's, as far as this window has bound it: set at each of
  // the Bot binds below (and by `botsApi.list` itself, just below) and read by `identityFor`/the
  // focused identity (`profile.botProfileId`) and by `renderRunningWork`'s `botProfileIdOf`.
  // Declared ahead of `botsApi` so its own `list` wrapping can close over `markBotSession`.
  const [botSessions, setBotSessions] = useState<ReadonlyMap<string, string>>(new Map());
  const markBotSession = useCallback((sessionId: string, profileId: string) => {
    setBotSessions((prev) =>
      prev.get(sessionId) === profileId ? prev : new Map(prev).set(sessionId, profileId),
    );
  }, []);
  // Each listed Bot's name by its profile id, from the last `botsApi.list`: Live now names a
  // Bot's chats with it before this window has inspected them.
  const [botNames, setBotNames] = useState<ReadonlyMap<string, string>>(new Map());
  // Manual Look choices and automatic hue assignment share this settings write queue.
  const botLookQueue = useMemo(
    () =>
      createBotLookQueue({
        read: () => {
          const settings = shellStore.getSnapshot().settings?.effective;
          return {
            hues: parseBotHues(settings?.[BOT_HUES_KEY]),
            icons: parseBotIcons(settings?.[BOT_ICONS_KEY]),
          };
        },
        patch: (changes) => shellStore.patch(changes),
      }),
    [shellStore],
  );
  // The per-Bot MCP switches in Bot settings. Writable under the pane layout's gate, plus the key
  // itself: an older server lists no `bots.mcp_off`, and a write there would be refused.
  const botMcpSettings = shellSnapshot.settings;
  const botMcpText = botMcpSettings?.effective[BOT_MCP_OFF_KEY];
  const botMcpOffText = typeof botMcpText === "string" ? botMcpText : undefined;
  const botMcpOffMap = useMemo(() => parseBotMcpOff(botMcpOffText), [botMcpOffText]);
  const botMcpOffWritable =
    typeof shell?.patchSettings === "function" &&
    botMcpSettings !== null &&
    botMcpSettings.keys[BOT_MCP_OFF_KEY] !== undefined &&
    !botMcpSettings.read_only &&
    botMcpSettings.values !== null &&
    !shellSnapshot.recovery;
  const saveBotMcpOff = useCallback(
    async (text: string): Promise<void> => {
      await shellStore.patch({ [BOT_MCP_OFF_KEY]: text });
    },
    [shellStore],
  );
  const reloadBotMcpOff = useCallback(() => shellStore.refreshSettings(), [shellStore]);
  const botMcpOff = useMemo<BotMcpOffStore>(
    () => ({
      text: botMcpOffText,
      writable: botMcpOffWritable,
      save: saveBotMcpOff,
      reload: reloadBotMcpOff,
    }),
    [botMcpOffText, botMcpOffWritable, saveBotMcpOff, reloadBotMcpOff],
  );
  const assignHue = useMemo(
    () =>
      botsClient &&
      hueAssigner({
        list: async () => (await botsClient.list()).bots,
        assign: botLookQueue.assign,
      }),
    [botsClient, botLookQueue],
  );
  // The vaults where a Bot holds the `verifier` seat, as of the last Bots list any reader of
  // `botsApi` got back (the wrapper below; App reads no list of its own for this). The Verifier
  // launcher (`CardCheckRunner`) mounts only for one of these; its own reads keep this current.
  const [verifierVaults, setVerifierVaults] = useState<ReadonlySet<string>>(() => new Set());
  const noteVerifierVaults = useCallback((rows: readonly BotRow[]) => {
    const seated = new Set(
      [...new Set(rows.map((row) => row.workspace_id))].filter((id) =>
        teamRoster(rows, id).seats.some(
          ({ seat, bot }) => seat.seat === "verifier" && bot !== null,
        ),
      ),
    );
    setVerifierVaults((prev) =>
      prev.size === seated.size && [...seated].every((id) => prev.has(id)) ? prev : seated,
    );
  }, []);
  // The one wrapped client every caller reads `botsApi` as: hue-assigning on `create` (above),
  // and here marking every listed Bot's own chat as its session and noting the Verifier seats
  // (`noteVerifierVaults`). This is `botSessions`' other writer — beside the explicit Bot binds
  // below — so a live Bot's main chat keeps its icon in Running work and other panes after this
  // window leaves it, and after a fresh mount, once `botsApi.list` has resolved once.
  const botsApi = useMemo(() => {
    const hued = botsClient && assignHue ? assigningHues(botsClient, assignHue) : botsClient;
    if (!hued) return hued;
    return {
      ...hued,
      // Removing a Bot can update the agent selection in the same transaction.
      remove: async (...args: Parameters<BotsApi["remove"]>) => {
        const result = await hued.remove(...args);
        await shellStore.refreshSettings();
        return result;
      },
      reset: async (...args: Parameters<BotsApi["reset"]>) => {
        const result = await hued.reset(...args);
        await shellStore.refreshSettings();
        return result;
      },
      list: async (signal?: AbortSignal) => {
        const answer = await hued.list(signal);
        if (signal?.aborted) return answer;
        for (const row of answer.bots) markBotSession(row.chat_session_id, row.profile_id);
        noteVerifierVaults(answer.bots);
        setBotNames((prev) => {
          const next = new Map(prev);
          for (const row of answer.bots)
            if (row.profile) next.set(row.profile_id, row.profile.identity.name);
          return next.size === prev.size &&
            [...next].every(([profileId, name]) => prev.get(profileId) === name)
            ? prev
            : next;
        });
        return answer;
      },
    };
  }, [botsClient, assignHue, markBotSession, noteVerifierVaults, shellStore]);
  const [selectedBot, setSelectedBot] = useState<string | null>(() =>
    botsApi ? storedBot() : null,
  );
  const selectedBotRef = useRef(selectedBot);
  const [botsSection, setBotsSection] = useState<"team" | "profiles" | "usage">("team");
  // Refresh Bots and opening Kanban check the Kanban skill again; a team seat and Edit profile
  // hand one selection to the view they open, never stored.
  const [teamCheck, setTeamCheck] = useState(0);
  const [seatRequest, setSeatRequest] = useState<SeatId | null>(null);
  const [profileFocus, setProfileFocus] = useState<string | null>(null);
  useEffect(() => {
    try {
      if (selectedBot === null) window.sessionStorage.removeItem(BOT_STORAGE_KEY);
      else window.sessionStorage.setItem(BOT_STORAGE_KEY, selectedBot);
    } catch {
      // Navigation remains usable when session storage is unavailable.
    }
  }, [selectedBot]);
  // A notification is clicked long after it was shown, so its click reaches the freshest
  // `openRoutine` through this ref, never the one of the render that showed it.
  const openRoutineRef = useRef<(routineId: string) => void>(() => {});
  const onRoutineNotice = useCallback((routineId: string) => openRoutineRef.current(routineId), []);
  // A run notice is clicked long after it was shown, same reasoning as openRoutineRef above.
  const openRunRef = useRef<(sessionId: string, blockId: string | null) => void>(() => {});
  const onRunNotice = useCallback(
    (sessionId: string, blockId: string | null) => openRunRef.current(sessionId, blockId),
    [],
  );
  const [editors] = useState(() => createEditorStore(durable));
  // Card answers go to the durable ledger, never over the socket: one recorded choice
  // per native request, whatever this window, another window or a reload does.
  const [approvals] = useState(() => createApprovalStore(durable));
  const editorSnapshot = useSnapshot(editors);
  const approvalSnapshot = useSnapshot(approvals);
  const appSnapshot = useSnapshot(viki.store);
  const testWaitOf = useTestWaits(appSnapshot);
  const reviewedRuns = useMemo(() => {
    const current = runReviewIdentities(chats.views);
    return new Set(
      [...reviewedResults]
        .filter(([key, identity]) => current.get(key) === identity)
        .map(([key]) => key),
    );
  }, [chats.views, reviewedResults]);
  const requests = useRunRequests(runsApi, appSnapshot.sessions);
  const handovers = useMemo(
    () => (handoversApi ? createHandoversStore(handoversApi) : null),
    [handoversApi],
  );
  const runGroups = useMemo(
    () => groupRuns(appSnapshot.sessions, reviewedRuns, requests),
    [appSnapshot.sessions, reviewedRuns, requests],
  );
  // How many of a session's own runs are still going, for that chat's header pill.
  const runningBySession = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of [...runGroups.needs, ...runGroups.working])
      counts.set(row.sessionId, (counts.get(row.sessionId) ?? 0) + 1);
    return counts;
  }, [runGroups]);
  // The stop state of every running run, held here so it outlives the panel that lists them.
  const runningRunKeys = useMemo(
    () => new Set([...runGroups.needs, ...runGroups.working].map((row) => row.key)),
    [runGroups],
  );
  const stops = useRunStops(runsApi, runningRunKeys);
  // A routine run is a session of its own, so the live set changing is when a run started or
  // ended; the list is re-read then rather than at the next poll. Skipped at mount, which
  // `start` already reads.
  const liveKey = [...(appSnapshot.live?.ids ?? [])].sort().join(" ");
  const lastLiveKey = useRef(liveKey);
  useEffect(() => {
    if (lastLiveKey.current === liveKey) return;
    lastLiveKey.current = liveKey;
    if (!normalMode) return;
    routinesStore?.refresh();
  }, [liveKey, routinesStore, normalMode]);
  const chatSwitch = useChatSwitch(viki, editors, durable, chats);
  const { nextAgents, switching, delivered } = chatSwitch;
  // A chat whose agent changed is one row and has one label, its newest session's.
  const { listing: restSnapshot, views: chatViews, newestOf } = chats;
  /** A chat's row stays the same row, in its place, when its agent changes. */
  const rowKeyOf = (id: string) => chatRowKey(chats.keyOf(id));
  const readRecords = handovers?.snapshot() ?? NO_RECORDS;
  const handoverRecords = useMemo(
    () => movedRecords(readRecords, newestOf),
    [readRecords, newestOf],
  );
  // The work it handed over stays with it too: the server moves it there, and the list says so
  // at the next read.
  const askers = useMemo(() => {
    const found = askingChats(restSnapshot.sessions, handoverRecords);
    return new Map([...found].map(([id, asker]) => [id, newestOf(asker)]));
  }, [restSnapshot.sessions, handoverRecords, newestOf]);
  useHandoverSync(handovers, viki.actions.observeHistorySession, chatViews, askers);
  const handingOf = (id: string) => handoverRecords.get(id)?.some(isOpenEntry) ?? false;
  const sessionLabel = useCallback(
    (
      id: string,
      rows: readonly SessionRow[],
      labels: readonly SessionMetadata[],
      unnamed?: string,
    ) => nativeSessionLabel(newestOf(id), rows, labels, chatViews[newestOf(id)], unnamed),
    [newestOf, chatViews],
  );
  const rails = restSnapshot.rails;

  // Session roots: read at mount, and again each time the sessions listing settles (it goes to
  // `loading` first), so a root recorded by another window reaches the labels. A failed read keeps
  // the last snapshot, so its rejection has nothing to report.
  const roots = useRoots();
  const lastLaunchMessage = useRef<string | null | undefined>(undefined);
  const [rootsFailed, setRootsFailed] = useState(false);
  const trackingLaunch = Boolean(onLaunchChange);
  const sessionsSettled = restSnapshot.sessionsStatus !== "loading";
  useEffect(() => {
    if (!rootsApi || !normalMode) return;
    const controller = new AbortController();
    refreshRoots(rootsApi, controller.signal).catch(() => {});
    return () => controller.abort();
  }, [rootsApi, normalMode]);
  useEffect(() => {
    if (!rootsApi || !normalMode || !sessionsSettled) return;
    const controller = new AbortController();
    refreshRoots(rootsApi, controller.signal).catch(() => {
      if (trackingLaunch && lastLaunchMessage.current !== null && !controller.signal.aborted)
        setRootsFailed(true);
    });
    return () => controller.abort();
  }, [rootsApi, sessionsSettled, normalMode, trackingLaunch]);
  // A bare App has no launch screen. Keep its original readiness signal for embedded callers.
  useEffect(() => {
    if (trackingLaunch || document.documentElement.dataset.appReady) return;
    const done = (status: ReadStatus) => status === "ready" || status === "error";
    const shellSettled =
      shell === undefined ||
      Boolean(shellSnapshot.recovery) ||
      shellSnapshot.capabilitiesStatus === "error" ||
      (shellSnapshot.capabilitiesStatus === "ready" &&
        done(shellSnapshot.settingsStatus) &&
        done(shellSnapshot.workspacesStatus));
    const settled =
      shellSettled &&
      (Boolean(shellSnapshot.recovery) ||
        (sessionsSettled &&
          appSnapshot.status !== "connecting" &&
          appSnapshot.status !== "reconnecting"));
    if (settled) document.documentElement.dataset.appReady = "true";
  }, [trackingLaunch, shell, shellSnapshot, sessionsSettled, appSnapshot.status]);
  // `startSessionIn` reads this render's `liveIds`, `sessionsBlocked` and `view`, so the Projects
  // pages reach it through a ref assigned every render, as `newSessionRef` does.
  const startSessionInRef = useRef<
    (
      root: { workspace_id: string; worktree_id: string | null },
      draft?: string,
      onlyIfStill?: boolean,
    ) => Promise<string | null>
  >(async () => "unavailable");
  // Also in's store keeps the `start` it was given for a failed row's Retry, so that call must
  // read the newest render's `liveIds`, `maxLiveSessions`, `sessionsBlocked` and `editors`.
  const startRecordedRef = useRef<
    (
      record: (id: string) => Promise<void>,
      onlyIfStill: boolean,
      draft?: string,
    ) => Promise<RootsApiError | null>
  >(async () => new RootsApiError("unavailable"));
  const sessionStart = useRef({ pending: false, mounted: true });
  useEffect(() => {
    sessionStart.current.mounted = true;
    return () => {
      sessionStart.current.mounted = false;
    };
  }, []);
  // The Projects view's own store: creations under way, each project's merge plan, git health
  // and pull requests, and the work home's storage.
  const projectsStore = useMemo(
    () =>
      rootsApi
        ? createProjectsStore(rootsApi, {
            ...(syncApi ? { sync: syncApi } : {}),
            ...(pullsApi ? { pulls: pullsApi } : {}),
            ...(storageApi ? { storage: storageApi } : {}),
          })
        : null,
    [rootsApi, syncApi, pullsApi, storageApi],
  );
  const projectsSnapshot = useSnapshot(projectsStore ?? noProjectsStore);
  const [projectsSelection, setProjectsSelection] = useState<ProjectsSelection | null>(null);
  // The last Clean up, Remove from list or removal's words above the Projects view, and the
  // worktree whose Remove worktree… card is open.
  const [projectsNote, setProjectsNote] = useState<{ text: string; alert: boolean } | null>(null);
  // First messages of new worktrees whose chat never opened, above the Projects view until the
  // user dismisses them: nothing else holds them.
  const [keptMessage, setKeptMessage] = useState("");
  // Projects sets it while its New worktree form is open.
  const newWorktreeOpen = useRef(false);
  const [removing, setRemoving] = useState<WorktreeJson | null>(null);
  const [cleanUp, setCleanUp] = useState<{
    worktreeId: string;
    name: string;
    branch: string | null;
  } | null>(null);
  // The card line: a count added to Kanban's change count, so a publish or its refresh reads the
  // cards again, and the check launcher's last `ungranted` refusal per card, keyed by vault and
  // ref, shown under that card until a later check of it is claimed.
  const [kanbanBump, setKanbanBump] = useState(0);
  const [checkNotes, setCheckNotes] = useState<ReadonlyMap<string, string>>(new Map());
  // Keep the server's answer even when Kanban isn't open or the card falls outside its dry run.
  const [awaitingStart, setAwaitingStart] = useState<ReadonlyMap<string, ReadonlySet<string>>>(
    new Map(),
  );
  // How often each card's wait ended here, so a dry run asked before a Start can't bring it back.
  const startClears = useRef(new Map<string, number>());
  const clearsOf = (vaultId: string, ref: string) =>
    startClears.current.get(JSON.stringify([vaultId, ref])) ?? 0;
  function waitForStart(vaultId: string, ref: string, waiting: boolean) {
    if (!waiting)
      startClears.current.set(JSON.stringify([vaultId, ref]), clearsOf(vaultId, ref) + 1);
    setAwaitingStart((previous) => {
      const refs = previous.get(vaultId);
      if ((refs?.has(ref) ?? false) === waiting) return previous;
      const next = new Set(refs);
      if (waiting) next.add(ref);
      else next.delete(ref);
      return new Map(previous).set(vaultId, next);
    });
  }
  // The heal runner's view of the stopped cards: which are healing, and their chips. Null while
  // the runner is unmounted (scope off, offline), so Kanban, the badge and Home keep today's
  // rule; each takes it only for its own vault (`healFor`).
  const [heal, setHeal] = useState<HealView | null>(null);
  const healFor = (workspaceId: string): HealView | null =>
    heal?.workspaceId === workspaceId ? heal : null;
  // A "Trust this project" or project Remove request: the project page remounts (its `key` takes
  // the serial) on its Settings tab, and `focus` holds until the trust button has focus.
  const [projectLanding, setProjectLanding] = useState<{
    workspaceId: string;
    serial: number;
    focus: boolean;
  } | null>(null);
  const landingFocusDone = useCallback(
    () => setProjectLanding((landing) => (landing ? { ...landing, focus: false } : landing)),
    [],
  );
  const [addingProject, setAddingProject] = useState(false);
  // Review's Send to chat reads this render's roots, listing and drafts, so the one memoized
  // object reaches them through refs assigned every render, as `startSessionInRef` does.
  const chatsInWorktreeRef = useRef<ReviewPulls["chatsIn"]>(() => []);
  const sendPullToChatRef = useRef<ReviewPulls["onSendToChat"]>(async () => "unavailable");
  const worktreePulls = useMemo<ReviewPulls | undefined>(
    () =>
      pullsApi
        ? {
            api: pullsApi,
            chatsIn: (worktreeId: string) => chatsInWorktreeRef.current(worktreeId),
            onSendToChat: (target, text) => sendPullToChatRef.current(target, text),
          }
        : undefined,
    [pullsApi],
  );
  const worktreeChecks = useMemo(
    () => (checksApi ? { api: checksApi, canRun: true } : undefined),
    [checksApi],
  );
  const worktreePreviews = useMemo(
    () => (previewsApi ? { api: previewsApi, canRun: platformKind() === "windows" } : undefined),
    [previewsApi],
  );
  // The not-signed-in card's own Sign in strip, on every OS; the server refuses where it cannot open a console.

  // Sessions with a missing-source Remove in flight: disables that record's own button while
  // its Remove runs, so no click reaches a disabled button's handler twice.
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(new Set());

  const [selectedIdState, setSelectedIdState] = useState<string | null>(() =>
    launchHandoff.kind === "target" ? launchHandoff.sessionId : null,
  );
  const selectionRef = useRef<string | null>(null);
  const selectionGeneration = useRef(0);
  const scrollBySession = useRef(new Map<string, SavedScroll>());
  const [newEditorId, setNewEditorId] = useState<string>(() => crypto.randomUUID());
  const defaultAgent = defaultChatAgent(shellSnapshot.settings?.effective["chat.default_agent"]);
  const draftProjects = useDraftProjects();
  const agentDrafts = useAgentDrafts(defaultAgent, shellSnapshot.settings?.effective);
  // New-chat keys this window minted and has not yet started: seeded with that initial id,
  // joined by each key restoreText mints, and left by handleSend's new-chat branch once it hands
  // the key to viki.actions.newSession (it has started). The pre-start chip's `enabled` offers
  // the held-pick path only for a key still in this set, so a pick of some OTHER key
  // (a closed chat this window never minted as new) gets no chip instead of a hold whose commit
  // the server can only refuse (its transcript already exists).
  const mintedRef = useRef<Set<string>>(new Set([newEditorId]));
  const emptyPaneEditors = useRef(new Map<string, string>());
  const prestarts = useRef(new Map<string, PrestartChip>());
  const [picks] = useState(() => new Map<string, Held>());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [fileFinderOpen, setFileFinderOpen] = useState(false);
  const [decisionsOpen, setDecisionsOpen] = useState(false);
  // Bumped when the inbox opens and after every recorded decision, so the section re-reads the
  // list.
  const [decisionsKey, setDecisionsKey] = useState(0);
  // The failure line of a queued decision that failed after Approvals closed, until the user
  // dismisses it or opens Approvals again, which moves it to the panel's own line (showDecisions).
  const [lateFailure, setLateFailure] = useState<string | null>(null);
  // This window's one decision line (decisionQueue.tsx), created once and handed to every
  // DecisionInbox mount, so a reopened Approvals waits behind whatever the last close is still
  // sending instead of starting a line of its own.
  const [approvalLine] = useState(decisionLine);
  const [inspecting, setInspecting] = useState<ProposalRow | null>(null);
  // Sessions whose skill hint the user dismissed (Not now) or already acted on (Make this a
  // skill), keyed by session id: SkillTurnActions reads its own session's entry.
  const [skillHintsOff, setSkillHintsOff] = useState<ReadonlySet<string>>(new Set());
  // The inbox's own line about the last hand-off: the draft was opened (`status`), or the editor
  // cap refused it (`alert`). Rendered in the panel, which is where the user is looking.
  const [inboxNote, setInboxNote] = useState<{
    text: string;
    kind: "status" | "alert";
  } | null>(null);
  // Excerpt chips belong to one exact editor; receipts keep that owner after focus changes.
  const [excerptsByEditor, setExcerptsByEditor] = useState<
    Readonly<Record<string, readonly VaultExcerptPart[]>>
  >({});
  function setEditorExcerpts(
    key: string,
    parts:
      | readonly VaultExcerptPart[]
      | ((current: readonly VaultExcerptPart[]) => readonly VaultExcerptPart[]),
  ): void {
    setExcerptsByEditor((current) => ({
      ...current,
      [key]: typeof parts === "function" ? parts(current[key] ?? []) : parts,
    }));
  }
  const sentExcerpts = useRef(
    new Map<string, { editorKey: string; parts: readonly VaultExcerptPart[] }>(),
  );
  const pendingExcerptEditors = useRef(new Set<string>());
  // The failed-or-cancelled turn Retry… is reviewing (Conversation's onRetryTurn); null closes it.
  // `select` closes it with its chat, since its button fills the box of the chat on screen.
  // `incomplete` is the view's truncated flag when the review opened, so it does not follow a
  // later change to the live view.
  const [retryTurn, setRetryTurn] = useState<{ turn: Turn; incomplete: boolean } | null>(null);
  // The inbox triage dialog (00-inbox capture filing) and the user's destination choice for
  // each capture still open in it; the dialog itself prunes a choice whose capture is gone or
  // has moved on to a new revision.
  const [triageOpen, setTriageOpen] = useState(false);
  const [triageChoices, setTriageChoices] = useState<readonly TriageChoice[]>([]);
  const [vaultFolder, setVaultFolder] = useState("");
  // The note a decision asked the Vault view to open, and how many such requests have landed.
  // `VaultBrowser` consumes `initialRef` once per mount, so each request needs a fresh mount,
  // which the counter gives it through the view's key. Entering the view any other way (the tab,
  // a tile) clears the ref and leaves the counter alone: changing the key there would remount the
  // browser and drop an unsaved note edit without asking.
  // `vault` is the one it was asked in: after a switch the new vault opens neither note nor draft.
  const [noteRequest, setNoteRequest] = useState<{
    ref: string;
    vault: string | null;
    mount: number;
    draft?: NoteDraft;
  }>({
    ref: "",
    vault: null,
    mount: 0,
  });
  const capabilitiesAvailable = Boolean(nativeAssetsApi || inventoryApi || profileApi);
  const botsAvailable =
    Boolean(botsApi && profileApi && profileLaunchApi) &&
    commandFor("bots.open", shellSnapshot).enabled;
  // Kanban keeps its rail slot, held disabled, until the capabilities arrive, so the destinations
  // after it do not move and an early click cannot be silently refused.
  const botsInRail =
    botsAvailable ||
    (Boolean(shell && botsApi && profileApi && profileLaunchApi) &&
      shellSnapshot.capabilities === null);
  const projectsOn = Boolean(codeApi && rootsApi);
  // Vault, Agents, Routines, Projects and Capabilities come back only with their client: without it the view
  // renders nothing.
  const [nav, setNav] = useState<Navigation>(() =>
    launchHandoff.kind !== "none"
      ? CHAT_NAVIGATION
      : storedNavigation([
          "settings",
          "data",
          ...(vaultApi ? (["vault"] as const) : []),
          ...(profileApi ? (["agents"] as const) : []),
          ...(routinesApi ? (["routines"] as const) : []),
          ...(projectsOn ? (["projects"] as const) : []),
          ...(contextApi ? (["context"] as const) : []),
          ...(capabilitiesAvailable ? (["capabilities"] as const) : []),
          ...(messagingApi ? (["messaging"] as const) : []),
          ...(botsApi && profileApi && profileLaunchApi ? (["bots", "kanban"] as const) : []),
          ...(decisionApi ? (["decision"] as const) : []),
        ]),
  );
  const currentNavigation = useRef(nav);
  const applyNavigation = useCallback((next: Navigation) => {
    currentNavigation.current = next;
    setNav(next);
  }, []);
  const [botChat, setBotChat] = useState<{
    sessionId: string;
    botId: string;
    bot: BotRow;
    main: boolean;
    threadTitle?: string;
    role: string | null;
    workspaceGeneration: number;
  } | null>(null);
  // The chat whose Bot resolution ended without a Bot (`botChat`'s effect gave up or failed), so a
  // chat a session row names as a Bot's stops waiting for its Home and shows the plain one.
  const [botGaveUp, setBotGaveUp] = useState<string | null>(null);
  const backReasonId = useId();
  const navigationHistory = useRef<NavigationHistory>([]);
  const vaultNavigation = useRef<VaultNavigationHandle | null>(null);
  const vaultSnapshots = useRef(new WeakMap<NavigationContext, VaultNavigationSnapshot>());
  const [vaultRestore, setVaultRestore] = useState<VaultNavigationSnapshot | null>(null);
  const registerVaultNavigation = useCallback((handle: VaultNavigationHandle) => {
    vaultNavigation.current = handle;
    return () => {
      if (vaultNavigation.current === handle) vaultNavigation.current = null;
    };
  }, []);
  const pageBack = useRef<{ element: HTMLButtonElement; navigation: Navigation } | null>(null);
  const openerIdentities = useRef(new WeakMap<HTMLElement, NavigationOpenerIdentity>());
  const pendingBack = useRef<{ navigation: Navigation; context: NavigationContext } | null>(null);
  const historyRecovery = useRef(shellSnapshot.recovery);
  useEffect(() => {
    if (historyRecovery.current === shellSnapshot.recovery) return;
    navigationHistory.current = [];
    historyRecovery.current = shellSnapshot.recovery;
  }, [shellSnapshot.recovery]);
  // The Appearance page's live preview, above the committed document. null = nothing to override.
  const [appearancePreview, setAppearancePreview] = useState<AppearanceValues | null>(null);
  // A stale-revision panel the user has already answered. Compared by identity with the error
  // the import panel is still holding, which is the only thing that can close it from here.
  const [dismissedConflict, setDismissedConflict] = useState<ShellApiError | null>(null);
  // Below 800px the left rail is a drawer and below 1280px the right one is. The JS
  // mode is the single source of truth (a closed drawer is unmounted), and every action that
  // takes the user somewhere else closes the drawer first so no two modals ever coexist.
  const layout = useLayoutMode();
  const [drawer, setDrawer] = useState<"left" | "right" | null>(null);
  // Where the header's running-agents pill sends the user: the right rail's own list, scrolled
  // and focused there when it is already docked, else the drawer showRuns also opens.
  const agentsList = useRef<HTMLElement | null>(null);
  const [runsFocus, setRunsFocus] = useState(0);
  const [rightRailRequest, setRightRailRequest] = useState(0);
  // Local refusal or an unconfirmed control result leaves the editor text available for review.
  const [sendRefusals, setSendRefusals] = useState<Readonly<Record<string, string | null>>>({});
  const onNotSent = useCallback(
    (key: string) =>
      setSendRefusals((current) => ({
        ...current,
        [key]: current[key] ?? "This message wasn't sent. Its text is in the send history.",
      })),
    [],
  );
  const outgoing = useOutgoing(appSnapshot.sessions, durable, onNotSent);
  const [rightRailPanel, setRightRailPanel] = useState<RailTabId>("home");
  const [codeRailVisited, setCodeRailVisited] = useState(false);
  const codeRailId = useId();
  const [codeRequest, setCodeRequest] = useState<CodeOpenRequest | null>(null);
  const currentCodeRequest = useRef(codeRequest);
  const currentCodeApi = useRef(codeApi);
  currentCodeApi.current = codeApi;
  const codeOpener = useRef<HTMLElement | null>(null);
  const codeCloseFocus = useRef<"opener" | "composer" | null>(null);
  useLayoutEffect(() => {
    if (codeRequest && codeRequest.api !== codeApi && currentCodeRequest.current === codeRequest) {
      currentCodeRequest.current = null;
      setCodeRequest(null);
    }
  }, [codeApi, codeRequest]);
  useLayoutEffect(() => {
    if (codeRequest || !codeCloseFocus.current) return;
    const focus = codeCloseFocus.current;
    codeCloseFocus.current = null;
    const composer = focusedMessageBox();
    const candidates =
      focus === "composer"
        ? [composer]
        : [
            codeOpener.current,
            document.querySelector<HTMLElement>('button[aria-label="VIKI panel"]'),
            document.getElementById(`${codeRailId}-tab-files`),
            composer,
          ];
    candidates
      .find((element) => element && eligibleNavigationOpener(element))
      ?.focus({
        preventScroll: true,
      });
  }, [codeRequest, codeRailId]);
  // Armed by the row menu's Fork or a BlockedCard's Continue in a fork: the session to fork from.
  // Arming creates an independent editor; its first send admits the fork target before
  // saving and submitting the exact text through the durable service.
  const [forks, setForks] = forkDrafts.useForkDrafts();
  const forkArmedFrom = forks.armed;
  // Empty panes have a null session id, which also matches a disarmed fork's source.
  const forkEditorId = forkArmedFrom === null ? null : (forks.editors.get(forkArmedFrom) ?? null);
  const currentForkEditor = useRef(forkEditorId);
  currentForkEditor.current = forkEditorId;
  function hasForkContent(key: string): boolean {
    const draft = editors.getSnapshot().editors[key];
    return Boolean(draft?.text || draft?.attachments.length || excerptsByEditor[key]?.length);
  }
  // Each session's profile binding, as far as this window knows it: bound (the identity it runs
  // as, or null only when the server's answer omits it), "unbound" (the inspection answered 404
  // `not_found`, or this window minted the id for a plain chat), or no entry while unknown (no
  // answer yet, or a failed read). A recorded session never goes back to unknown, and a later 404
  // never unbinds it: a bound chat keeps what it ran as, even if the profile is later revised. A
  // later successful inspection records bound, keeping a known identity when it names none. Both
  // callbacks are stable (`useCallback`, no deps) because `ProfileSessionReview`'s effect re-runs
  // whenever either changes. The new-chat editor's first id is minted here, so it starts unbound.
  const [bindings, setBindings] = useState<
    ReadonlyMap<string, ProfileSessionIdentity | null | "unbound">
  >(() => new Map([[newEditorId, "unbound"]]));
  const handleProfileSession = useCallback(
    (sessionId: string, sessionIdentity: ProfileSessionIdentity | null) => {
      setBindings((prev) => {
        const prior = prev.get(sessionId);
        const next = new Map(prev);
        next.set(sessionId, sessionIdentity ?? (typeof prior === "object" ? prior : null));
        return next;
      });
    },
    [],
  );
  const handleUnboundSession = useCallback((sessionId: string) => {
    setBindings((prev) => (prev.has(sessionId) ? prev : new Map(prev).set(sessionId, "unbound")));
  }, []);
  const botThreads = useMemo(
    () =>
      createBotThreadStore({
        viki,
        editors,
        durable,
        api: botsApi,
        profiles: profileApi,
        launch: profileLaunchApi,
        agentOf: (id) => botAgentOf(shellStore.getSnapshot(), id),
        canRun: (workspaceId) => {
          const current = shellStore.getSnapshot();
          return (
            current.workspaces?.active_id === workspaceId &&
            commandFor("bots.open", current).enabled &&
            (commandFor("session.new", current).enabled ||
              ACCOUNT_AGENTS.some((agent) => current.capabilities?.features[agent] === true))
          );
        },
        onPrepared: (preview) => {
          handleProfileSession(preview.session_id, preview.identity ?? null);
          markBotSession(preview.session_id, preview.profile_id);
        },
      }),
    [
      viki,
      editors,
      durable,
      botsApi,
      profileApi,
      profileLaunchApi,
      handleProfileSession,
      markBotSession,
      shellStore,
    ],
  );
  const botThreadSnapshot = useSnapshot(botThreads);
  useEffect(() => () => botThreads.dispose(), [botThreads]);
  // The Agents view's own tab: which of its two sections is on screen. Reset never happens on
  // its own — leaving Agents keeps the last section picked, the same way Settings keeps its page.
  const [agentsSection, setAgentsSection] = useState<AgentsSectionId>("profiles");
  const attemptedForks = useRef(new Set<string>());
  const sendingKeys = useRef(new Set<string>());
  const [sendingFork, setSendingFork] = useState<string | null>(null);
  // A draft can become an open session before its first mode is confirmed.
  const firstModes = useRef(new Map<string, { generation: string | null; mode: string }>());
  const [modePending, setModePending] = useState<ReadonlySet<string>>(() => new Set());
  const [modePicks] = useState(createModePicks);
  // Editor keys whose task split (BotTaskSplit) is still starting its threads: that composer
  // holds Send, as while it submits, until the chain ends, whatever the window shows meanwhile.
  const [splitting, setSplitting] = useState<ReadonlySet<string>>(new Set());
  // Set when a new session is refused at the limit; cleared by the toast's own dismiss control or by a later
  // "New session" that succeeds because a slot is free again — never by a row's own Close, which
  // can still be refused and so proves nothing on its own about the count.
  const [toastOpen, setToastOpen] = useState(false);
  const [renameSessionId, setRenameSessionId] = useState<string | null>(null);
  // A shared thread's tab menu: the thread being renamed, and the one asked to be removed.
  const [renamingThread, setRenamingThread] = useState<string | null>(null);
  const [removingThread, setRemovingThread] = useState<{
    id: string;
    title: string;
    hasDraft: boolean;
  } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  // Why the store refused a removal the confirmation was open for; the dialog stays and says it.
  const [removeError, setRemoveError] = useState<string | null>(null);
  // Set by `openLimitSetting` below for `SettingsView` to focus once the field it names
  // actually renders; cleared by that view's own `onFocusKeyUsed` once it does. Scoped to the
  // one navigation that set it by `limitFocusNav` below — without that, a key set while the
  // document is still loading would survive a page change or a trip out of Settings and fire
  // later, focus and scroll jumping on a visit that never asked for either.
  const [limitFocusKey, setLimitFocusKey] = useState<string | null>(null);
  // The `nav` object `limitFocusKey` was set under (every `navigate()` call, including a page
  // change within Settings — `onPage` below — produces a new one). Read only alongside `nav`
  // at render time, never by itself: a stale key under a `nav` no longer current is the same as
  // no key at all.
  const limitFocusNav = useRef<Navigation | null>(null);

  // The sessions THIS window asked the server to start eagerly, which it does for a brand-new
  // id and never for an existing transcript. They hold a slot from the click, not from the
  // session.started frame that confirms it several milliseconds later — see liveSessionIds.
  const startedHereRef = useRef<Set<string>>(new Set());

  // What Alt+N / Ctrl+Shift+O call — see the keydown effect below. A ref because that listener is
  // installed once and this must still call the freshest `handleNewSession`, which closes over
  // `liveIds` and changes identity every render.
  const newSessionRef = useRef<() => void>(() => {});
  // What Alt+Shift+N calls, the same way: true when the New menu is drawn and opens.
  const newTerminalRef = useRef<() => boolean>(() => false);
  // A project page's `onRaiseLimit` reaches this render's `navigate` and focus-setting the same
  // way its `onStartSession` reaches `startSessionInRef`.
  const openLimitSettingRef = useRef<() => void>(() => {});
  // The same pattern for the two shortcuts: Ctrl+, runs one command, Escape leaves a view and
  // reports whether it did anything (so the key is only swallowed when it was).
  const commandRef = useRef<(id: CommandId) => void>(() => {});
  const escapeRef = useRef<() => boolean>(() => false);
  // Ctrl+F opens the chat's own tools panel and focuses its search field, but only when the
  // chat view owns it; elsewhere the browser's own find runs instead.
  const findRef = useRef<(target: EventTarget | null) => boolean>(() => false);
  // Alt+1…9 select the nth tab of the strip as shown and report whether a tab was there.
  const selectTabAtRef = useRef<(position: number) => boolean>(() => false);
  // Ctrl+\ ("split"), Ctrl+1…4 (that pane) and Alt+W ("close") act on the panes and report
  // whether they did.
  const paneKeyRef = useRef<(key: "split" | "close" | number) => boolean>(() => false);
  // Ctrl+P (Cmd+P on macOS) opens the file finder on the chat's project and reports whether it
  // did, so the browser's own Print runs wherever the finder has nothing to search.
  const fileFinderRef = useRef<() => boolean>(() => false);

  useEffect(() => {
    restStore.start();
    return () => restStore.stop();
  }, [restStore]);

  useEffect(() => {
    shellStore.start();
    return () => shellStore.stop();
  }, [shellStore]);

  // Recovery is a launch-long fact, so the flag never clears: a window serving
  // `create_recovery_app` mounts no /ws, /api/sessions, /api/rails, /api/v2/drafts or
  // /api/v2/commands route, and every request that leaves after this point can only collect a
  // 404 and paint an error the user can do nothing about.
  const durableSuspended = useRef(false);
  useEffect(() => {
    if (!shellSnapshot.recovery) return;
    durableSuspended.current = true;
    restStore.stop();
    viki.client.close();
  }, [shellSnapshot.recovery, restStore, viki]);

  // Entered once per launch, the first time all three facts are known together. The ref is set
  // whether or not the view was entered, because leaving the three cards with Escape changes
  // none of the three facts: without it, the next commit of any of the three documents — a
  // reconnect re-reading capabilities, even the `loading` patch a failing read commits first —
  // would throw the user back into onboarding from the chat, or reset an open create/open form
  // to the cards mid-typing. ("Set up later" needs no ref: its PATCH falsifies the third fact.)
  const onboardingDecided = useRef(false);
  useEffect(() => {
    if (onboardingDecided.current) return;
    if (launchHandoff.kind !== "none") {
      onboardingDecided.current = true;
      return;
    }
    const capabilities = shellSnapshot.capabilities;
    const workspaces = shellSnapshot.workspaces;
    const settings = shellSnapshot.settings;
    if (capabilities === null || workspaces === null || settings === null) return;
    onboardingDecided.current = true;
    if (
      capabilities.workspace.chat_only &&
      workspaces.workspaces.length === 0 &&
      settings.effective["onboarding.completed"] !== true
    )
      applyNavigation({
        ...currentNavigation.current,
        view: "onboarding",
        onboardingMode: "choose",
      });
  }, [applyNavigation, shellSnapshot, launchHandoff]);

  useEffect(() => {
    rememberNavigation(nav);
  }, [nav]);

  // The committed appearance, or the Appearance page's preview while that page is open: leaving
  // the page hands back null and this effect re-runs with the document's own values.
  const prefersLight = usePrefersLight();
  const launchAppearance = useRef(onLaunchAppearance);
  useEffect(() => {
    applyAppearance(
      appearancePreview ?? appearanceFromSettings(shellSnapshot.settings),
      prefersLight,
    );
    if (shellSnapshot.settings && launchAppearance.current) {
      launchAppearance.current();
      launchAppearance.current = undefined;
    }
  }, [appearancePreview, shellSnapshot.settings, prefersLight]);

  useEffect(() => {
    // Read once, with the listener: macOS additions below are additive only, so Windows and
    // Linux (mac === false) fall through every `mac && …` term unchanged.
    const mac = isMac();
    function onKeyDown(event: KeyboardEvent): void {
      if (document.querySelector('[aria-modal="true"]')) return;
      // A focused terminal keeps every key but the chords its screen lets through (`isAppChord`):
      // Escape, Ctrl+C and Ctrl+\ are the terminal's own.
      if (isTerminalTarget(event.target) && !isAppChord(event, mac)) return;
      // A keystroke that is still being composed is not a command. `keyCode` 229 has to wait for
      // the session chords: macOS also gives it to Option+N, a dead key.
      if (event.isComposing) return;
      const key = event.key.toLowerCase();
      // A Mac's own text keys: Control+K deletes to the end of the line, Control+F moves on by one
      // character. The app's chords there are Command's.
      if (
        mac &&
        event.ctrlKey &&
        !event.metaKey &&
        (key === "k" || key === "f") &&
        isTextEntryTarget(event.target) &&
        !isTerminalTarget(event.target)
      )
        return;
      // Shift or CapsLock resolves event.key to "K", not "k" — the modifier held is still
      // Ctrl either way, so the letter is matched case-insensitively.
      if ((event.ctrlKey || (mac && event.metaKey)) && key === "k") {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      // Both new-session chords match the button. The listener installs once, so it reads the
      // current action through a ref; Ctrl+Shift+O can be consumed by Edge, while Alt+N is not.
      // Each chord excludes the OTHER's modifier rather than merely requiring its own. Without
      // that, Ctrl+Alt+Shift+O matches both, and — on the layouts where AltGr reports itself as
      // ctrlKey+altKey — typing an AltGr character containing "n" would open a session.
      // Alt+Shift+N opens the New menu, read by physical key like the screen's own rule; Alt+N
      // needs Shift up, so the two never overlap.
      if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "KeyN"
      ) {
        if (newTerminalRef.current()) event.preventDefault();
        return;
      }
      const altN = event.altKey && !event.ctrlKey && !event.shiftKey && key === "n";
      // macOS turns Option+N into a dead key, so `event.key` never settles on "n" there; its
      // physical code is matched instead, mac-only so Windows and Linux keep matching the letter.
      // Skipped on a text-entry target: elsewhere Option+N still opens a session, but a
      // focused input, textarea or contenteditable element gets its dead key (ñ, ã, õ) instead.
      const macAltN =
        mac &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.code === "KeyN" &&
        !isTextEntryTarget(event.target);
      const ctrlShiftO =
        (event.ctrlKey || (mac && event.metaKey)) && event.shiftKey && !event.altKey && key === "o";
      if (altN || macAltN || ctrlShiftO) {
        event.preventDefault();
        // A held key is one press, not a new session per repeat.
        if (!event.repeat) newSessionRef.current();
        return;
      }
      if (event.keyCode === 229) return;
      if (isFileFinderKey(event, mac)) {
        if (!event.defaultPrevented && fileFinderRef.current()) event.preventDefault();
        return;
      }
      if (
        (event.ctrlKey || (mac && event.metaKey)) &&
        !event.altKey &&
        !event.shiftKey &&
        key === "f"
      ) {
        if (!event.defaultPrevented && findRef.current(event.target)) event.preventDefault();
        return;
      }
      if ((event.ctrlKey || (mac && event.metaKey)) && !event.altKey && event.key === ",") {
        event.preventDefault();
        commandRef.current("settings.open");
        return;
      }
      // Ctrl+\ is read by `event.key`, so a JIS keyboard's Yen or Ro key that types "\" works too.
      // Ctrl+1…4 and Alt+W go by physical code, like Alt+digit; on macOS, Option+W in a text field
      // types its character instead, and a held Alt+W closes one tab, not one per repeat.
      const primary = (event.ctrlKey || (mac && event.metaKey)) && !event.altKey;
      const paneDigit = /^Digit([1-4])$/.exec(event.code);
      let paneKey: "split" | "close" | number | null = null;
      if (primary && event.key === "\\" && !event.repeat) paneKey = "split";
      else if (primary && !event.shiftKey && paneDigit) paneKey = Number(paneDigit[1]);
      else if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "KeyW" &&
        !event.repeat &&
        !(mac && isTextEntryTarget(event.target))
      )
        paneKey = "close";
      if (paneKey !== null) {
        if (paneKeyRef.current(paneKey)) event.preventDefault();
        return;
      }
      // Alt+1…8 select that tab and Alt+9 the last. Read by physical code so Option works on macOS,
      // and left alone in a field that takes typed text or a select that takes the key itself.
      const tabDigit = /^Digit([1-9])$/.exec(event.code);
      if (
        tabDigit &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !isTextEntryTarget(event.target) &&
        !(event.target instanceof HTMLSelectElement)
      ) {
        if (selectTabAtRef.current(Number(tabDigit[1]))) event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        if (
          event.defaultPrevented ||
          event.repeat ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.shiftKey ||
          (isTextEntryTarget(event.target) && !isTurnSelectBox(event.target)) ||
          event.target instanceof HTMLSelectElement
        )
          return;
        // The app menu is a menu, not a dialog, so the modal guard above does not cover it; it
        // closes itself on Escape and the view must not move out from under that.
        if (document.querySelector('[role="menu"], .dloop-panel .resize-handle[data-dragging]'))
          return;
        if (escapeRef.current()) event.preventDefault();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const gitObservation = observeGit(rails?.git, restSnapshot.railsStatus);
  const gitDirty = gitObservation.state === "known" && (gitObservation.dirty ?? 0) > 0;
  const viewUnsaved = useHasUnsavedWork();
  // `terminals`' own `terminal.list` subscription. Without the client this stays idle.
  const terminalsSnapshot = useSnapshot(terminals ?? noTerminalsStore);
  const blockUnload =
    viewUnsaved ||
    keptMessage !== "" ||
    unsavedWork(appSnapshot) ||
    terminalAtWork(terminalsSnapshot.rows) ||
    botThreadSnapshot.threads.some(hasUnsent) ||
    Object.values(excerptsByEditor).some((parts) => parts.length > 0) ||
    Object.values(editorSnapshot.editors).some(
      (entry) =>
        entry.submitting ||
        entry.pendingCommand !== null ||
        entry.status === "saving" ||
        ((entry.text !== "" || entry.attachments.length > 0 || entry.revision > 0) &&
          entry.status !== "saved"),
    );

  // A ref, not derived state: "has the socket ever been open" must stay true after a drop, which
  // is exactly when it is read — derived state computed fresh each render would read back false
  // right when it matters.
  const everOpenRef = useRef(false);
  if (appSnapshot.status === "open") everOpenRef.current = true;

  useEffect(() => {
    if (!blockUnload) return;
    function onBeforeUnload(event: BeforeUnloadEvent): void {
      // Verified against real Edge (152.0.4191.66), not assumed: preventDefault() alone
      // prompts there, and the legacy `returnValue` string prompts only when non-empty (an
      // empty string, unlike a merely-falsy one, does nothing) — some older Chromium-family
      // engines still key off it, so both are set, deliberately, not as one covering the other.
      event.preventDefault();
      event.returnValue = "leave without saving?";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [blockUnload]);

  // A per-launch token the server has refused must not be replayed by the next reload.
  useEffect(() => {
    if (appSnapshot.status !== "unauthorized") return;
    try {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // storage refused (private mode, quota): nothing more to clear
    }
  }, [appSnapshot.status]);

  /** Whether `id` may reach a chat sink (`select`, `openSession`, `openSessionWindow`): not a
   * file, terminal or thread tab id, and not a shared thread's own id, which this window's thread
   * tabs or thread store name. A thread's id is a UUID like a chat's, and the server creates and
   * starts a chat for a session id it does not know. */
  function chatSinkAllowed(id: string): boolean {
    return (
      isChatTab(id) &&
      !newestPanes.current.drafts?.[id] &&
      threadTabOf(newestPanes.current, id) === undefined &&
      !botThreads.getSnapshot().threads.some((thread) => thread.id === id)
    );
  }

  /** What stands in front of the panes, a saved copy or the middle file preview, closes: whatever
   * the user chose to see is in a pane behind it. */
  function uncoverPanes(): void {
    setArchiveOpen(null);
    selectCodeRequest(null);
  }

  function clearSelection(): void {
    setSelectedTurns(new Set());
    setSelectMode(false);
  }

  /** Every deliberate selection goes through here, so the window remembers one thing and one
   * thing only: what the user last chose to look at. With no chat, `editorShown` is the draft it shows. */
  function select(sessionId: string | null, draftTab?: string, editorShown = newEditorId): void {
    if (sessionId !== null && (archivingNow.current.has(sessionId) || !chatSinkAllowed(sessionId)))
      return;
    if (sessionId !== null) viki.actions.keepSession?.(sessionId);
    selectionGeneration.current += 1;
    if (sessionId !== null && panes.restored !== restoredSeen.current)
      restorationVisits.current.add(sessionId);
    restoreRef.current = null;
    // A deliberate choice records itself below, so the launch target's own recording is done with.
    handoffRecorded.current = true;
    setHandoffActive(false);
    explicitVisit.current = sessionId
      ? {
          id: sessionId,
          requestId: viki.store.getSnapshot().sessions[sessionId]?.requestId ?? null,
        }
      : null;
    setVisitSerial((value) => value + 1);
    uncoverPanes();
    if (selectionRef.current !== sessionId) {
      setCardTarget(null);
      clearSelection();
      setTurnJump(undefined);
      setRefusalNote(null);
      setRetryTurn(null);
    }
    selectionRef.current = sessionId;
    setSelectedIdState(sessionId);
    rememberSelection(sessionId);
    updatePanes((layout) => {
      // The landing editor has no tab. Keep it on the strip when leaving a draft,
      // including one with only a project, agent, account, mode or model selected, unless an
      // empty pane still shows it. `selectedTab` names a draft whose tab was closed just now,
      // which stays closed.
      const show = (l: PaneLayout) =>
        draftTab ? openDraftIn(l, draftTab) : openChatIn(l, sessionId);
      const keepLanding =
        selectedIdState === null &&
        selectedTab === null &&
        (sessionId !== null || editorShown !== newEditorId) &&
        mintedRef.current.has(newEditorId) &&
        !layout.drafts?.[newEditorId] &&
        !paneGroups(show(layout)).some(
          (group) =>
            group.active === null && emptyPaneEditors.current.get(group.id) === newEditorId,
        ) &&
        (hasForkContent(newEditorId) ||
          draftProjects.choices.has(newEditorId) ||
          picks.has(newEditorId) ||
          agentDrafts.holds(newEditorId));
      return show(keepLanding ? openDraftIn(layout, newEditorId) : layout);
    });
  }

  // Read once per page load, then consumed. `undefined` means "not read yet"; null means there is
  // nothing to restore, which is also what it becomes the moment the restore succeeds or the
  // user selects something on their own.
  const restoreRef = useRef<string | null | undefined>(undefined);
  const botRestoreAttempted = useRef<AbortSignal | null>(null);
  const [botRestoreDone, setBotRestoreDone] = useState(false);
  if (restoreRef.current === undefined)
    restoreRef.current = launchHandoff.kind === "none" ? storedSelection() : null;

  // Derived, not stored: once the selected view leaves the app snapshot (the session closed),
  // this naturally reads back as null on the very next render — no extra effect needed.
  const selectedId =
    selectedIdState !== null && appSnapshot.sessions[selectedIdState] ? selectedIdState : null;
  // A closed chat stays the selection, so the new-chat editor's tab is not the one in front then.
  const selectedTab =
    selectedId ??
    (selectedIdState === null && panes.layout.drafts?.[newEditorId] ? newEditorId : null);
  const selectedView = selectedId ? appSnapshot.sessions[selectedId] : undefined;
  const { replyLanded, liveTurn } = turnCues(selectedView?.turns);
  const [mcpTrigger, setMcpTrigger] = useState<HTMLButtonElement | null>(null);
  const [mcpRevision, setMcpRevision] = useState(0);
  function accountApi<A extends ChatAgent>(agent: A) {
    if (hasOwnAccount(agent) && shellSnapshot.capabilities?.features[agent] !== true)
      return undefined;
    return accountApis?.[agent];
  }
  const signIn = accountApi("claude");
  function agentReady(agent: ChatAgent): boolean {
    return (
      !hasOwnAccount(agent) ||
      (accountApi(agent) !== undefined &&
        shellSnapshot.capabilities?.storage.state === "ready" &&
        shellSnapshot.capabilities.workspace.active?.root_available === true &&
        !shellSnapshot.recovery)
    );
  }
  const choosesAgent = ACCOUNT_AGENTS.some(agentReady);
  function chatAgentOf(id: string): ChatAgent {
    return sessionAgent(id, appSnapshot.sessions[id], restSnapshot.sessions);
  }
  const selectedAgent = selectedId ? chatAgentOf(selectedId) : agentDrafts.agent(newEditorId);
  function authError(agent: AccountAgent) {
    if (selectedAgent !== agent) return undefined;
    return (
      selectedView?.turns
        .at(-1)
        ?.blocks.findLast(
          (block) =>
            block.kind === "notice" && block.tone === "error" && block.subject === "not_logged_in",
        ) ?? (selectedView?.error?.code === "not_logged_in" ? selectedView.error : undefined)
    );
  }
  // The @ menu says whether an agent is signed in, so its account is read while it is up.
  const [mentioning, setMentioning] = useState(false);
  function watchAccount(agent: AccountAgent) {
    return (
      (nav.view === "settings" && (nav.page === "providers" || nav.page === "chat")) ||
      (((nav.view === "settings" && nav.page === "bots") ||
        (nav.view === "bots" && botsSection === "profiles")) &&
        botsRunOn(shellSnapshot, agent)) ||
      (nav.view === "chat" && mentioning && CHAT_CAPABILITIES[agent].worker) ||
      (nav.view === "chat" &&
        (selectedAgent === agent ||
          (selectedId !== null && nextAgents.get(selectedId)?.agent === agent) ||
          // A stopped chat's card offers an agent only once its account is known, in the pane beside
          // too. Its own reason, so that going on to that agent's chat still checks again.
          (Object.values(appSnapshot.sessions).some(
            (session) => session.rateLimit?.status === "rejected",
          ) &&
            "limit")))
    );
  }
  const accounts: Record<AccountAgent, AgentAccount> = {
    codex: useAgentAccount(accountApi("codex"), watchAccount("codex"), authError("codex")),
    copilot: useAgentAccount(accountApi("copilot"), watchAccount("copilot"), authError("copilot")),
  };
  const selectedAccount = hasOwnAccount(selectedAgent) ? accounts[selectedAgent] : undefined;
  const handOverReasons: Partial<Record<ChatAgent, string | undefined>> = {
    claude: claudeBlockedReason(shellSnapshot.capabilities?.provider.claude),
  };
  const enabledApis: AccountApis = signIn ? { claude: signIn } : {};
  const enabledAccounts: Partial<Record<AccountAgent, AgentAccount>> = {};
  const accountModels: Partial<
    Record<AccountAgent, readonly import("./protocol").CodexModelOption[]>
  > = {};
  for (const agent of ACCOUNT_AGENTS) {
    const api = accountApi(agent);
    if (!api) continue;
    enabledApis[agent] = api;
    enabledAccounts[agent] = accounts[agent];
    handOverReasons[agent] = accountBlockedReason(accounts[agent].status?.state);
    accountModels[agent] = accounts[agent].status?.models ?? [];
  }
  const botAgents = useBotAgents(shellStore, shellSnapshot, enabledAccounts, () =>
    navigate({ view: "settings", page: "providers" }),
  );
  // One list of saved connections for the marks and tooltips of every open chat; the Composer
  // keeps its own call for the chat in front. Read only while some chat runs on a connection.
  const customChatOpen = Object.values(appSnapshot.sessions).some(
    (view) => view.info !== null && isConnectionModel(view.info.model),
  );
  const connectionLabels = useConnectionLabels(
    customChatOpen,
    shellSnapshot.settings?.revision ?? null,
  );
  /** What chat `id` runs on: its model, the saved connection's name when it has one, and the
   * words for a tooltip or Home line (null while its `info` has not arrived). */
  const chatRunsOn = (id: string) => {
    const info = appSnapshot.sessions[id]?.info ?? null;
    const model = info?.model ?? null;
    const provider = chatAgentOf(id);
    const savedModel = model ?? appSnapshot.sessions[id]?.savedModel ?? null;
    return {
      model,
      provider,
      connection: model ? connectionName(model, connectionLabels.labels) : null,
      runsOn: !CHAT_CAPABILITIES[provider].connectedModels
        ? [
            agentLabel(provider),
            info?.models.find((item) => item.value === savedModel)?.label ?? savedModel,
          ]
            .filter(Boolean)
            .join(" · ")
        : info
          ? runsOn(info.model, info.effort, info.models, connectionLabels.labels)
          : null,
    };
  };
  const chatWho = (id: string): LiveNowWho => {
    const { model, connection, provider } = chatRunsOn(id);
    const before = rowAgents(provider, chats.partsOf(id)).slice(1);
    return { kind: "chat", model, connection, provider, ...(before.length ? { before } : {}) };
  };
  const [cardTarget, setCardTarget] = useState<{
    sessionId: string;
    toolUseId: string;
    request: number;
  } | null>(null);
  const cardTargetSerial = useRef(0);
  // Half-made answers by request, kept while their card is not on screen.
  const [answerDrafts] = useState(createAnswerDrafts);
  useEffect(() => {
    const open = Object.values(appSnapshot.sessions).flatMap((held) => held.cards.map(requestId));
    answerDrafts.keep(new Set(open));
  }, [answerDrafts, appSnapshot.sessions]);
  // An answered card disables its buttons and leaves, and the focus would drop to the page. It goes
  // to the next card itself, never to a button: a held Enter must not answer an unread request.
  const answeredCard = useRef<{ sessionId: string; request: string; column: Element } | null>(null);
  function rememberAnswered(card: Card, sessionId: string): void {
    const column = document.activeElement?.closest(".card-column");
    answeredCard.current = column ? { sessionId, request: requestId(card), column } : null;
  }
  useEffect(() => {
    const answered = answeredCard.current;
    if (!answered) return;
    const open = appSnapshot.sessions[answered.sessionId]?.cards ?? [];
    if (open.some((card) => requestId(card) === answered.request)) return;
    answeredCard.current = null;
    if (document.activeElement !== document.body || selectionRef.current !== answered.sessionId)
      return;
    // With the last card the column leaves too, still holding it.
    const next = answered.column.isConnected
      ? answered.column.querySelector<HTMLElement>(".card")
      : null;
    (next ?? focusedMessageBox())?.focus({ preventScroll: true });
  }, [appSnapshot.sessions]);
  // A file dropped where nothing takes it would open in place of the app.
  useEffect(() => {
    const refuse = (event: globalThis.DragEvent): void => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      const { target } = event;
      if (target instanceof HTMLInputElement && target.type === "file") return;
      // The note editor takes a dropped file's text itself.
      if (target instanceof HTMLElement && target.isContentEditable) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
  // The Kanban card a row of what waits leads to, until the user leaves Kanban.
  const [cardFocus, setCardFocus] = useState<{ ref: string; serial: number } | null>(null);
  useEffect(() => {
    if (nav.view !== "kanban") setCardFocus(null);
  }, [nav.view]);
  useEffect(() => {
    if (
      cardTarget &&
      (nav.view !== "chat" ||
        selectedId !== cardTarget.sessionId ||
        !appSnapshot.sessions[cardTarget.sessionId]?.cards.some(
          (card) => card.data.tool_use_id === cardTarget.toolUseId,
        ))
    )
      setCardTarget(null);
  }, [cardTarget, nav.view, selectedId, appSnapshot.sessions]);
  // The Bot whose MCP switches gate the chat in front, for the Connectors tab. The server gates a
  // session by its saved Bot identity (`bot_memory` on its binding; `BotLearning.fence`), so that
  // names the Bot here: a chat that is only listed under a Bot by profile and vault is not gated,
  // and neither the session list nor `botHere` tells the two apart. Read while the tab is
  // selected in the chat view, the one view that shows the right sidebar.
  const [gateBot, setGateBot] = useState<{ sessionId: string; botId: string } | null>(null);
  useEffect(() => {
    if (!profileLaunchApi || !selectedId || rightRailPanel !== "connectors" || nav.view !== "chat")
      return;
    const controller = new AbortController();
    const sessionId = selectedId;
    profileLaunchApi.inspect(sessionId, controller.signal).then(
      (binding) => {
        if (controller.signal.aborted) return;
        const botId = runsProfile(binding.runtime) ? binding.bot_memory?.bot_id : undefined;
        setGateBot(botId ? { sessionId, botId } : null);
      },
      () => {
        if (!controller.signal.aborted) setGateBot(null);
      },
    );
    return () => controller.abort();
  }, [profileLaunchApi, selectedId, rightRailPanel, nav.view]);
  useEffect(() => {
    setBotChat(null);
    setBotGaveUp(null);
    if (!botsApi || !botsAvailable || nav.view !== "chat" || !selectedId) return;
    const controller = new AbortController();
    const sessionId = selectedId;
    const workspaceGeneration = activeWorkspaceEpoch;
    // Every way this run ends without a Bot calls this, so `botPending` never outlives the run.
    const gaveUp = () => {
      if (!controller.signal.aborted && activeWorkspaceGeneration.current === workspaceGeneration)
        setBotGaveUp(sessionId);
    };
    botsApi.list(controller.signal).then(async (answer) => {
      if (controller.signal.aborted || activeWorkspaceGeneration.current !== workspaceGeneration)
        return;
      const bot = answer.bots.find((row) => row.chat_session_id === sessionId);
      if (bot) {
        const role =
          teamRoster(answer.bots, bot.workspace_id).seats.find(
            (seat) => seat.bot?.bot_id === bot.bot_id,
          )?.seat.role ?? null;
        setBotChat({
          sessionId,
          botId: bot.bot_id,
          bot,
          main: true,
          role,
          workspaceGeneration,
        });
        markBotSession(sessionId, bot.profile_id);
        return;
      }
      if (!profileLaunchApi) return gaveUp();
      try {
        const binding = await profileLaunchApi.inspect(sessionId, controller.signal);
        if (controller.signal.aborted || activeWorkspaceGeneration.current !== workspaceGeneration)
          return;
        const owner = answer.bots.find(
          (row) =>
            row.profile_id === binding.profile_id && row.workspace_id === binding.workspace_id,
        );
        if (owner && botsApi.threads) {
          const threads = await botsApi.threads(owner.bot_id, controller.signal);
          // The listing stops at the Bot's newest threads, so past it only the chat's own
          // memory binding can name its Bot. A binding to another Bot, a removed one included,
          // never hands the chat to this one. The listing leaves out the Bot's routine runs,
          // which carry the same binding, so past it the binding must say it is not one.
          const thread = threads.threads.find((item) => item.session_id === sessionId);
          const listed =
            thread ||
            (threads.has_more &&
              binding.bot_memory?.bot_id === owner.bot_id &&
              binding.bot_memory.routine === false);
          if (
            !controller.signal.aborted &&
            activeWorkspaceGeneration.current === workspaceGeneration &&
            listed
          ) {
            const role =
              teamRoster(answer.bots, owner.workspace_id).seats.find(
                (seat) => seat.bot?.bot_id === owner.bot_id,
              )?.seat.role ?? null;
            setBotChat({
              sessionId,
              botId: owner.bot_id,
              bot: owner,
              main: false,
              threadTitle: thread?.title ?? "",
              role,
              workspaceGeneration,
            });
            markBotSession(sessionId, owner.profile_id);
            return;
          }
        }
        gaveUp();
      } catch {
        /* A plain chat or unavailable binding has no Bot header. */
        gaveUp();
      }
    }, gaveUp);
    return () => controller.abort();
  }, [
    botsApi,
    botsAvailable,
    profileLaunchApi,
    selectedId,
    nav.view,
    activeWorkspaceEpoch,
    markBotSession,
  ]);
  const handoffBlocked =
    handoffActive &&
    (launchHandoff.kind === "invalid" ||
      !selectedView?.synced ||
      Boolean(selectedView.openRefused));
  // The launch target is admission-checked by the existing-only subscription. No restored
  // selection or freshly minted editor substitutes for an unavailable target.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Consume this immutable launch target once, using the first render's admission check.
  useEffect(() => {
    if (handoffOpened.current || launchHandoff.kind !== "target") return;
    handoffOpened.current = true;
    if (!allowEditor(launchHandoff.sessionId)) return;
    restorationVisits.current.add(launchHandoff.sessionId);
    viki.actions.openExistingSession(launchHandoff.sessionId);
    explicitVisit.current = {
      id: launchHandoff.sessionId,
      requestId: viki.store.getSnapshot().sessions[launchHandoff.sessionId]?.requestId ?? null,
    };
  }, [launchHandoff, viki]);
  useEffect(() => {
    // Not gated on `handoffActive`: a visit to another page ends the hand-over's own screen, while
    // the target can still be admitted later, by its retry.
    if (handoffRecorded.current || launchHandoff.kind !== "target") return;
    const target = appSnapshot.sessions[launchHandoff.sessionId];
    if (selectedIdState !== launchHandoff.sessionId || !target?.synced || target.openRefused)
      return;
    // Record normal navigation only after admission, without opening the target again. From here
    // on the chat is this window's own: a dropped connection or a close reads as anywhere else.
    handoffRecorded.current = true;
    setHandoffActive(false);
    selectionRef.current = launchHandoff.sessionId;
    rememberSelection(launchHandoff.sessionId);
    updatePanes((l) => openChatIn(l, launchHandoff.sessionId));
  }, [appSnapshot, selectedIdState, launchHandoff, updatePanes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A deliberate visit to the already selected, synced row must also run this check.
  useEffect(() => {
    const visit = explicitVisit.current;
    if (!visit || visit.id !== selectedIdState) return;
    const current = appSnapshot.sessions[visit.id];
    if (visit.requestId === null && current?.requestId) visit.requestId = current.requestId;
    if (current?.openRefused) {
      explicitVisit.current = null;
      return;
    }
    if (
      !current?.synced ||
      current.requestId !== visit.requestId ||
      metadata.loading ||
      metadata.pending.has(visit.id)
    )
      return;
    explicitVisit.current = null;
    if (metadata.sessions.some((row) => row.session_id === visit.id && row.unread))
      void metadata.update(visit.id, { unread: false });
  }, [
    appSnapshot,
    selectedIdState,
    visitSerial,
    metadata.loading,
    metadata.pending,
    metadata.sessions,
    metadata.update,
  ]);
  selectionRef.current = selectedId;

  // The token this window was launched with is dead and no reconnect will revive it. Everything
  // that could act on the server is taken off the screen rather than left to look usable: the
  // one stale card stands in the main column.
  const staleWindow = appSnapshot.status === "unauthorized";
  // Keep the stored tree while Shell measures whether its panes and both docked rails fit.
  const multiPanes =
    Boolean(organization) &&
    panes.layout.root.kind === "split" &&
    layout.rightDocked &&
    !staleWindow &&
    !archiveOpen;
  const [paneModeVisible, setPaneModeVisible] = useState(true);
  const visibleMultiPanes = multiPanes && paneModeVisible;
  // The front shared thread (`frontThreadTabOf`) over the groups on screen: all of them while the
  // panes sit side by side, else the one pane shown.
  const drawnPanes = Boolean(organization) && !staleWindow && !archiveOpen;
  const chatViewShown = nav.view === "chat" && !shellSnapshot.recovery;
  const lastFrontThreadTab = useRef<string | null>(null);
  const drawnGroups = drawnPanes
    ? visibleMultiPanes
      ? paneGroups(panes.layout)
      : [focusedGroup(panes.layout)]
    : [];
  const focusedThreadTab = focusedThreadTabOf(panes.layout, drawnGroups);
  const frontThreadTab = frontThreadTabOf(panes.layout, drawnGroups, lastFrontThreadTab.current);
  useLayoutEffect(() => {
    lastFrontThreadTab.current = frontThreadTab;
  });
  const frontThreadId =
    frontThreadTab === null ? null : (threadOf(panes.layout, frontThreadTab) ?? null);
  // The sidebar follows the thread only while the thread's own tab has the focus.
  const railThreadId =
    chatViewShown && focusedThreadTab !== null
      ? (threadOf(panes.layout, focusedThreadTab) ?? null)
      : null;
  useEffect(() => {
    // A drawer whose rail has just docked has nothing left to show: close it rather than
    // leave a modal over a rail that is now on screen.
    if (drawer === "left" && layout.leftDocked) setDrawer(null);
    if (drawer === "right" && layout.rightDocked) setDrawer(null);
  }, [drawer, layout]);
  // The pill's own Jump, for a right rail already docked: the list it names is already on
  // screen, so it is scrolled to and focused instead of opening a redundant drawer. Skipped at
  // mount (runsFocus starts at 0) so nothing steals focus before the user ever clicks it.
  useEffect(() => {
    if (runsFocus === 0) return;
    agentsList.current?.scrollIntoView?.({ block: "nearest" });
    agentsList.current?.focus({ preventScroll: true });
  }, [runsFocus]);
  // While one pane shows every tab, a few older routes could still leave a
  // hidden file pane focused (Ctrl+1..4 is refused below; "Move to pane N" and a window
  // narrowing while a file pane had the focus are not) — Alt+W and Ctrl+\ would then act on
  // that hidden tab instead of the chat on screen. `focusGroup` only changes `focused` (and an
  // unset `active`), neither of which `structureOf` sees, so fixing it here never saves.
  useEffect(() => {
    if (nav.view !== "chat" || shellSnapshot.recovery || visibleMultiPanes) return;
    const focused = focusedGroup(panes.layout);
    if (kindOf(focused) === "file") updatePanes((l) => focusGroup(l, l.focusedChat ?? l.focused));
  }, [nav.view, shellSnapshot.recovery, visibleMultiPanes, panes.layout, updatePanes]);

  // A restored or adopted layout can name chats this window does not hold: each chat pane's
  // active chat opens existing-only, quietly (`quietOpens`). Its file tabs wait for the folder
  // check below (`uncheckedFiles`) and close quietly when their first read finds the file gone
  // (`quietFiles`). With nothing selected and no remembered selection to wait for, the focused
  // chat pane's chat is selected the way the effect below restores one: not a visit, so its
  // unread mark stays. A terminal or thread tab is no chat: it neither opens nor selects here; a
  // terminal tab waits for the terminal list instead (the pruning effect by `staleTerminalTabs`).
  // File admission runs even while session labels are unavailable.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a restored layout adds file tabs for admission here.
  useEffect(() => {
    for (const [id, file] of Object.entries(panes.layout.files)) {
      uncheckedFiles.current.set(id, file);
      quietFiles.current.set(id, file);
    }
  }, [panes.restored]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `chatSinkAllowed` reads the newest layout ref and the thread store's snapshot when called, so it needs no dependency of its own.
  useEffect(() => {
    if (panes.restored === restoredSeen.current || !archiveMetadataReady) return;
    restoredSeen.current = panes.restored;
    const dropped = paneGroups(panes.layout).flatMap((group) =>
      group.tabs.filter(
        (id) =>
          !fileOf(panes.layout.files, id) &&
          archivedIds.has(id) &&
          !restorationVisits.current.has(id),
      ),
    );
    const newChat =
      selectedIdState === null &&
      !panes.layout.drafts?.[newEditorId] &&
      visitSerial > 0 &&
      kindOf(focusedGroup(panes.layout)) === "chat";
    const retained = dropped.reduce(closeTab, panes.layout);
    const restoredLayout = newChat ? openChatIn(retained, null) : retained;
    if (dropped.length || newChat)
      updatePanes((l) => {
        const next = dropped.reduce(closeTab, l);
        return newChat ? openChatIn(next, null) : next;
      });
    restorationVisits.current.clear();
    if (restoreRef.current && archivedIds.has(restoreRef.current)) {
      restoreRef.current = null;
      rememberSelection(null);
    }
    const held = viki.store.getSnapshot().sessions;
    for (const group of paneGroups(restoredLayout)) {
      const { active } = group;
      if (active !== null) viki.actions.keepSession?.(active);
      if (
        kindOf(group) === "file" ||
        active === null ||
        !chatSinkAllowed(active) ||
        held[active] ||
        archivingNow.current.has(active)
      )
        continue;
      quietOpens.current.add(active);
      viki.actions.openExistingSession(active);
    }
    const chatPane = paneGroups(restoredLayout).find(
      (group) => group.id === restoredLayout.focusedChat,
    );
    const front = chatPane?.active ?? null;
    // A file or terminal tab in front of the chat pane is no chat, yet the sidebar follows the
    // chat beside it (the About line): the pane's first chat is selected, and opened like the
    // active ones above.
    const beside =
      front !== null && !isChatTab(front) && !isThreadTab(front)
        ? chatPane?.tabs.find((tab) => chatSinkAllowed(tab) && !archivingNow.current.has(tab))
        : undefined;
    const focused = beside ?? front;
    if (
      focused === null ||
      !chatSinkAllowed(focused) ||
      selectedIdState !== null ||
      restoreRef.current ||
      visitSerial > 0
    )
      return;
    if (beside !== undefined && !held[beside]) {
      quietOpens.current.add(beside);
      viki.actions.openExistingSession(beside);
    }
    currentCodeRequest.current = null;
    setCodeRequest(null);
    setSelectedIdState(focused);
  }, [
    panes.restored,
    panes.layout,
    viki,
    selectedIdState,
    newEditorId,
    visitSerial,
    archiveMetadataReady,
    archivedIds,
    updatePanes,
  ]);
  // A restored file tab drops once this window's code folder listing is in, unless its workspace
  // is listed there as a code folder with its root available; at once without a code client or a
  // shell, which list no folder. Until then its pane reads nothing (`paneRequest`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a restore (panes.restored) adds the tabs to check.
  useEffect(() => {
    const unchecked = [...uncheckedFiles.current];
    if (unchecked.length === 0) return;
    const listed = Boolean(codeApi && shell);
    const notesListed = Boolean(vaultApi && shell);
    if ((listed || notesListed) && shellSnapshot.workspacesStatus !== "ready") return;
    uncheckedFiles.current.clear();
    const admitted = new Set(
      (listed || notesListed ? (shellSnapshot.workspaces?.workspaces ?? []) : [])
        .filter(
          (folder) =>
            folder.root_available &&
            ((listed && folder.kind === "code") ||
              (notesListed &&
                folder.kind === "vault" &&
                folder.workspace_id === shellSnapshot.workspaces?.active_id)),
        )
        .map((folder) => folder.workspace_id),
    );
    const files = newestPanes.current.files;
    const dropped = unchecked
      .filter(([id, file]) => {
        const now = fileOf(files, id);
        return (
          now?.workspaceId === file.workspaceId &&
          now.ref === file.ref &&
          !admitted.has(file.workspaceId)
        );
      })
      .map(([id]) => id);
    for (const id of dropped) quietFiles.current.delete(id);
    updatePanes((l) => dropped.reduce(closeTab, l));
  }, [
    panes.restored,
    codeApi,
    vaultApi,
    shell,
    shellSnapshot.workspaces,
    shellSnapshot.workspacesStatus,
    updatePanes,
  ]);
  // A quiet open the server refuses drops its tab; one that synchronizes is an ordinary chat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closeChatTab reads the live selection ref; only a view change can carry a refusal.
  useEffect(() => {
    for (const id of quietOpens.current) {
      const view = appSnapshot.sessions[id];
      if (view?.synced) quietOpens.current.delete(id);
      else if (view?.openRefused) {
        quietOpens.current.delete(id);
        closeChatTab(id);
      }
    }
  }, [appSnapshot.sessions]);
  // A chat whose agent changed, here or in another window, or whose tab was saved before that:
  // the tab stays where it is and shows the chat at its newest part.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `select` reads the newest refs.
  useLayoutEffect(() => {
    const { sessions } = viki.store.getSnapshot();
    for (const group of paneGroups(panes.layout))
      for (const id of group.tabs) {
        const newest = newestOf(id);
        if (newest === id) continue;
        if (group.active === id && !sessions[newest]) viki.actions.openExistingSession(newest);
        void chatSwitch.follow(id, newest);
        updatePanes((l) => (groupOf(l, newest) ? closeTab(l, id) : replaceChatTab(l, id, newest)));
      }
    if (restoreRef.current) restoreRef.current = newestOf(restoreRef.current);
    if (selectedIdState !== null && newestOf(selectedIdState) !== selectedIdState) {
      if (!sessions[newestOf(selectedIdState)])
        viki.actions.openExistingSession(newestOf(selectedIdState));
      select(newestOf(selectedIdState));
    }
  }, [newestOf, panes.layout, selectedIdState, viki, updatePanes]);

  // A tab drops silently once a complete listing shows its chat is gone: not held here, not
  // listed and not live. A partial or failed listing proves nothing, so nothing drops then.
  // Only a drop touches the layout, so a pane left with no active tab keeps none. Keep drafts,
  // files, terminals and threads outside this check. A listing proves nothing until
  // the server's live report is in and the restore has reopened its chats: a chat with no
  // transcript and no process yet, opened a moment before a reload, is in neither list.
  useEffect(() => {
    if (
      restSnapshot.sessionsStatus !== "ready" ||
      appSnapshot.live === undefined ||
      !archiveMetadataReady
    )
      return;
    const keep = new Set([
      ...Object.keys(newestPanes.current.drafts ?? {}),
      ...Object.keys(appSnapshot.sessions),
      ...Object.keys(viki.store.getSnapshot().sessions),
      ...restSnapshot.sessions.map((row) => row.session_id),
      ...(appSnapshot.live?.ids ?? []),
    ]);
    updatePanes((l) =>
      paneGroups(l).every((group) =>
        group.tabs.every(
          (id) =>
            keep.has(id) ||
            fileOf(l.files, id) ||
            terminalOf(l, id) !== undefined ||
            threadOf(l, id) !== undefined,
        ),
      )
        ? l
        : retainTabs(l, [
            ...keep,
            ...Object.keys(l.files),
            ...Object.keys(l.terminals),
            ...Object.keys(l.threads),
          ]),
    );
  }, [
    restSnapshot.sessionsStatus,
    restSnapshot.sessions,
    appSnapshot.sessions,
    appSnapshot.live,
    archiveMetadataReady,
    viki,
    updatePanes,
  ]);

  useEffect(() => {
    // The session the user was looking at only appears once the reconnect has reopened it
    // (vault.sessions -> openSession), several frames after mount, so this waits for it rather
    // than reading the snapshot once. A selection the user makes in the meantime wins outright.
    if (selectedIdState !== null) {
      restoreRef.current = null;
      // The selected session going away (a close, here or elsewhere) is the one case where the
      // remembered id is worse than nothing: a later reload would chase a session that no longer
      // exists and land on the empty state anyway.
      if (!appSnapshot.sessions[selectedIdState]) rememberSelection(null);
      return;
    }
    if (!archiveMetadataReady) return;
    const wanted = restoreRef.current;
    if (wanted && archivedIds.has(wanted)) {
      restoreRef.current = null;
      rememberSelection(null);
      return;
    }
    if (wanted !== null && wanted !== undefined && appSnapshot.sessions[wanted]) {
      restoreRef.current = null;
      currentCodeRequest.current = null;
      setCodeRequest(null);
      setSelectedIdState(wanted);
      // A chat the restored layout already holds keeps the tab it shows there: the layout says
      // which tab each pane shows, and a terminal tab on screen must not give way to the chat.
      updatePanes((l) => (groupOf(l, wanted) ? l : openChatIn(l, wanted)));
    }
  }, [appSnapshot, selectedIdState, updatePanes, archiveMetadataReady, archivedIds]);

  const now = Date.now();
  const online = appSnapshot.status === "open";
  // TWO sets, because the rail and the cap are asking different questions and sharing one
  // answer was the defect. `heldIds` is every session this window has open, which is what the
  // rail's own "live" chip means — the app is holding
  // this conversation, whether or not a process is attached. `liveIds` is the narrower, honest
  // set: the ones with a claude process. The cap and the toast all mean that one.
  const heldIds = new Set(Object.keys(appSnapshot.sessions));
  const botChatIds = new Set(botSessions.keys());
  for (const row of restSnapshot.sessions) if (row.bot) botChatIds.add(row.session_id);
  for (const thread of botThreadSnapshot.threads) {
    for (const member of thread.members) if (member.sessionId) botChatIds.add(member.sessionId);
    for (const message of thread.messages) if (message.sessionId) botChatIds.add(message.sessionId);
  }
  // The Bot and its agent stay bound even after its settings change. Ordinary
  // chats can also have Full access, so permissions cannot identify a Bot.
  function isAgentBot(id: string | null): boolean {
    return (
      id !== null &&
      !CHAT_CAPABILITIES[chatAgentOf(id)].profiles &&
      (botChatIds.has(id) || typeof bindings.get(id) === "object")
    );
  }
  const unlisted = new Set(heldIds);
  const sidebarSessions = restSnapshot.sessions
    .filter((row) => !botChatIds.has(row.session_id))
    .map((row) => {
      unlisted.delete(row.session_id);
      // A chat keeps its title when its agent changes, even if it looks like a placeholder.
      if (row.parts?.length) return row;
      const title = taskTitle(row, appSnapshot.sessions[row.session_id]);
      return title ? { ...row, title } : row;
    });
  // A sent chat can precede its first catalog row. Keep this display-only row
  // out of the native listing used for restore, presence and transcript operations.
  for (const id of unlisted) {
    const held = appSnapshot.sessions[id];
    if (!held || held.closed || botChatIds.has(id) || chats.earlier.has(id)) continue;
    const title = promptTitle(undefined, chatViews[id]);
    if (!title) continue;
    sidebarSessions.push({
      session_id: id,
      provider: chatAgentOf(id),
      title: taskTitle(undefined, chatViews[id]),
      first_prompt: title,
      modified: firstUserAt(held),
      entrypoint: "viki-agent",
      cli_version: held.info?.cli_version ?? "",
      other: false,
    });
  }
  // True while the last settled listing read was `ready` (a `loading` commit never writes this
  // ref): every later read — the poll, a turn's end, a vault.sessions frame — flips
  // sessionsStatus to `loading` first, so without this the section and the line below it would
  // blink out and back on every one of them, even though the rows on screen are still the last
  // ready, complete answer. This is what tells a still-unanswered first read apart from a
  // refresh of good data.
  const lastListingReady = useRef(false);
  const listingReady =
    restSnapshot.sessionsStatus === "ready" ||
    (restSnapshot.sessionsStatus === "loading" && lastListingReady.current);
  if (restSnapshot.sessionsStatus !== "loading") {
    lastListingReady.current = restSnapshot.sessionsStatus === "ready";
  }
  // The missing-source rail's own held set: `heldIds` alone misses a session that only this
  // window's own copy of the last `vault.sessions` report still names live. The server already
  // drops the session's driver at the close, before it emits SessionClosed (session.py), and
  // the hub re-sends only when its list actually changes (server.py's `_VaultHub.update`), so
  // that stale copy, a session live again in another window this one lost track of, and a
  // listing that lags can each still need this held set to avoid a spurious record.
  const missingHeld = new Set(heldIds);
  for (const id of appSnapshot.live?.ids ?? []) missingHeld.add(id);
  const missing = missingRecords({
    rows: sidebarSessions,
    metadata: metadata.sessions.filter((row) => !botChatIds.has(row.session_id)),
    held: missingHeld,
    complete: listingReady && !metadata.loading && metadata.error === null,
  });
  const liveIds = liveSessionIds(appSnapshot, startedHereRef.current);
  const maxLiveSessions = maxLiveFrom(shellSnapshot.settings, appSnapshot.maxLiveSessions);
  // The card says no slot is free, so any freed slot takes it away, however the chat ended. A tick
  // later, so that it stays when the slot is taken again at once.
  useEffect(() => {
    if (liveIds.size >= maxLiveSessions) return;
    const timer = setTimeout(() => setToastOpen(false));
    return () => clearTimeout(timer);
  }, [liveIds.size, maxLiveSessions]);
  // Tells a missing record apart from an actually-gone transcript: a record whose session was
  // only ever prepared for a profile launch still answers `inspect` at 200 with `started`
  // false. A started one answers 200 too, but with its transcript gone it can never reopen. A
  // 404 `not_found` says no profile session has the id (server.py's `inspect_profile_session`),
  // so it is neither a draft nor a Bot chat. Two budgets per page load: labelled records get
  // MAX_MISSING_INSPECT inspects; archive-only ones (`isArchiveOnly`) get
  // MAX_ARCHIVE_ONLY_CLEARS, queued after them, and each is deleted quietly only on that 404
  // while the latest render still has its id in `missing` (`missingIdsNow`). Any other answer,
  // a failed delete, or no budget left keeps it (`missingKept`): listed like any other record.
  // Each id is queued at most once in this page load (a failed read is final too), one at a
  // time: the profile routes share a small limiter that answers a burst with 429.
  const missingInspectedIds = useRef<Set<string>>(new Set());
  const missingClearIds = useRef<Set<string>>(new Set());
  const missingKeptIds = useRef<Set<string>>(new Set());
  const missingInspectRef = useRef<{
    signal: AbortSignal;
    queue: string[];
    running: boolean;
  } | null>(null);
  // Written on every render, as `lastListingReady` is: an answer that arrives renders later
  // checks the id against the newest `missing`, not the one its read started from.
  const missingIdsNow = useRef<ReadonlySet<string>>(new Set());
  missingIdsNow.current = new Set(missing.map((record) => record.session_id));
  const [missingDrafts, setMissingDrafts] = useState<ReadonlySet<string>>(new Set());
  const [missingKept, setMissingKept] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const controller = new AbortController();
    missingInspectRef.current = { signal: controller.signal, queue: [], running: false };
    missingInspectedIds.current = new Set();
    missingClearIds.current = new Set();
    missingKeptIds.current = new Set();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const run = missingInspectRef.current;
    if (!profileLaunchApi || !run) return;
    for (const record of missing) {
      const id = record.session_id;
      if (isArchiveOnly(record) || missingInspectedIds.current.has(id)) continue;
      if (missingInspectedIds.current.size >= MAX_MISSING_INSPECT) continue;
      missingInspectedIds.current.add(id);
      run.queue.push(id);
    }
    const kept: string[] = [];
    for (const record of missing) {
      const id = record.session_id;
      if (
        !isArchiveOnly(record) ||
        missingClearIds.current.has(id) ||
        missingKeptIds.current.has(id)
      )
        continue;
      // Past its budget, or already read as a labelled record (an Unpin since left only the
      // Archive mark): kept, not read again. missingKeptIds remembers it too, so a kept id is
      // dispatched to setMissingKept once, not on every commit this page load.
      if (
        missingClearIds.current.size >= MAX_ARCHIVE_ONLY_CLEARS ||
        missingInspectedIds.current.has(id)
      ) {
        kept.push(id);
        missingKeptIds.current.add(id);
        continue;
      }
      missingClearIds.current.add(id);
      run.queue.push(id);
    }
    if (kept.length > 0)
      setMissingKept((prev) => {
        const fresh = kept.filter((id) => !prev.has(id));
        return fresh.length === 0 ? prev : new Set([...prev, ...fresh]);
      });
    if (run.running) return;
    run.running = true;
    void (async () => {
      while (!run.signal.aborted) {
        const id = run.queue.shift();
        if (id === undefined) break;
        let notFound = false;
        try {
          const answer = await profileLaunchApi.inspect(id, run.signal);
          if (answer.bot_memory && !run.signal.aborted) markBotSession(id, answer.profile_id);
          if (answer.started === false && !run.signal.aborted)
            setMissingDrafts((prev) => new Set(prev).add(id));
        } catch (cause) {
          // Any failure: not a draft. Only a 404 not_found also says no profile session has it.
          notFound =
            cause instanceof ProfileLaunchApiError &&
            cause.status === 404 &&
            cause.code === "not_found";
        }
        if (!missingClearIds.current.has(id)) continue;
        const cleared =
          notFound &&
          !run.signal.aborted &&
          missingIdsNow.current.has(id) &&
          (await metadata.clearArchiveOnly(id));
        if (!cleared && !run.signal.aborted) setMissingKept((prev) => new Set(prev).add(id));
      }
      run.running = false;
    })();
  }, [missing, profileLaunchApi, markBotSession, metadata.clearArchiveOnly]);
  // The rail's own list: an archive-only record shows only once kept or a confirmed draft, so
  // one still waiting for its answer never flashes up and a cleared one never shows. Without
  // profileLaunchApi nothing is read or cleared, and every record shows.
  const missingListed = profileLaunchApi
    ? missing.filter(
        (record) =>
          !isArchiveOnly(record) ||
          missingDrafts.has(record.session_id) ||
          missingKept.has(record.session_id),
      )
    : missing;
  const agents = rails?.agents ?? [];
  const running = rosterRunning(agents, runningAgents(appSnapshot));
  const agentsCount = hereNowLabel(online, running);
  // The chip count includes only rows the listing actually holds, as "Other (N)" does below.
  const archivedCount = sidebarSessions.filter((row) => archivedIds.has(row.session_id)).length;

  const selectedRow = selectedId
    ? restSnapshot.sessions.find((row) => row.session_id === selectedId)
    : undefined;
  const headerTitle = selectedId
    ? sessionLabel(selectedId, restSnapshot.sessions, metadata.sessions)
    : "Untitled session";
  const sessionMetadata = selectedId
    ? (metadata.sessions.find((row) => row.session_id === selectedId) ?? {
        session_id: selectedId,
        revision: 0,
        title: "",
        pinned: false,
        archived: false,
      })
    : null;
  // VIKI's own presence report never gets an untitled chat's first message as its "title": send
  // the user's own rename (sessionMetadata.title, set only by the rename dialog's Save) or a
  // real custom/AI title (selectedRow.title when titleIsPrompt says it is not just the server's
  // first-prompt fallback), else null. The chat header and session list are untouched by this —
  // they still show sessionLabel's effective title either way.
  const presenceChatTitle =
    sessionMetadata?.title ||
    (selectedRow && !selectedRow.parts?.length && !titleIsPrompt(selectedRow)
      ? selectedRow.title
      : null);
  const renameRow = metadata.sessions.find((row) => row.session_id === renameSessionId);
  const renameSession = renameSessionId
    ? {
        ...(renameRow ?? {
          session_id: renameSessionId,
          revision: 0,
          pinned: false,
          archived: false,
        }),
        // A label row can hold no name (pinned only), and the field starts from the one shown.
        title: sessionLabel(renameSessionId, restSnapshot.sessions, metadata.sessions),
      }
    : null;
  // This window's registered code folders: the only folders a file tab reads through.
  const codeFolders = (shellSnapshot.workspaces?.workspaces ?? []).filter(
    (folder) => folder.kind === "code",
  );
  /** A middle-preview request for `file` through its registered code folder with its root
   * available; null without a code client or such a folder. */
  function codeRequestFor(file: { workspaceId: string; ref: string }): CodeOpenRequest | null {
    const folder = codeFolders.find(
      (row) => row.workspace_id === file.workspaceId && row.root_available,
    );
    return codeApi && folder
      ? {
          api: codeApi,
          folder: { ...folder },
          folderKey: codeFolderKey(folder),
          path: file.ref,
          withDiff: false,
        }
      : null;
  }
  const threadInVault = (threadId: string | undefined) =>
    threadId === undefined
      ? undefined
      : botThreadSnapshot.threads.find(
          (candidate) =>
            candidate.id === threadId && candidate.workspaceId === (teamVaultId ?? null),
        );
  /** The Bot a session row names as owning chat `id` (a main or chat role: a run draws no face). */
  const rowBotOwner = (id: string): string | null => {
    const listed = restSnapshot.sessions.find((candidate) => candidate.session_id === id);
    return listed?.bot_id && (listed.bot_role === "main" || listed.bot_role === "chat")
      ? listed.bot_id
      : null;
  };
  /** The Bot this chat belongs to, first fit: its row's owner, a held chat no row names yet, the
   * Bot whose main chat it is. Name and seat come from the rail's tree, so a Bot of another vault
   * or a removed one draws nothing. */
  const botNodeOf = (id: string) =>
    [rowBotOwner(id), pendingBotChats.get(id)]
      .map((botId) => tree.bots.find((candidate) => candidate.bot.bot_id === botId))
      .find(Boolean) ?? tree.bots.find((candidate) => candidate.bot.chat_session_id === id);
  /** A strip row for tab `id`. A terminal tab leads with the terminal icon and carries its state
   * after the title, as the mark its Live now row shows; it has no pin, and its title is its
   * terminal's, or "Starting…" while the list does not name it yet (a start whose reply beat the
   * list). Only called once the render has read the terminals. A thread tab has no pin either;
   * it leads with the Bot threads icon and carries its thread's state after the title (the mark
   * its Bots-section row shows). Its title is its thread's, the catalog's "New thread" while that
   * has none, and "Shared thread" while the thread store holds no such thread in this vault. */
  const tabRow = (id: string) => {
    const row = { session_id: id, revision: 0, pinned: false, archived: false };
    const stateMark = (state: LiveNowState | null, key: string, word?: string) => {
      if (!state) return {};
      const at = liveNow.places.get(key)?.at;
      return {
        mark: <StateMark state={state} size={14} {...(word ? { word } : {})} />,
        state,
        ...(at === undefined ? {} : { since: new Date(at).toISOString() }),
      };
    };
    const draftNumber = panes.layout.drafts?.[id];
    if (draftNumber) {
      const agent = agentDrafts.agent(id);
      return {
        ...row,
        title: `Draft ${draftNumber}`,
        lead: <ChatMark model={null} connection={null} size={14} provider={agent} />,
        hint: agentLabel(agent),
      };
    }
    if (isThreadTab(id)) {
      const thread = threadInVault(threadOf(panes.layout, id));
      const state = thread ? threadStateOf(thread, appSnapshot.sessions) : null;
      return {
        ...row,
        title: `# ${thread ? thread.title.replace(/^#\s*/u, "") || t("bots.thread.untitled") : "Shared thread"}`,
        pinnable: false as const,
        lead: <Icon name="threads" size={14} />,
        ...stateMark(state, `thread:${thread?.id}`),
      };
    }
    if (!isTerminalTab(id)) {
      const title = sessionLabel(id, restSnapshot.sessions, metadata.sessions);
      const held = appSnapshot.sessions[id];
      const state = held && !held.closed ? chatState(held, lookups) : null;
      const node = botNodeOf(id);
      // A file tab shares this branch (it has no chat); it keeps the plain row it always had.
      if (fileOf(panes.layout.files, id)) {
        return { ...row, title, ...stateMark(state, rowKeyOf(id)) };
      }
      const chat = chatRunsOn(id);
      const asker = askerOf(id);
      return {
        ...row,
        title,
        ...(asker ? { asker } : {}),
        lead: node ? (
          <BotFace
            profileId={node.bot.profile_id}
            identity={node.bot.profile?.identity ?? null}
            name={node.name}
            size={18}
            frontDoor={node.seat === "chief"}
            decorative
          />
        ) : (
          <ChatMark
            model={chat.model}
            connection={chat.connection}
            size={14}
            provider={chat.provider}
          />
        ),
        ...(chat.runsOn ? { hint: `${node?.name ?? "VIKI"} · ${chat.runsOn}` } : {}),
        ...stateMark(state, rowKeyOf(id)),
      };
    }
    const terminal = terminalRowOf(id);
    const mark = terminal
      ? terminalTabMark(terminal, terminalNotices.unread.has(terminal.terminal_id))
      : null;
    return {
      ...row,
      title: terminal?.title ?? t("terminals.starting"),
      pinnable: false as const,
      lead: (
        <span className="terminal-tab-lead">
          <AgentIcon
            agent={terminal?.agent ?? "shell"}
            {...(terminal ? { label: terminal.label } : {})}
            size={14}
          />
        </span>
      ),
      ...(mark && terminal
        ? stateMark(mark.state, `terminal:${terminal.terminal_id}`, mark.word)
        : {}),
    };
  };
  /** Whether tab `id` is drawn: a terminal tab only once the first list has pruned the restored
   * ones (`terminalsListed`), so a tab for a terminal that is gone never shows, not even briefly. */
  const tabDrawn = (id: string) => terminalsListed || !isTerminalTab(id);
  // Running work's rows: every session the vault's last report lists as live. A
  // prepared, unstarted session has none yet, so it is absent until a later report lists it.
  const runningRows = Array.from(appSnapshot.live?.ids ?? []).map((id) => {
    const runningView = appSnapshot.sessions[id];
    return {
      sessionId: id,
      agent: chatAgentOf(id),
      title: sessionLabel(id, restSnapshot.sessions, metadata.sessions),
      status: runningStatus(runningView),
      since: runningView ? firstUserAt(runningView) : "",
    };
  });
  /** A chat selected without `openSession` still brings its unfinished fork back, as its sidebar
   * row does. An empty fork is left as it is. */
  function restoreFork(sourceId: string): void {
    setForks((current) => {
      const fork = current.editors.get(sourceId);
      return fork !== undefined && hasForkContent(fork)
        ? forkDrafts.showSource(current, sourceId, hasForkContent)
        : current;
    });
  }
  /** A tab's chat: selected when this window holds it, else opened existing-only. A file tab
   * shows its file instead (`showFile`), a terminal tab its terminal (`showTerminal`), a thread
   * tab its thread (`showThread`); any other id that is no chat tab does nothing. */
  function showChat(id: string): void {
    if (fileOf(newestPanes.current.files, id)) showFile(id);
    else if (isTerminalTab(id)) {
      const before = newestPanes.current;
      showTerminal(id);
      focusTerminalTab(id, before);
      // Clicking the tab already shown changes no layout, so the shown-terminals effect stays quiet.
      const terminalId = terminalOf(before, id);
      if (terminalId !== undefined) terminalNotices.seen(terminalId);
    } else if (isThreadTab(id)) showThread(id);
    else if (!isChatTab(id)) return;
    else if (newestPanes.current.drafts?.[id]) {
      if (allowEditor(id)) selectDraft(id);
    } else if (viki.store.getSnapshot().sessions[id]) {
      select(id);
      restoreFork(id);
    } else openSession(id, true);
  }
  /** Thread tab `tab` active in its pane, which takes the focus, as `showTerminal` shows a
   * terminal tab. The selected chat stays as it is; the thread's id stays in the layout's
   * `threads` table and never reaches a chat sink. */
  function showThread(tab: string): void {
    if (threadOf(newestPanes.current, tab) === undefined) return;
    uncoverPanes();
    updatePanes((l) => openTab(l, tab));
  }
  /** Shared thread `threadId`'s tab, shown in the chat: the tab this window already has for it,
   * else a new one in the focused chat pane (`openThread`). An open rail drawer closes, as for a
   * terminal tab. Its tab id, or null when the chat cannot show or no tab fits. `modalOrigin` is
   * the modal the control that asked sits in (the rail as a drawer). */
  function openThreadTab(threadId: string, modalOrigin?: HTMLElement): string | null {
    if (!organization || !navigate({ view: "chat" }, undefined, modalOrigin)) return null;
    const next = updatePanes((l) => openThread(l, threadId) ?? l);
    const tab = threadTabOf(next, threadId);
    if (tab === undefined) return null;
    showThread(tab);
    if (drawer !== null) setDrawer(null);
    return tab;
  }
  /** The keyboard goes to terminal tab `tab`'s screen, which the user just chose: as the screen
   * mounts or its `autoFocus` turns on when the layout changed since `before` or a saved copy or
   * file preview covered the panes (`freshTerminalTab`), else at once, since that screen is
   * already on screen. Nothing before the first list, which draws no terminal tab yet. */
  function focusTerminalTab(tab: string, before: PaneLayout): void {
    if (!terminalsListed) return;
    if (newestPanes.current !== before || archiveOpen !== null || codeRequest !== null) {
      freshTerminalTab.current = tab;
      return;
    }
    const id = terminalOf(before, tab);
    if (id !== undefined) terminalScreensRef.current?.focus(id);
  }
  /** Terminal tab `tab` active in its pane, which takes the focus (with one pane on screen, it is
   * that pane). Work and Overview follow the terminal without changing the selected chat. */
  function showTerminal(tab: string): void {
    if (terminalOf(newestPanes.current, tab) === undefined) return;
    uncoverPanes();
    updatePanes((l) => openTab(l, tab));
  }
  /** Terminal `terminalId`'s tab, shown: the tab this window already has for it, else a new one in
   * the focused chat pane. An open rail drawer closes, as a chat row's does: the drawer would
   * cover the tab and hold the keyboard, so the screen takes it in the commit that closes the
   * drawer (`freshTerminalTab`). Its tab id, or null when no tab fits (`openTerminal`). */
  function openTerminalTab(terminalId: string): string | null {
    const before = newestPanes.current;
    const next = updatePanes((l) => openTerminal(l, terminalId) ?? l);
    const tab = terminalTabOf(next, terminalId);
    if (tab === undefined) return null;
    showTerminal(tab);
    focusTerminalTab(tab, before);
    if (drawer !== null) {
      setDrawer(null);
      freshTerminalTab.current = tab;
    }
    return tab;
  }
  /** Closes terminal, thread or file tab `tab` alone: no `terminal.close`, so a terminal keeps
   * running (its screen parks once no pane shows it), and a thread stays saved; the layout drops
   * the tab's `terminals`, `threads` or `files` entry with it. When the tab was the focused
   * pane's active one and a chat other than the selected one would take its place, the selected
   * chat's tab comes back instead, so the pane on screen and the keys acting on it still mean the
   * selected chat. With no chat selected, the neighbour chat tab is shown and selected, as
   * closing a chat tab does. */
  function closeSideTab(tab: string): void {
    const before = newestPanes.current;
    if (
      terminalOf(before, tab) === undefined &&
      threadOf(before, tab) === undefined &&
      !fileOf(before.files, tab)
    )
      return;
    const next = updatePanes((l) => closeTab(l, tab));
    if (focusedGroup(before).active !== tab) return;
    // A file tab in front had the keyboard; the chat that comes back takes it, or its tab when the
    // Message box is not drawn (`messageBoxWish`), so the focus never falls to the page body.
    const wasFile = Boolean(fileOf(before.files, tab));
    if (wasFile) messageBoxWish.current = next;
    const now = focusedGroup(next).active;
    const selected = selectionRef.current;
    if (now === selected || (now !== null && (!isChatTab(now) || fileOf(next.files, now)))) return;
    if (selected === null) {
      if (now !== null && !archivingNow.current.has(now)) showChat(now);
      return;
    }
    const shown = updatePanes((l) => openChatIn(l, selected));
    if (wasFile) messageBoxWish.current = shown;
  }
  /** End terminal: the server closes it. Its tab goes once the list drops it (the pruning effect
   * by `staleTerminalTabs`). False when the request could not be sent. */
  function endTerminal(terminalId: string): boolean {
    return terminals?.close(terminalId) ?? false;
  }
  /** Start again for an ended terminal's tab: a new terminal in the same folder, worktree and
   * program, at the same size; on success the same tab shows it (`rebindTerminal`), then the ended
   * one is closed. The start's result, or null when the tab shows no ended terminal. */
  async function startAgain(tab: string): Promise<StartTerminalResult | null> {
    const id = terminalOf(newestPanes.current, tab);
    const row = terminals?.getSnapshot().rows.find((one) => one.terminal_id === id);
    if (!terminals || !row?.ended) return null;
    const result = await terminals.start({
      workspaceId: row.workspace_id,
      worktreeId: row.worktree_id,
      agent: row.agent,
      cols: row.cols,
      rows: row.rows,
    });
    if (!("terminalId" in result)) return result;
    // The tab may have closed or moved on while the start ran; only one still on the ended
    // terminal follows it to the new one.
    updatePanes((l) =>
      terminalOf(l, tab) === row.terminal_id ? rebindTerminal(l, tab, result.terminalId) : l,
    );
    if (terminalOf(newestPanes.current, tab) !== result.terminalId) {
      terminals.close(result.terminalId);
      return null;
    }
    terminals.close(row.terminal_id);
    return result;
  }
  /** Terminal tab `tab` moved to pane `groupId` at `zone` (in the centre, before tab `before`),
   * then shown. A centre drop on a file pane splits right, as `moveTab` does. */
  function placeTerminal(groupId: string, tab: string, zone: Zone, before?: string): void {
    if (terminalOf(newestPanes.current, tab) === undefined) return;
    updatePanes((l) => moveTab(l, tab, { group: groupId, zone, ...(before ? { before } : {}) }));
    showTerminal(tab);
  }
  /** Thread tab `tab` moved and shown as `placeTerminal` moves a terminal tab. The tab id can come
   * from a drag payload, so only a thread tab this window has moves. */
  function placeThread(groupId: string, tab: string, zone: Zone, before?: string): void {
    if (threadOf(newestPanes.current, tab) === undefined) return;
    updatePanes((l) => moveTab(l, tab, { group: groupId, zone, ...(before ? { before } : {}) }));
    showThread(tab);
  }
  /** A file tab chosen: active in its pane while the panes sit side by side, or while its pane is
   * a chat pane, which one pane shows too. Otherwise one pane shows the chat, with every tab in
   * its strip, and the tab sits in a file pane nobody sees: the file opens in the middle preview
   * and the layout's focus stays on that chat's pane, so Alt+W and Ctrl+\ act on the chat. */
  function showFile(id: string): void {
    const own = groupOf(newestPanes.current, id);
    if (visibleMultiPanes || (own && kindOf(own) === "chat")) {
      uncoverPanes();
      updatePanes((l) => openTab(l, id));
      return;
    }
    const file = fileOf(newestPanes.current.files, id);
    const request = file ? codeRequestFor(file) : null;
    if (request) openCodeRequest(request);
    else if (file && file.workspaceId === vaultViewId) openVaultNote(file.ref);
  }
  /** Preview tab `tab` kept: a double click on it, its Keep open, or a first real edit in it. */
  function keepFileTab(tab: string): void {
    updatePanes((l) => keepTab(l, tab));
    // Keep open unmounts with the preview line and takes the focus with it: the kept tab's button
    // takes it, unless the keep came from typing in the file's editor.
    const held = document.activeElement;
    if (
      held instanceof HTMLElement &&
      held.closest("textarea, input, select, .cm-editor, [contenteditable]")
    )
      return;
    focusFileTabButton(tab);
  }
  function focusFileTabButton(tab: string): void {
    document.getElementById(`session-tab-${tab}`)?.focus();
  }
  /** Puts chat `id` in pane `groupId` at `zone` (in the centre, before tab `before`) and shows
   * it. The id can come from a drag payload, so only a canonical one that names no shared thread
   * (`chatSinkAllowed`) and that this window can give an editor is placed; a chat this window does
   * not hold opens existing-only, quietly. */
  function placeChat(groupId: string, id: string, zone: Zone, before?: string): void {
    if (newestPanes.current.drafts?.[id]) {
      if (!allowEditor(id)) return;
      updatePanes((l) => moveTab(l, id, { group: groupId, zone, ...(before ? { before } : {}) }));
      selectDraft(id);
      return;
    }
    if (archivingNow.current.has(id) || !UUID.test(id) || !chatSinkAllowed(id) || !allowEditor(id))
      return;
    updatePanes((l) => moveTab(l, id, { group: groupId, zone, ...(before ? { before } : {}) }));
    if (viki.store.getSnapshot().sessions[id]) {
      select(id);
      restoreFork(id);
    } else {
      quietOpens.current.add(id);
      openSession(id, true);
    }
  }
  /** A handover card's Open: the other chat beside the one that asked, in its own tab where
   * there is no room for two. */
  function openHandover(parentId: string, childId: string): void {
    const layout = newestPanes.current;
    const asking = organization ? groupOf(layout, parentId) : null;
    const beside = asking && !groupOf(layout, childId);
    if (beside) placeChat(asking.id, childId, "center");
    // Kept open by name, not only by the card that watched it.
    openSession(childId, true);
    if (beside && canSplitTab(childId, "right")) splitTab(childId, "right");
  }
  /** A tab dropped on pane `groupId`'s strip or moved by its menu: a chat as `placeChat` places
   * it, a terminal tab as `placeTerminal`, a thread tab as `placeThread`; one of this window's
   * file tabs moved there (a centre drop joins that pane's strip, as `moveTab` does). */
  function placeTab(groupId: string, id: string, zone: Zone, before?: string): void {
    if (isTerminalTab(id)) {
      placeTerminal(groupId, id, zone, before);
      return;
    }
    if (isThreadTab(id)) {
      placeThread(groupId, id, zone, before);
      return;
    }
    if (!fileOf(newestPanes.current.files, id)) {
      placeChat(groupId, id, zone, before);
      return;
    }
    updatePanes((l) => moveTab(l, id, { group: groupId, zone, ...(before ? { before } : {}) }));
  }
  /** A drop on pane `groupId` (Shell's drop zones): a chat as `placeChat` places it; one of this
   * window's file tabs moved there while the panes sit side by side (a centre drop joins that
   * pane's strip, as `moveTab` does); a file of one of this window's code folders as a new kept
   * tab there (`withFileTab`): in the middle at any width, at an edge while a new pane may open;
   * else in the middle preview. Any other file tab id, and a file of any other folder, is
   * ignored. */
  function dropOnPane(groupId: string, payload: DropPayload, zone: Zone): void {
    if (payload.kind === "chat") {
      placeChat(groupId, payload.id, zone);
      return;
    }
    if (payload.kind === "fileTab") {
      // The id comes from a drag payload: only an own key of this window's file tabs moves. One
      // pane shows the chat alone, where a move would only reshape panes nobody sees.
      if (visibleMultiPanes && fileOf(newestPanes.current.files, payload.id))
        updatePanes((l) => moveTab(l, payload.id, { group: groupId, zone }));
      return;
    }
    if (payload.kind === "terminalTab") {
      // From a drag payload too: `placeTerminal` moves only a tab this window has.
      placeTerminal(groupId, payload.id, zone);
      return;
    }
    if (payload.kind === "threadTab") {
      // Likewise `placeThread`: a thread tab id this window has no entry for moves nothing.
      placeThread(groupId, payload.tab, zone);
      return;
    }
    const file = { workspaceId: payload.workspaceId, ref: payload.ref };
    const request = codeRequestFor(file);
    if (!request) return;
    const before = newestPanes.current;
    let placed = false;
    updatePanes((l) => {
      const next =
        zone === "center" || (layout.rightDocked && (l.root.kind === "group" || visibleMultiPanes))
          ? withFileTab(l, file, groupId, zone)
          : l;
      placed = next !== l;
      return next;
    });
    focusOpenedFile(before);
    if (!placed) openCodeRequest(request);
  }
  /** The strip's drag and Ctrl+Shift+Arrow: before `before` in the pane holding it, whatever
   * that pane holds, else in the pane holding `id`, else in the focused chat pane. */
  function moveChatTab(id: string, before: string | null): void {
    const l = panes.layout;
    const beside = before === null ? undefined : groupOf(l, before);
    const group = beside ?? groupOf(l, id);
    placeTab(
      group?.id ?? l.focusedChat ?? l.focused,
      id,
      "center",
      beside ? (before ?? undefined) : undefined,
    );
  }
  /** Closing a tab never closes its chat, nor a terminal or thread tab its terminal or thread,
   * and a file tab in a chat pane goes as a terminal tab does (`closeSideTab`). Closing the
   * selected chat's tab shows the focused chat pane's new active tab instead, or nothing when
   * that pane has none; when that tab is a terminal or a thread, it shows and nothing is
   * selected. */
  function closeChatTab(id: string): void {
    const own = groupOf(newestPanes.current, id);
    if (
      isTerminalTab(id) ||
      isThreadTab(id) ||
      (fileOf(newestPanes.current.files, id) && own && kindOf(own) === "chat")
    ) {
      closeSideTab(id);
      return;
    }
    const wasFile = Boolean(fileOf(newestPanes.current.files, id));
    const next = updatePanes((l) => closeTab(l, id));
    // A split file pane's tab had the keyboard: the Message box or the active tab button takes it
    // (`messageBoxWish`), so the focus never falls to the page body.
    if (wasFile) messageBoxWish.current = next;
    if (selectionRef.current !== id && selectedIdState !== id && selectedTab !== id) return;
    if (kindOf(focusedGroup(next)) === "file") return;
    const active = paneGroups(next).find((group) => group.id === next.focusedChat)?.active ?? null;
    if (active === null || !isChatTab(active) || archivingNow.current.has(active))
      selectDraft(undefined, id);
    else showChat(active);
  }
  const currentCloseChatTab = useRef(closeChatTab);
  currentCloseChatTab.current = closeChatTab;
  /** Empty groups keep independent, app-memory drafts without starting provider sessions. */
  function emptyPaneEditor(groupId: string): string {
    if (
      groupId === (panes.layout.focusedChat ?? panes.layout.focused) &&
      selectedIdState === null
    ) {
      emptyPaneEditors.current.set(groupId, newEditorId);
      return newEditorId;
    }
    let key = emptyPaneEditors.current.get(groupId);
    if (!key) {
      key = crypto.randomUUID();
      emptyPaneEditors.current.set(groupId, key);
      mintedRef.current.add(key);
    }
    return key;
  }
  /** Activate before the original control's click, retaining both its node and exact draft. */
  function activatePane(groupId: string): void {
    if (groupId === newestPanes.current.focused) return;
    const group = paneGroups(newestPanes.current).find((candidate) => candidate.id === groupId);
    if (group?.active && archivingNow.current.has(group.active)) return;
    // A terminal, thread or file on screen is no chat: the pane takes the focus, and the
    // selection and the message box stay with the last chat chosen.
    if (group?.active && !isChatTab(group.active)) {
      updatePanes((l) => focusGroup(l, groupId));
      return;
    }
    const emptyKey =
      group && kindOf(group) === "chat" && group.active === null ? emptyPaneEditor(groupId) : null;
    const targetKey =
      emptyKey ?? (group?.active === forkArmedFrom && forkEditorId ? forkEditorId : group?.active);
    if (group && kindOf(group) === "chat" && targetKey && !allowEditor(targetKey)) return;
    updatePanes((l) => {
      const next = focusGroup(l, groupId);
      return emptyKey ? clearActive(next) : next;
    });
    if (emptyKey) selectDraft(emptyKey);
    else if (group && kindOf(group) === "chat" && group.active !== null) {
      // The press may be on this pane's box or Send, so the box on screen stays: an unfinished
      // fork comes back from the chat's tab or row, not from here.
      if (viki.store.getSnapshot().sessions[group.active]) select(group.active);
      else showChat(group.active);
    }
  }
  // A new pane may open while the right rail docks and the layout has room for one more.
  const canSplit =
    layout.rightDocked &&
    (panes.layout.root.kind === "group" || visibleMultiPanes) &&
    paneGroups(panes.layout).length < MAX_PANES;
  /** Whether tab `id` can move into a new pane at `zone` of its own (a file tab, in any pane:
   * open a second view of its file there, `splitFile`): a new pane may open, the split changes
   * the layout (a pane's only chat tab cannot split off itself), and there is room on that axis
   * for two panes of the tab's kind. While the layout holds one pane the right rail still docks over it, so its
   * box reads narrower than a split would actually leave it; `zone === "right"` then reads
   * Shell's own row budget off the pane's box (`data-row-room`, the width multi mode would give
   * it) instead of the box's own width, optimistic like Shell's own drop zones until that budget
   * is actually measured. `zone === "bottom"`, and `"right"` once there are two or more panes,
   * still read the box itself. Measures the page, so an event or an open tab menu calls it, never
   * a render. */
  function canSplitTab(id: string, zone: "right" | "bottom"): boolean {
    const l = newestPanes.current;
    const own = groupOf(l, id);
    if (!canSplit || !own) return false;
    const file = Boolean(fileOf(l.files, id));
    const floor = file ? FILE_PANE_MIN : PANE_MIN;
    const box = document.querySelector(`[data-pane="${own.id}"]`);
    const rect = box?.getBoundingClientRect();
    let rowOk: boolean;
    if (paneGroups(l).length === 1) {
      const rowRoom = box?.getAttribute("data-row-room") ?? null;
      rowOk = rowRoom === null || Number(rowRoom) >= 2 * floor.width;
    } else {
      rowOk = (rect?.width ?? 0) >= 2 * floor.width;
    }
    const room = zone === "right" ? rowOk : (rect?.height ?? 0) >= 2 * floor.height;
    const split = file ? splitFile(l, id, zone) : moveTab(l, id, { group: own.id, zone });
    return room && split !== l;
  }
  function splitTab(id: string, zone: "right" | "bottom"): boolean {
    const own = groupOf(newestPanes.current, id);
    if (!own || !canSplitTab(id, zone)) return false;
    if (fileOf(newestPanes.current.files, id)) {
      const before = newestPanes.current;
      updatePanes((l) => splitFile(l, id, zone));
      focusOpenedFile(before);
    } else if (isTerminalTab(id)) placeTerminal(own.id, id, zone);
    else if (isThreadTab(id)) placeThread(own.id, id, zone);
    else placeChat(own.id, id, zone);
    return true;
  }
  /** Closes the tabs of pane `groupId`, but pinned ones; their chats keep running. The selected
   * chat's tab, or else the tab in front, goes last, so the focus leaves the pane once, for the chat
   * it lands on, and no chat of the pane is opened on the way out. */
  function closePane(groupId: string): void {
    const layout = newestPanes.current;
    const group = paneGroups(layout).find((group) => group.id === groupId);
    if (!group) return;
    const closing = group.tabs.filter((tab) => !layout.pinned.includes(tab));
    const last = [selectedTab, group.active].find((tab) => tab !== null && closing.includes(tab));
    for (const tab of closing) if (tab !== last) closeChatTab(tab);
    if (last) closeChatTab(last);
  }
  /** The tabs among `ids` that "Close the N with nothing new" may close: chats with nothing unsent
   * in their message box or their fork's. Never a draft's, a file's, a terminal's or a thread's
   * tab. A box this window has not loaded is read first, since it can hold text from before a
   * restart. */
  async function closableTabs(ids: readonly string[]): Promise<string[]> {
    const chats = ids.filter((id) => {
      const fork = forks.editors.get(id);
      return (
        isChatTab(id) &&
        !panes.layout.drafts?.[id] &&
        !fileOf(panes.layout.files, id) &&
        !excerptsByEditor[id]?.length &&
        !(fork !== undefined && hasForkContent(fork))
      );
    });
    const empty = await Promise.all(
      chats.map(async (id) => {
        const editor = editors.getSnapshot().editors[id];
        if (editor && (editor.status !== "saved" || editor.pendingCommand)) return false;
        const box = editor ?? (await durable.getDraft(id).catch(() => null));
        return (
          box?.text === "" && !box.attachments?.length && !("parts" in box && box.parts?.length)
        );
      }),
    );
    return chats.filter((_, index) => empty[index]);
  }
  /** A tab's actions: split it right or down, move it to any other pane, close its pane, or open a chat in a new window; a terminal tab ends its terminal instead
   * (`endTerminal`, whose tab goes once the list drops it), and has no window of its own, nor
   * has a thread tab or a file tab. */
  function tabMenu(id: string): TabMenuItem[] {
    const all = paneGroups(panes.layout);
    const own = all.find((group) => group.tabs.includes(id));
    if (!own) return [];
    const items: TabMenuItem[] = [
      {
        label: "Split right",
        disabled: () => !canSplitTab(id, "right"),
        onSelect: () => splitTab(id, "right"),
      },
      {
        label: "Split down",
        disabled: () => !canSplitTab(id, "bottom"),
        onSelect: () => splitTab(id, "bottom"),
      },
    ];
    all.forEach((group, index) => {
      if (group !== own)
        items.push({
          label: `Move to pane ${index + 1}`,
          onSelect: () => placeTab(group.id, id, "center"),
        });
    });
    if (all.length > 1) items.push({ label: "Close pane", onSelect: () => closePane(own.id) });
    const terminalId = terminalOf(panes.layout, id);
    if (!isChatTab(id)) {
      if (terminalId !== undefined)
        items.push({ label: t("terminals.end"), onSelect: () => void endTerminal(terminalId) });
      // A thread this vault holds can be renamed or removed; removing is refused while a thread
      // runs.
      const thread = threadInVault(threadOf(panes.layout, id));
      if (thread) {
        items.push({
          label: t("bots.thread.renameTab"),
          onSelect: () => setRenamingThread(thread.id),
        });
        items.push({
          label: t("bots.thread.removeTab"),
          disabled: botThreadSnapshot.busy,
          ...(botThreadSnapshot.busy ? { description: t("bots.thread.removeBlocked") } : {}),
          onSelect: () => {
            setRemoveError(null);
            setRemovingThread({
              id: thread.id,
              title: thread.title || t("bots.thread.untitled"),
              hasDraft: thread.draft.length > 0 || (thread.attachments ?? []).length > 0,
            });
          },
        });
      }
      return items;
    }
    if (organization && !panes.layout.drafts?.[id] && !fileOf(panes.layout.files, id))
      items.push({ label: "Rename…", onSelect: () => setRenameSessionId(id) });
    if (
      kindOf(own) === "chat" &&
      !panes.layout.drafts?.[id] &&
      sessionWindowsApi &&
      !recovery &&
      !staleWindow
    )
      items.push({
        label: windowPending.has(id) ? "Opening window…" : "New window",
        disabled: () => windowPending.has(id),
        onSelect: () => {
          setTabWindowNote(null);
          void openSessionWindow(id).then((message) => {
            if (message) setTabWindowNote(message);
          });
        },
      });
    return items;
  }
  paneKeyRef.current = (key) => {
    if (!organization || view !== "chat") return false;
    const l = newestPanes.current;
    if (key === "split") {
      // A focused file pane splits its file and a terminal or thread on screen splits itself;
      // otherwise the selected chat splits.
      const focused = focusedGroup(l);
      const own =
        kindOf(focused) === "file" || (focused.active !== null && !isChatTab(focused.active));
      const tab = own ? focused.active : selectedTab;
      return tab !== null && splitTab(tab, "right");
    }
    if (key === "close") {
      const active = focusedGroup(l).active;
      if (active === null || l.pinned.includes(active)) return false;
      closeChatTab(active);
      return true;
    }
    // Ctrl+N: pane N in tree order takes the focus and shows its chat, and the keyboard goes
    // to that chat's tab. While one pane shows every tab, a file pane is not a real target: it
    // would only focus a pane nobody can see.
    const target = paneGroups(l)[key - 1];
    if (!target || (!visibleMultiPanes && kindOf(target) === "file")) return false;
    uncoverPanes();
    activatePane(target.id);
    const active = focusedGroup(newestPanes.current).active;
    // A pane showing a terminal hands the keyboard to its screen instead.
    if (active !== null && isTerminalTab(active)) focusTerminalTab(active, l);
    else if (active !== null) document.getElementById(`session-tab-${active}`)?.focus();
    return true;
  };
  selectTabAtRef.current = (position) => {
    // The strip shows only in the chat, so Alt+digit has no tab to choose anywhere else.
    if (!organization || view !== "chat") return false;
    // With panes side by side, the digits count the focused pane's own tabs. Terminal tabs
    // count only once the first list has pruned them (`terminalsListed`).
    const shown = (
      visibleMultiPanes ? focusedGroup(panes.layout).tabs : tabs.map((tab) => tab.session_id)
    ).filter(tabDrawn);
    const id = position === 9 ? shown.at(-1) : shown[position - 1];
    if (!id) return false;
    showChat(id);
    return true;
  };
  function quotedTurn(turn: Turn): string {
    const text = [
      turn.user === null ? undefined : sentWords(turn.user.text),
      ...turn.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
    ]
      .filter(Boolean)
      .join("\n\n");
    return quoteTurn(text);
  }
  function quoteIntoDraft(turn: Turn): void {
    const current = editors.getSnapshot().editors[editorKey];
    const text = `${current?.text ? `${current.text}\n\n` : ""}${quotedTurn(turn)}\n\n`;
    editors.edit(editorKey, text, text.length, text.length);
    focusedMessageBox()?.focus();
  }
  /** `key` defaults to the chat on screen's own editor; a launcher draft_chat action passes the
   * target chat's id instead, since selecting that chat (showLauncherChat) only takes effect
   * next render, too late for this render's own `editorKey` to have moved onto it yet. */
  async function appendToDraft(given: string, key: string = editorKey): Promise<boolean> {
    if (!allowEditor(key)) return false;
    await editors.ensure(key);
    // A suggestion can be clicked while the user's own edit is still waiting for autosave.
    const loaded = editors.getSnapshot().editors[key];
    if (loaded?.status === "saving" && !loaded.pendingCommand && !loaded.submitting)
      await editors.flush(key);
    const current = editors.getSnapshot().editors[key];
    if (current?.status !== "saved" || current.pendingCommand || current.submitting) return false;
    const text = `${current.text ? `${current.text}\n\n` : ""}${given}\n\n`;
    editors.edit(key, text, text.length, text.length);
    if (currentComposerTarget.current.key === key) focusedMessageBox()?.focus();
    return true;
  }

  const git =
    gitObservation.state === "not_repository"
      ? undefined
      : {
          branch: gitObservation.branch,
          dirty: gitObservation.state === "known" ? gitDirty : null,
          sha: gitObservation.head,
          refState: gitObservation.ref_state,
          checking: restSnapshot.railsStatus === "loading",
        };
  const lastCommit = gitObservation.head
    ? { sha: gitObservation.head, time: timeLabel(gitObservation.committed_at, now) }
    : undefined;
  const contextPercent =
    selectedView && selectedView.contextPercent !== null ? selectedView.contextPercent : undefined;
  // The rail's files section mounts after the selected chat reports context or touches a file;
  // "touches a file" means some group of the chatDigest ChatSources itself renders is non-empty,
  // under the same vault flag, memoised on the turns array and that flag so a render that changes
  // neither does not rescan every turn.
  const sourcesEnv = useSourcesEnv();
  const selectedInVault = Boolean(selectedView && sourcesEnv?.inVault(selectedView.sessionId));
  const wholeView = selectedId ? chatViews[selectedId] : undefined;
  const selectedViewTurns = wholeView?.turns;
  const selectedDigest = useMemo(
    () => (selectedViewTurns ? chatDigest(selectedViewTurns, selectedInVault) : null),
    [selectedViewTurns, selectedInVault],
  );
  const hasChatFiles = selectedDigest
    ? Object.values(selectedDigest).some((group) => group.length > 0)
    : false;
  const cliVersion = selectedView?.info ? selectedView.info.cli_version : undefined;
  const handoffAgent = selectedId ? nextAgents.get(selectedId)?.agent : undefined;
  const severalAccounts = extraAccounts(shellSnapshot.capabilities).length > 0;
  const composerAgent = handoffAgent ?? selectedAgent;
  const composerAccount = hasOwnAccount(composerAgent) ? accounts[composerAgent] : undefined;
  const composerApi = accountApi(composerAgent);
  const showAccountStatus = normalMode && nav.view === "chat" && composerAccount !== undefined;
  const notReady = notReadyNotice(shellSnapshot, !showAccountStatus);
  let notice: string | undefined;
  if (appSnapshot.status === "unauthorized") notice = "not signed in · relaunch VIKI Agent";
  // Outside a recovery window, both reads start at mount before capabilities resolve the launch
  // route. Stopping the store later cannot prevent 404s and
  // cannot clear the ones already recorded — `error` would then read 404 for the rest of the
  // launch, pointing the user at their network while the recovery view beside it explains the
  // real fault. (Gating on "capabilities not yet known" instead would also cover the few hundred
  // ms before they arrive, at the price of hiding a genuine offline notice on every launch.)
  else if (restSnapshot.error !== null && !shellSnapshot.recovery) notice = "offline · retrying";
  // Claude Code signed out (while still able to start) or git missing: the parts no banner
  // already states.
  else if (notReady !== null) notice = notReady;
  // The newer-transcript notice. Both halves of the comparison are on the wire: catalog reads
  // each transcript's own `version` onto its row, and session.started carries the CLI that
  // actually answered. A transcript written by a newer Claude Code than the one we run may hold
  // entry shapes this build has never seen, and the decision about that is the user's — so it is
  // said, quietly, and nothing is refused.
  // Ordered last: not being signed in, and being offline, are both more urgent and both make
  // the freshness question moot.
  else if (cliVersion !== undefined && isNewerCli(selectedRow?.cli_version, cliVersion)) {
    notice = `newer transcript · written by ${selectedRow?.cli_version}`;
  }

  // The user's own name for their turns. A corrupt document, or an empty string, falls
  // back to Conversation's built-in "You" rather than showing a blank label.
  const storedName = shellSnapshot.settings?.effective["identity.display_name"];
  const displayName = typeof storedName === "string" ? storedName : "";

  // The team's vault: undefined until the listing and capabilities are read, null unless the
  // active workspace is a persistent vault.
  const teamVaultId =
    !shellSnapshot.workspaces || !shellSnapshot.capabilities
      ? undefined
      : shellSnapshot.workspaces.chat_only === false &&
          shellSnapshot.workspaces.workspaces.some(
            (row) =>
              row.workspace_id === activeWorkspaceId && row.kind === "vault" && row.persistent,
          )
        ? activeWorkspaceId
        : null;
  const teamReadiness = useTeamReadiness(
    botsAvailable ? nativeAssetsApi : undefined,
    teamVaultId,
    teamCheck,
  );
  useEffect(() => {
    botThreads.setContext(teamVaultId ?? null, botsAvailable && typeof teamVaultId === "string");
    return () => botThreads.setContext(null, false);
  }, [botThreads, teamVaultId, botsAvailable]);
  // Only the front thread's history loads, and none while the chat is off screen or the
  // connection is not open: a source turn read before the socket opens fails at once and leaves
  // the thread unavailable until Reload. The message box and the sidebar keep following the
  // front thread either way.
  const shownThread = chatViewShown && online ? frontThreadId : null;
  useEffect(() => {
    botThreads.show(shownThread);
  }, [botThreads, shownThread]);
  useEffect(() => {
    if (nav.view === "kanban") setTeamCheck((check) => check + 1);
  }, [nav.view]);
  const teamLive: TeamLive = {
    online,
    sessions: appSnapshot.sessions,
    others: appSnapshot.others,
    routines: routinesStore ? routinesSnapshot : null,
    sessionRows: restSnapshot.sessions,
    nowMs: now,
  };
  // Unstarted profile chats have no native/live listing for the ordinary reload sweep.
  // Restore the remembered, already-bound Bot chat or task thread through source admission.
  const rememberedArchived = Boolean(restoreRef.current && archivedIds.has(restoreRef.current));
  // The selection effect clears the ref before its selected editor has rendered.
  const rememberedRestorePending =
    selectedIdState === null &&
    !rememberedArchived &&
    restoreRef.current &&
    appSnapshot.sessions[restoreRef.current];
  // biome-ignore lint/correctness/useExhaustiveDependencies: one finished attempt; live refs guard the user's navigation and selection
  useEffect(() => {
    const wanted = restoreRef.current;
    if (
      botRestoreAttempted.current ||
      !botsApi ||
      !botsAvailable ||
      !activeWorkspaceId ||
      shellSnapshot.workspaces?.active_id !== activeWorkspaceId ||
      appSnapshot.status !== "open" ||
      nav.view !== "chat" ||
      selectedIdState !== null ||
      !wanted ||
      !archiveMetadataReady ||
      rememberedArchived ||
      !UUID.test(wanted)
    )
      return;
    const controller = new AbortController();
    let ended = false;
    botRestoreAttempted.current = controller.signal;
    const admitted = () =>
      !controller.signal.aborted &&
      restoreRef.current === wanted &&
      selectionRef.current === null &&
      currentNavigation.current.view === "chat" &&
      shellStore.getSnapshot().workspaces?.active_id === activeWorkspaceId;
    void (async () => {
      try {
        const listing = await botsApi.list(controller.signal);
        if (!admitted()) return;
        const bot = listing.bots.find(
          (row) =>
            row.chat_session_id === wanted &&
            row.workspace_id === activeWorkspaceId &&
            row.chat.profile_revision !== null &&
            !row.chat.archived,
        );
        if (!bot) {
          if (!profileLaunchApi || !botsApi.threads) return;
          const preview = await profileLaunchApi.inspect(wanted, controller.signal);
          if (
            !admitted() ||
            preview.session_id !== wanted ||
            preview.workspace_id !== activeWorkspaceId ||
            !preview.launchable
          )
            return;
          const owner = listing.bots.find(
            (row) =>
              row.profile_id === preview.profile_id && row.workspace_id === activeWorkspaceId,
          );
          if (!owner) return;
          const threads = await botsApi.threads(owner.bot_id, controller.signal);
          if (
            !admitted() ||
            !threads.threads.some(
              (thread) =>
                thread.session_id === wanted &&
                thread.profile_revision === preview.profile_revision &&
                !thread.archived,
            )
          )
            return;
          handleProfileSession(wanted, preview.identity ?? null);
          markBotSession(wanted, owner.profile_id);
          openSession(wanted, true);
          return;
        }
        const answer = await botsApi.chat(bot, controller.signal);
        if (!admitted() || !("session_id" in answer.preview)) return;
        const preview = answer.preview;
        if (
          answer.bot_id !== bot.bot_id ||
          answer.state_revision !== bot.state_revision ||
          preview.session_id !== wanted ||
          preview.profile_id !== bot.profile_id ||
          preview.workspace_id !== activeWorkspaceId ||
          preview.profile_revision !== bot.chat.profile_revision
        )
          return;
        handleProfileSession(wanted, preview.identity ?? null);
        markBotSession(wanted, bot.profile_id);
        openSession(wanted, true);
      } catch {
        // Missing/blocked sources stay explicit; this page load does not retry or replace them.
      } finally {
        ended = true;
        if (trackingLaunch && !controller.signal.aborted) setBotRestoreDone(true);
      }
    })();
    return () => {
      controller.abort();
      // A dropped connection or a look at another page cut it off: the chat still waits for it.
      if (!ended) botRestoreAttempted.current = null;
    };
  }, [
    botsApi,
    botsAvailable,
    profileLaunchApi,
    activeWorkspaceId,
    shellSnapshot.workspaces?.active_id,
    appSnapshot.status,
    nav.view,
    selectedIdState,
    archiveMetadataReady,
    rememberedArchived,
  ]);
  // The proposals behind Needs you and the Approvals count, read in the background: on
  // activation, on a workspace change, on a vault git change, after a proposal from the
  // Vault view, and when Approvals closes (showDecisions). A rails poll that changes nothing
  // keeps the trigger, so it reads nothing.
  const attention = useProposalAttention({
    api: decisions,
    workspaceId: activeWorkspaceId,
    enabled:
      !shellSnapshot.recovery &&
      vaultSurfaces(shellSnapshot) &&
      shellSnapshot.workspaces?.chat_only !== true,
    trigger: [rails?.git?.head, rails?.git?.dirty].join("|"),
  });
  const workspaceName = shellSnapshot.capabilities?.workspace.active?.name ?? null;
  const codeActive = shellSnapshot.capabilities?.workspace.active?.kind === "code";
  // Folder labels include a session's additional folders, worktree or different primary folder.
  // Without a roots client, the rail, tabs and header draw no folder label.
  const folderOf = rootsApi
    ? (sessionId: string) =>
        folderLabel(sessionId, roots, shellSnapshot.workspaces?.workspaces ?? [], activeWorkspaceId)
    : undefined;
  // The lookups Live now reads. A routine run is known by its routine's open runs and newest attempts;
  // a Bot's session by the same ids that keep it off the session list (`botChatIds`), named by
  // its binding, its Bot thread seat, its last listed Bot row or the selected Bot chat.
  const routineOfSession = new Map<string, string>();
  for (const item of routinesSnapshot.items) {
    for (const run of openRuns(item)) routineOfSession.set(run.session_id, item.name);
    for (const { session_id } of lastAttempts(item))
      if (!routineOfSession.has(session_id)) routineOfSession.set(session_id, item.name);
  }
  const threadBotName = new Map<string, string>();
  for (const thread of botThreadSnapshot.threads) {
    for (const member of thread.members)
      if (member.sessionId) threadBotName.set(member.sessionId, member.name);
    for (const message of thread.messages) {
      const member = thread.members.find((row) => row.key === message.memberKey);
      if (message.sessionId && member) threadBotName.set(message.sessionId, member.name);
    }
  }
  // When this window last showed each chat: stamped while it is the selected chat on screen, and
  // again on every change to it there, so a reply that finishes while the user watches is seen.
  // In memory only, so a reload starts fresh. Live now's Done reads it. With tabs, the selected
  // chat is on screen only while its own tab is the active tab of a pane drawn (a terminal tab can
  // cover it); the archive and the stale card draw no panes and keep the chat view's own rule.
  const panesOnScreen =
    organization && !staleWindow && !archiveOpen
      ? visibleMultiPanes
        ? paneGroups(panes.layout)
        : [focusedGroup(panes.layout)]
      : null;
  const onScreen = new Set(
    nav.view !== "chat" || shellSnapshot.recovery
      ? []
      : (panesOnScreen?.map((group) => group.active) ?? [selectedId]),
  );
  const chatOnScreen = onScreen.has(selectedId) ? selectedId : null;
  // A file, terminal or thread tab, a saved copy or the middle file preview is in front of the
  // selected chat.
  const chatCovered =
    archiveOpen !== null ||
    codeRequest !== null ||
    (panesOnScreen !== null && !panesOnScreen.some((group) => group.active === selectedId));
  const lastShown = useRef<Map<string, { at: number; turn: string | null }>>(new Map());
  useEffect(() => {
    if (!chatOnScreen) return;
    const last = selectedView?.turns.at(-1);
    const turn = last && last.status !== "running" ? last.id : null;
    lastShown.current.set(chatOnScreen, { at: Date.now(), turn });
  }, [chatOnScreen, selectedView]);
  // What each chat is doing, for the Projects rows' stages: a card waits, a reply runs, or neither.
  const seenLookups = {
    onScreen: chatOnScreen,
    unreadOf: (id: string) => metadata.sessions.some((row) => row.session_id === id && row.unread),
    lastShownOf: (id: string) => lastShown.current.get(id)?.at ?? null,
    shownTurnOf: (id: string) => lastShown.current.get(id)?.turn ?? null,
    handingOf,
  };
  const activityEntries: [string, ChatActivity][] = [];
  for (const [id, held] of Object.entries(appSnapshot.sessions)) {
    if (held.closed) continue;
    const state = chatState(held, seenLookups);
    if (state === "needs" || state === "working") activityEntries.push([id, state]);
  }
  const activityKey = activityEntries.map(([id, state]) => `${id}:${state}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the entries' content; a new array each render is not a change.
  const chatActivity = useMemo(() => new Map(activityEntries), [activityKey]);
  // The chats waiting on a card (permission or question): Kanban's and Bot Home's Needs you list
  // the cards whose live run works in one.
  const askingSessions = useMemo(
    () => new Set([...chatActivity].filter(([, state]) => state === "needs").map(([id]) => id)),
    [chatActivity],
  );
  const sharedSetting = shellSnapshot.settings?.effective["chat.workspace_ids"];
  const sharedWorkspaceIds = useMemo(() => [...new Set(sharedIds(sharedSetting))], [sharedSetting]);
  const ownParts = chatOnScreen === null ? undefined : chats.partsOf(chatOnScreen);
  const inheritedWork = ownParts && {
    sessions: new Set(ownParts.map((part) => part.session_id)),
    sharedWorkspaceIds,
  };
  // A turn that ends in a worktree may have changed its git state: the projects it works in read
  // their health again (the store skips one read less than its gap ago).
  const workingChats = useRef<ReadonlySet<string>>(new Set());
  const workspaceRows = shellSnapshot.workspaces?.workspaces;
  useEffect(() => {
    const working = new Set<string>();
    for (const [id, state] of chatActivity) if (state === "working") working.add(id);
    const projectIds = new Set<string>();
    for (const id of workingChats.current) {
      if (working.has(id)) continue;
      const root = roots.roots.get(id);
      if (root?.worktree_id) {
        projectIds.add(root.workspace_id);
        for (const extra of root.additional_workspace_ids ?? []) projectIds.add(extra);
        continue;
      }
      // A vault chat works in the worktree it made (`workTreeOf`).
      const tree = workTreeOf(id, roots, Boolean(rootsApi), workspaceRows ?? [], activeWorkspaceId);
      if (tree) projectIds.add(tree.workspaceId);
    }
    workingChats.current = working;
    if (projectIds.size > 0) projectsStore?.nudge([...projectIds]);
  }, [chatActivity, roots, projectsStore, rootsApi, workspaceRows, activeWorkspaceId]);
  // Every project and its worktrees as the Projects tree sorts them; the Work tab, Kanban's chips
  // and Live now read a worktree's name and stage from here.
  const projectGroups = projectsOn
    ? projectRows({
        folders: codeFolders,
        roots,
        activity: chatActivity,
        pending: projectsSnapshot.pending,
        decisions: projectsSnapshot.decisions,
        ...(projectsSnapshot.health ? { health: projectsSnapshot.health } : {}),
        ...(projectsSnapshot.pulls ? { pulls: projectsSnapshot.pulls } : {}),
        activeWorkspaceId,
      })
    : [];
  const projectRowOf = (worktreeId: string | null): ProjectRow | null =>
    worktreeId === null
      ? null
      : (projectGroups
          .flatMap((group) => group.rows)
          .find((row) => row.worktreeId === worktreeId) ?? null);
  /** "{name} · {stage}" for a chat that works in a worktree Projects lists (`workTreeOf`: its
   * root's, or the one a vault chat made), else null. */
  const worktreeCaption = (sessionId: string): string | null => {
    const tree = workTreeOf(
      sessionId,
      roots,
      Boolean(rootsApi),
      workspaceRows ?? [],
      activeWorkspaceId,
      sessionId === chatOnScreen ? inheritedWork : undefined,
    );
    const row = projectRowOf(tree?.worktreeId ?? null);
    return row ? `${row.name} · ${stageLabel(row.stage)}` : null;
  };
  /** The name of the chat that handed this one its work, null when it is not known here. */
  const askerOf = (id: string): string | null => {
    const asker = askers.get(id);
    return (asker && sessionLabel(asker, restSnapshot.sessions, metadata.sessions, "")) || null;
  };
  const lookups: LiveNowLookups = {
    titleOf: (id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions),
    botOf: (id) => {
      if (!botChatIds.has(id) && botChat?.sessionId !== id) return null;
      const binding = bindings.get(id);
      const profileId =
        botSessions.get(id) ?? (botChat?.sessionId === id ? botChat.bot.profile_id : undefined);
      return {
        name:
          (typeof binding === "object" && binding !== null ? binding.name : "") ||
          threadBotName.get(id) ||
          (profileId ? botNames.get(profileId) : undefined) ||
          "",
      };
    },
    routineOf: (id) => routineOfSession.get(id) ?? null,
    // A chat in a worktree is captioned with that worktree and its stage (text, not a link).
    ...(folderOf ? { folderOf: (id: string) => worktreeCaption(id) ?? folderOf(id) } : {}),
    ...seenLookups,
    askerOf,
    workOf: (id) =>
      (handoverRecords.get(id) ?? []).filter(isOpenEntry).map((entry) => {
        const { agent, sessionId, callId } = entry;
        const held = chatViews[id];
        const card = held && handoverBlocks(held).find((block) => block.id === callId);
        const { state } = handedFacts(entry, appSnapshot.sessions[sessionId], undefined);
        return {
          needs: state === "needs",
          agent,
          title: sessionLabel(sessionId, restSnapshot.sessions, metadata.sessions, card?.title),
        };
      }),
    requests,
  };
  // The left rail's Bots section. Folds live in this window's memory only; a Bot's default
  // depends on the selected chat, so a toggle flips what the tree draws, not a fixed default.
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // The Kanban cards waiting for the owner, reported by `kanbanCount` below.
  const [cardNeeds, setCardNeeds] = useState<readonly CardNeed[]>([]);
  const [cardTitles, setCardTitles] = useState<CardTitles | null>(null);
  const [createRequest, setCreateRequest] = useState(0);
  const createSeq = useRef(0);
  const [botsChanged, setBotsChanged] = useState(0);
  // Leaving the Bots view reads the rail's list once more: a Bot renamed in Bot settings was never
  // in a list the Bots page showed.
  const viewBefore = useRef(nav.view);
  useEffect(() => {
    const was = viewBefore.current;
    viewBefore.current = nav.view;
    if (was === "bots" && nav.view !== was) setBotsChanged((count) => count + 1);
  }, [nav.view]);
  const railBotsOn = Boolean(botsApi && botsAvailable);
  // A card change reads the list again too, so a routine's run is seen while it is the newest one.
  const kanbanChanges = teamVaultId ? (appSnapshot.kanban?.[teamVaultId] ?? 0) : 0;
  // The refresh key: the Bot-owned rows as one stable string (the list is read again when one
  // appears or changes owner, whatever order the rows come in), and the count of times the Bots
  // page showed a list that differs from the rail's own, or changed a Bot without giving one (a Bot
  // made or changed there, or elsewhere before the page opened, has no session row to move the
  // first part), plus each leave of the Bots view (above).
  const ownerKey = restSnapshot.sessions
    .filter((row) => row.bot_id)
    .map((row) => `${row.session_id}:${row.bot_id}`)
    .sort()
    .join(",");
  // No read before the vault is known (the capabilities and the workspace listing arrive in
  // separate renders, so an earlier read would only be read again) and none in a workspace that
  // is not a vault, where the tree lists nothing and the section says so. The hook keeps its list
  // for the same client, so coming back to a vault shows the rows at once.
  const railBots = useRailBots(
    botsApi && botsAvailable && typeof teamVaultId === "string" ? botsApi : null,
    teamVaultId,
    `${ownerKey}|${botsChanged}|${kanbanChanges}`,
    nav.view !== "bots" || botsSection !== "team",
  );
  // A thread's first send can make its Bot (the relay's `fillSeat`) and bind the member to it: no
  // session row with a `bot_id` appears for a thread turn's chat, so `ownerKey` does not move and
  // the list stays as it was, which names that member "Unavailable Bot" and leaves the Bot out of
  // the Bots section. When the list has been read and a member of this vault's threads is bound to
  // a Bot it lacks, read it once more. Each Bot id is asked for once per window, so a Bot that was
  // removed does not make the list read in a loop; the dependencies are the list and a stable
  // string of the bound ids, since the threads array changes on every store emit.
  const askedForBots = useRef(new Set<string>());
  const boundBotIds = [
    ...new Set(
      botThreadSnapshot.threads
        .filter((thread) => thread.workspaceId === teamVaultId)
        .flatMap((thread) =>
          thread.members.map((member) => member.bot?.bot_id ?? member.botId ?? null),
        )
        .filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ]
    .sort()
    .join(",");
  const railBotRows = railBots.bots;
  const openBotChat =
    botsApi &&
    botsAvailable &&
    selectedId &&
    botChat?.sessionId === selectedId &&
    botChat.workspaceGeneration === activeWorkspaceGeneration.current
      ? botChat
      : null;
  // `botChat` is read once a visit; the Bot's routines and profile change while its chat is open.
  const openBotRow = openBotChat
    ? railBotRows?.find((row) => row.bot_id === openBotChat.botId)
    : undefined;
  const botHere = useMemo(
    () => (openBotChat && openBotRow ? { ...openBotChat, bot: openBotRow } : openBotChat),
    [openBotChat, openBotRow],
  );
  // The server counts a routine's or Decision's run of a card as its first Start, so the card no
  // longer waits here either: its check, retry and hand-offs can ask again. A thread run gives no
  // approval. A new task run can be a Start in another window, so it clears the card once. A run
  // that was there at a vault's first read is no news, and clears nothing.
  const seenTaskRuns = useRef(new Set<string>());
  const seenRunVaults = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: waitForStart only sets state
  useEffect(() => {
    const seen = seenTaskRuns.current;
    const now = new Set<string>();
    for (const bot of railBotRows ?? [])
      for (const run of [...(bot.card_runs ?? []), ...(bot.kanban_runs ?? [])]) {
        const key = `${bot.workspace_id}|${run.ref}|${run.started_at}`;
        if (run.kind === "task") now.add(key);
        const started =
          run.kind === "task" && !seen.has(key) && seenRunVaults.current.has(bot.workspace_id);
        if (run.kind === "routine" || started) waitForStart(bot.workspace_id, run.ref, false);
      }
    seenTaskRuns.current = now;
    for (const bot of railBotRows ?? []) seenRunVaults.current.add(bot.workspace_id);
  }, [railBotRows]);
  const copies = useMemo(
    () =>
      taskCopies(
        teamVaultId,
        roots.worktreesStale ? [] : roots.worktrees,
        projectsOn ? (workspaceRows ?? []) : [],
      ),
    [teamVaultId, roots.worktrees, roots.worktreesStale, projectsOn, workspaceRows],
  );
  const taskLabelOf: TaskLabelOf = (bot, id, title) =>
    botTaskLabel(
      bot,
      id,
      title || (bot.workspace_id === teamVaultId ? lookups.titleOf(id) : ""),
      cardTitles?.workspaceId === teamVaultId ? cardTitles : null,
      copies,
      projectsSnapshot.pulls,
    );
  const botTask =
    botHere && !botHere.main && botHere.bot.workspace_id === teamVaultId
      ? taskLabelOf(
          botHere.bot,
          botHere.sessionId,
          headerTitle === "Untitled session" ? (botHere.threadTitle ?? "") : headerTitle,
        )
      : null;
  const railCardWorktrees = cardWorktrees({
    groups: projectGroups,
    ...(projectsSnapshot.pulls ? { pulls: projectsSnapshot.pulls } : {}),
    ...(projectsSnapshot.health ? { health: projectsSnapshot.health } : {}),
    vaultId: teamVaultId ?? "",
    refs: new Set(
      (railBotRows ?? []).flatMap((bot) =>
        bot.workspace_id === teamVaultId ? (bot.card_runs ?? []).map((run) => run.ref) : [],
      ),
    ),
  });
  useEffect(() => {
    if (!railBotRows || boundBotIds === "") return;
    const held = new Set(railBotRows.map((row) => row.bot_id));
    const missing = boundBotIds
      .split(",")
      .filter((id) => !held.has(id) && !askedForBots.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) askedForBots.current.add(id);
    setBotsChanged((count) => count + 1);
  }, [railBotRows, boundBotIds]);
  // Held, sent-to Bot chats that no session row names yet, so a chat started a moment ago shows
  // under its Bot before the next rows poll. Left out: routine runs and Bot-thread members.
  const pendingBotChats = new Map<string, string>();
  if (railBotsOn) {
    const rowIds = new Set(restSnapshot.sessions.map((row) => row.session_id));
    for (const [id, held] of Object.entries(appSnapshot.sessions)) {
      if (held.closed || held.turns.length === 0 || rowIds.has(id)) continue;
      if (routineOfSession.has(id) || threadBotName.has(id)) continue;
      const profileId = botSessions.get(id);
      const botId =
        botHere?.sessionId === id
          ? botHere.botId
          : railBots.bots?.find(
              (row) => row.profile_id === profileId && row.workspace_id === teamVaultId,
            )?.bot_id;
      if (botId) pendingBotChats.set(id, botId);
    }
  }
  const pendingKey = [...pendingBotChats].join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `lookups`, `teamLive` and `pendingBotChats` are rebuilt every render; the data they read, and the minute, are the keys
  const tree = useMemo(
    () =>
      botTree({
        bots: railBots.bots,
        activeWorkspaceId: teamVaultId ?? null,
        rows: restSnapshot.sessions,
        pending: pendingBotChats,
        selectedId,
        folds,
        nowMs: now,
        listingComplete: listingReady,
        archived: archivedIds,
        live: teamLive,
        stateOf: (id) => {
          const held = appSnapshot.sessions[id];
          return held && !held.closed ? chatState(held, lookups) : null;
        },
        titleOf: lookups.titleOf,
      }),
    [
      railBots.bots,
      teamVaultId,
      restSnapshot,
      pendingKey,
      selectedId,
      folds,
      Math.floor(now / 60_000),
      listingReady,
      archivedIds,
      appSnapshot,
      metadata.sessions,
      chatOnScreen,
      online,
      routinesSnapshot,
      rails,
    ],
  );
  function toggleFold(key: string): void {
    const bot = tree.bots.find(
      (node) => botFoldKey(node.bot.bot_id) === key || olderFoldKey(node.bot.bot_id) === key,
    );
    const open =
      key === BOTS_FOLD
        ? tree.open
        : key === CHATS_FOLD
          ? foldOpen(folds, CHATS_FOLD, true)
          : bot && botFoldKey(bot.bot.bot_id) === key
            ? bot.open
            : (bot?.olderOpen ?? false);
    setFolds((previous) => new Map(previous).set(key, !open));
  }
  // One main-chat request in flight per (client, vault); the effect's cleanup aborts it when
  // either changes and on unmount.
  const mainChatRequest = useRef<{
    botId: string;
    controller: AbortController;
    /** Whether its answer still opens the chat: not once the user has gone elsewhere since. */
    wanted(): boolean;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new client or vault drops the request
  useEffect(
    () => () => {
      mainChatRequest.current?.controller.abort();
      mainChatRequest.current = null;
    },
    [botsApi, teamVaultId],
  );
  const railOpen = useRef({ navigate, openSession, showBot });
  useEffect(() => {
    railOpen.current = { navigate, openSession, showBot };
  });
  function openBotMainChat(bot: BotRow, modalOrigin?: HTMLElement): void {
    const api = botsApi;
    if (!api) return;
    const pending = mainChatRequest.current;
    if (pending) {
      if (pending.botId === bot.bot_id && pending.wanted()) return;
      pending.controller.abort();
      mainChatRequest.current = null;
    }
    if (tree.bots.find((node) => node.bot.bot_id === bot.bot_id)?.status.state === "unavailable") {
      showBot(bot.bot_id, modalOrigin);
      return;
    }
    if (appSnapshot.sessions[bot.chat_session_id]) {
      if (navigate({ view: "chat" }, undefined, modalOrigin))
        openSession(bot.chat_session_id, true);
      return;
    }
    const controller = new AbortController();
    const clickedFrom = currentNavigation.current;
    const selection = selectionGeneration.current;
    // Showing a terminal, thread or file tab changes only the layout.
    const tabInFront = focusedGroup(newestPanes.current).active;
    const wanted = () =>
      !controller.signal.aborted &&
      currentNavigation.current === clickedFrom &&
      selectionGeneration.current === selection &&
      focusedGroup(newestPanes.current).active === tabInFront;
    mainChatRequest.current = { botId: bot.bot_id, controller, wanted };
    api
      .chat(bot, controller.signal)
      .then(
        (result) => result.preview,
        () => null,
      )
      .then((preview) => {
        if (!wanted()) return;
        const open = railOpen.current;
        // The drawer the click came from may have closed while the chat was prepared, and a modal
        // that is gone is no origin: the Vault refuses one.
        const origin =
          modalOrigin?.isConnected && modalOrigin.getAttribute("aria-modal") === "true"
            ? modalOrigin
            : undefined;
        if (
          preview &&
          "session_id" in preview &&
          preview.workspace_id === shellStore.getSnapshot().workspaces?.active_id &&
          preview.session_id === bot.chat_session_id &&
          preview.profile_id === bot.profile_id
        ) {
          handleProfileSession(preview.session_id, preview.identity ?? null);
          markBotSession(preview.session_id, bot.profile_id);
          if (open.navigate({ view: "chat" }, undefined, origin))
            open.openSession(preview.session_id, true);
        } else open.showBot(bot.bot_id, origin);
      })
      .finally(() => {
        if (mainChatRequest.current?.controller === controller) mainChatRequest.current = null;
      });
  }
  // Live now's pin: the chat on screen keeps the place it had in the render before it came on
  // screen (a Live now row, or the list) until another chat comes on screen or none does. A chat
  // opened from the list joins Live now when it needs the user, and then stays there too. The
  // refs are written during render, as `lastListingReady` is, so a repeated render reads the same
  // pin and no effect has to settle it (an effect would show one frame with the row moved).
  const livePin = useRef<Pin | null>(null);
  const livePlaces = useRef<LiveNowPlaces>(new Map());
  const lastLiveNowIds = useRef<ReadonlySet<string>>(new Set());
  if (chatOnScreen === null) livePin.current = null;
  else if (livePin.current?.sessionId !== chatOnScreen || !livePin.current.live) {
    const before = livePin.current;
    // The same chat with another agent stays where it is.
    const same = before && chats.keyOf(before.sessionId) === chats.keyOf(chatOnScreen);
    const live = (same && before.live) || lastLiveNowIds.current.has(chatOnScreen);
    livePin.current = { sessionId: chatOnScreen, live };
  }
  const rowContext = { app: appSnapshot, elsewhere: elsewhereMap(appSnapshot) };
  /** The test wait of a chat in Live now that has finished, by the dated list's rule for its rows. */
  const liveTestWait = ({
    sessionId,
    kind,
    state,
  }: Pick<LiveNowRow, "sessionId" | "kind" | "state">) =>
    sessionId !== undefined &&
    kind === "chat" &&
    (state === "done" || state === "ready") &&
    !archivedIds.has(sessionId) &&
    rowState({ session_id: sessionId }, rowContext) === "live"
      ? testWaitOf(sessionId)
      : undefined;
  // A chat marked as waiting for tests stands in the dated list, which shows the mark.
  const liveNowSessions = liveNowOf(appSnapshot, lookups, livePin.current).filter(
    (row) => !chats.earlier.has(row.sessionId) && !liveTestWait(row)?.marked,
  );
  const liveNowIds = new Set(liveNowSessions.map((session) => session.sessionId));
  lastLiveNowIds.current = liveNowIds;
  // What SessionList's own colour bar reads (`organization.colorOf`): none without organization.
  const colorOf = (sessionId: string) =>
    metadata.sessions.find((row) => row.session_id === sessionId)?.color ?? null;
  const chatRow = (session: LiveNowSession): LiveNowRow => ({
    key: rowKeyOf(session.sessionId),
    sessionId: session.sessionId,
    kind: session.kind,
    state: session.state,
    title: session.title,
    caption: session.caption,
    line: session.line,
    ...(session.kind === "chat" ? { who: chatWho(session.sessionId) } : {}),
    ...(session.since ? { since: session.since } : {}),
    color: organization ? colorOf(session.sessionId) : null,
    selected: session.sessionId === selectedId,
    onOpen: () => openSidebarSession(session.sessionId),
    ...(session.stoppable ? { onStop: () => void viki.actions.interrupt(session.sessionId) } : {}),
    onClose: () => requestClose(session.sessionId),
  });
  // The chats' rows; the terminals' and what else waits join them in `liveNow`.
  const chatLiveRows = liveNowSessions.map(chatRow);
  // The landing reads every listed chat; only the list itself leaves out Live now's sessions.
  const grouping = (rows: typeof sidebarSessions) =>
    organization
      ? organizedSessions(rows, metadata.sessions, now, showArchived)
      : groupSessions(rows, now);
  const allGrouped = grouping(sidebarSessions);
  // One object identity for as long as both clients live: `VaultBrowser` keys its listing,
  // bookmark and note reads on `api`, so a fresh object per render would re-read on every render.
  const vaultBrowserApi = useMemo(
    () => (vaultApi && excerpts ? { ...vaultApi, excerpt: excerpts.excerpt } : vaultApi),
    [vaultApi, excerpts],
  );
  const currentVaultReader = useRef(vaultBrowserApi ?? vaultApi);
  currentVaultReader.current = vaultBrowserApi ?? vaultApi;
  // The one Save gate: the vault view's Save, note actions, recovery panel and memory
  // panel, and the composer's keep-in-vault all read it, so no surface offers a write Save would
  // not. A protected vault takes only Propose, which writes no vault, so it has its own scope.
  const activeVault = shellSnapshot.workspaces?.workspaces.find(
    (item) => item.workspace_id === shellSnapshot.workspaces?.active_id,
  );
  // What an app update brought to the active vault. Told only where its chat and pages can act.
  const updatesVault =
    !shellSnapshot.recovery &&
    nav.view !== "onboarding" &&
    shellSnapshot.capabilities !== null &&
    vaultSurfaces(shellSnapshot) &&
    shellSnapshot.workspaces?.chat_only === false &&
    activeVault?.kind === "vault" &&
    activeVault.bootstrap !== "pending" &&
    activeVault.root_available
      ? activeVault.workspace_id
      : null;
  const vaultUpdates = useVaultUpdates({
    vaultId: updatesVault,
    effective: shellSnapshot.settings?.effective ?? null,
    starterPlan: shell?.starterPlan,
    botsApi: botsAvailable ? botsApi : undefined,
    profileApi,
    patch: (changes) => shellStore.patch(changes),
    knownIds: shellSnapshot.workspaces?.workspaces.map((item) => item.workspace_id) ?? [],
    // Updates are taken on Settings pages and in chats: read again on the way there and back.
    refreshKey: nav.view,
  });
  // Instructions and Persona compares a hand-built vault from the version saved for it.
  const savedBase = activeVault
    ? seenOf(shellSnapshot.settings?.effective, activeVault.workspace_id).base
    : undefined;
  const personaStarterPlan = useMemo(() => {
    const read = shell?.starterPlan;
    return read && ((id: string) => read(id, savedBase));
  }, [shell, savedBase]);
  const autoSetting = shellSnapshot.settings?.effective["bots.auto_projects"];
  // Stable while the setting is, so the runners' props do not change on every render.
  const autoIds = useMemo(() => new Set(sharedIds(autoSetting)), [autoSetting]);
  // The projects whose proven cards the server lands: switched on, writable, with a proof command.
  const proofSetting = shellSnapshot.settings?.effective[PROOF_COMMANDS];
  const folderRows = shellSnapshot.workspaces?.workspaces;
  const settingsReadOnly = shellSnapshot.settings?.read_only === true;
  const landingIds = useMemo(() => {
    const commands = settingsReadOnly ? null : proofPolicies(proofSetting);
    const writable = new Set(
      folderRows?.flatMap((row) => (row.policy === "ordinary" ? [row.workspace_id] : [])),
    );
    return new Set([...autoIds].filter((id) => commands?.has(id) && writable.has(id)));
  }, [autoIds, proofSetting, settingsReadOnly, folderRows]);
  const botMemoryReader = activeVault?.policy === "ordinary" ? vaultApi : appMemoryApi;
  const botMemoryApi =
    botMemoryReader &&
    !shellSnapshot.recovery &&
    !codeActive &&
    activeVault?.kind === "vault" &&
    shellSnapshot.capabilities?.workspace.active?.id === activeVault.workspace_id &&
    activeVault.persistent &&
    activeVault.root_available
      ? botMemoryReader
      : undefined;
  const [memoryReader, setMemoryReader] = useState<{
    botId: string;
    workspaceId: string;
    ref: string;
  } | null>(null);
  const botActivityMemory =
    botMemoryApi &&
    botHere &&
    selectedId &&
    botHere.sessionId === selectedId &&
    activeVault &&
    botHere.bot.workspace_id === activeVault.workspace_id &&
    botHere.bot.workspace?.active === true &&
    botHere.bot.workspace.policy === activeVault.policy &&
    (!botHere.main || botHere.bot.chat_session_id === selectedId)
      ? {
          api: botMemoryApi,
          sessionId: selectedId,
          botId: botHere.botId,
          workspaceId: activeVault.workspace_id,
          activeWorkspaceId: activeVault.workspace_id,
          workspacePolicy: activeVault.policy,
          ...(activeVault.policy === "ordinary"
            ? {
                onOpenInVault: (ref: string) => {
                  openVaultNote(ref);
                },
              }
            : {}),
          onOpenUrl: viki.actions.openUrl,
        }
      : undefined;
  const selectedVaultId = shellSnapshot.workspaces?.selected_id;
  const personaNextLaunch =
    shellSnapshot.capabilities?.workspace.restart_required &&
    selectedVaultId &&
    selectedVaultId !== shellSnapshot.workspaces?.active_id
      ? shellSnapshot.workspaces?.workspaces.find((item) => item.workspace_id === selectedVaultId)
          ?.name
      : undefined;
  const writeScope =
    shellSnapshot.workspaces?.chat_only === false &&
    activeVault?.persistent &&
    activeVault.policy === "ordinary" &&
    activeVault.bootstrap === "complete" &&
    activeVault.root_available &&
    activeVault.root_physical_id
      ? {
          workspaceId: activeVault.workspace_id,
          policyRevision: activeVault.policy_revision,
          rootPhysicalId: activeVault.root_physical_id,
        }
      : null;
  const openNoteDraftRef = useRef(openNoteDraft);
  openNoteDraftRef.current = openNoteDraft;
  const writeWorkspaceId = writeScope?.workspaceId;
  const draftMarkdownInVault = useCallback(
    (content: string) => {
      const current = shellStore.getSnapshot();
      if (writeWorkspaceId === undefined || current.workspaces?.active_id !== writeWorkspaceId)
        return;
      openNoteDraftRef.current({ ref: "", content });
    },
    [shellStore, writeWorkspaceId],
  );
  // The vault whose code cards the window starts, checks and publishes by itself: an ordinary or a
  // protected one, whose Bots edit the cards. The app saves to an ordinary vault only (`writeScope`);
  // a read-only vault starts no card. A vault opened from an existing folder counts; only one still
  // being set up (`bootstrap` pending) doesn't.
  const lineScope =
    shellSnapshot.workspaces?.chat_only === false &&
    activeVault?.persistent &&
    (activeVault.policy === "ordinary" || activeVault.policy === "protected") &&
    activeVault.bootstrap !== "pending" &&
    activeVault.root_available
      ? { workspaceId: activeVault.workspace_id }
      : null;
  // A missing vault folder prevents registration changes, but forgetting the registration needs
  // no folder; only the forget-only recovery panel follows this scope.
  const strandedScope =
    shellSnapshot.workspaces?.chat_only === false &&
    activeVault?.persistent &&
    activeVault.policy === "ordinary" &&
    activeVault.bootstrap === "complete" &&
    !activeVault.root_available;
  const protectedScope =
    activeVault?.policy === "protected" && activeVault.root_physical_id
      ? {
          policyRevision: activeVault.policy_revision,
          rootPhysicalId: activeVault.root_physical_id,
        }
      : null;
  const memoryScope = writeScope ?? protectedScope;

  const effectiveSettings = shellSnapshot.settings?.effective;
  const codeFontSize = effectiveSettings?.["workbench.code_font_size"];
  // One object identity while both clients live, so the code preview's recovery list does not
  // re-read on every render.
  const codeRecovery = useMemo(
    () =>
      vaultApi && vaultOpsApi
        ? {
            list: (signal?: AbortSignal) => vaultApi.recovery(signal),
            finish: (id: string) => vaultOpsApi.resolve(id, "finish"),
            forget: (id: string) => vaultOpsApi.resolve(id, "forget"),
          }
        : undefined,
    [vaultApi, vaultOpsApi],
  );
  const assistantNameValue = effectiveSettings?.["identity.assistant_name"];
  const assistantAvatarValue = effectiveSettings?.["identity.assistant_avatar_id"];
  const userAvatarValue = effectiveSettings?.["identity.user_avatar_id"];
  const quietStart = effectiveSettings?.["notifications.quiet_start"];
  const quietEnd = effectiveSettings?.["notifications.quiet_end"];
  const routineControls = {
    paused: effectiveSettings?.["routines.paused"] === true,
    notificationsEnabled: effectiveSettings?.["notifications.enabled"] === true,
    quietStart: typeof quietStart === "string" ? quietStart : null,
    quietEnd: typeof quietEnd === "string" ? quietEnd : null,
    permission: notifier.permission(),
  };
  useRoutineNotifications({
    snapshot: routinesSnapshot,
    sessions: appSnapshot.sessions,
    enabled: routineControls.notificationsEnabled,
    quietStart: routineControls.quietStart,
    quietEnd: routineControls.quietEnd,
    notifier,
    onOpen: onRoutineNotice,
  });
  // Publish one sources environment for every chip and SourcesStrip read. `recovery` is
  // read as the raw `shellSnapshot.recovery`, not the later `const recovery` of the same name
  // (still in its temporal dead zone this early); `writeScope`/`protectedScope` below are already
  // declared above this call, so reading them directly carries no such risk.
  usePublishSources({
    workspaceId: activeWorkspaceId,
    kind: shellSnapshot.capabilities?.workspace.active?.kind ?? "scratch",
    chatOnly: shellSnapshot.capabilities?.workspace.chat_only ?? true,
    roots,
    rootsTracked: Boolean(rootsApi),
    ...((vaultBrowserApi ?? vaultApi) ? { vault: vaultBrowserApi ?? vaultApi } : {}),
    ...(conversationSearch ? { search: conversationSearch } : {}),
    save: shellSnapshot.recovery ? null : writeScope ? "editor" : protectedScope ? "handoff" : null,
    openNote: openVaultNote,
    openFolder: openVault,
    openUrl: viki.actions.openUrl,
    openDraft: openNoteDraft,
    handoff: restoreText,
  });
  // The app-wide identity every name site reads through IdentityContext: the top bar and the
  // rails always render with this one. A bound chat's own identity, when the session has one
  // pinned, is `chatIdentity` below.
  const identity = useMemo<Identity>(
    () => ({
      assistantName:
        typeof assistantNameValue === "string" && assistantNameValue !== ""
          ? assistantNameValue
          : "VIKI",
      assistantAvatarId: typeof assistantAvatarValue === "string" ? assistantAvatarValue : null,
      userAvatarId: typeof userAvatarValue === "string" ? userAvatarValue : null,
      profile: null,
      urls: avatarUrls,
      avatars: avatars ?? null,
    }),
    [assistantNameValue, assistantAvatarValue, userAvatarValue, avatarUrls, avatars],
  );
  // The sessions of the routines' own open runs (`openRuns`, every one, not only the newest): a
  // routine's run notices come from useRoutineNotifications above, so this hook stays quiet about
  // the same session (see state/runNotifications.ts's doc).
  const routineRunSessions = useMemo(
    () =>
      new Set(
        routinesSnapshot.items.flatMap((item) => openRuns(item).map((run) => run.session_id)),
      ),
    [routinesSnapshot.items],
  );
  /** The name of the Bot whose chat `id` is, as far as this window knows it; null otherwise. */
  const botNameOf = (id: string): string | null =>
    identityFor(id).profile?.name ?? botNodeOf(id)?.name ?? null;
  useRunNotifications({
    groups: runGroups,
    sessions: appSnapshot.sessions,
    exclude: routineRunSessions,
    assistantName: identity.assistantName,
    botNameOf,
    enabled: routineControls.notificationsEnabled,
    quietStart: routineControls.quietStart,
    quietEnd: routineControls.quietEnd,
    notifier,
    onOpen: onRunNotice,
  });
  const cardArrival = useCardArrivals({
    groups: runGroups,
    sessions: appSnapshot.sessions,
    assistantName: identity.assistantName,
    botNameOf,
    whereOf: (id) =>
      id === selectedId
        ? tf("shell.needs_you.this_chat", {})
        : sessionLabel(id, restSnapshot.sessions, metadata.sessions),
  });
  const readAloudSettings = useReadAloudSettings(effectiveSettings, shellStore, () =>
    navigate({ view: "settings", page: "chat" }),
  );

  // The chat column follows chatKey: the live selection; with nothing selected, the new-chat
  // editor's key (which may name a closed chat, whose next send reopens it); null
  // for a closed or not-yet-live selection. An armed fork's editor writes to its own key
  // (`editorKey`) instead; the column still follows the selected source chat.
  const chatKey = selectedId ?? (selectedIdState === null ? newEditorId : null);
  const chatBinding =
    chatKey === null
      ? undefined
      : selectedId !== null && !CHAT_CAPABILITIES[selectedAgent].profiles && !isAgentBot(selectedId)
        ? "unbound"
        : bindings.get(chatKey);
  // The chat column's own identity. With no profile client, no key, or an unbound key: the same
  // `identity` object, so the nested provider below changes nothing. A bound identity replaces
  // the assistant name and adds the `profile` chip data. Unknown, or bound with no identity:
  // unresolved, so the chat shows no assistant name or face until its binding is known. The
  // user's own name and avatar and the shared cache and client always stay the app's.
  const chatIdentity = useMemo<Identity>(() => {
    if (!profileLaunchApi || chatKey === null || chatBinding === "unbound") return identity;
    if (!chatBinding) return { ...identity, unresolved: true };
    return boundIdentity(
      identity,
      chatBinding,
      botSessions.get(chatKey) ??
        (botChat?.sessionId === chatKey ? botChat.bot.profile_id : undefined),
    );
  }, [identity, profileLaunchApi, chatKey, chatBinding, botSessions, botChat]);
  const [boundIdentities] = useState(createBoundIdentityCache);
  /** A chat's identity in a pane other than the focused one: its profile once this window knows
   * the chat is bound, else the app's, since a binding is inspected only for the selected chat. */
  function identityFor(id: string): Identity {
    const binding = bindings.get(id);
    return typeof binding === "object" && binding !== null
      ? boundIdentities.get(
          id,
          identity,
          binding,
          botSessions.get(id) ?? (botChat?.sessionId === id ? botChat.bot.profile_id : undefined),
        )
      : identity;
  }

  // The chip before a chat's first session.started: a new chat's defaults, or an opened chat's
  // saved choice, with the provider's last model list. Off without the prefs client, so nothing
  // is fetched; on only for a chat known unbound, so a bound or not-yet-known one gets no chip
  // until its session starts.
  const prestartModels = useMemo(
    () =>
      profileLaunchApi
        ? (signal: AbortSignal) =>
            profileLaunchApi.models("claude", signal).then((view) =>
              // A fresh install has not observed a Claude chat yet. Offer CLI aliases
              // without treating them as a verified catalog for profile launches.
              view.models.length
                ? view.models
                : ["default", "sonnet", "opus", "haiku"].map((value) => ({
                    value,
                    label: value,
                    description: "Claude Code alias · availability depends on your account",
                  })),
            )
        : undefined,
    [profileLaunchApi],
  );
  // Keyed on the error object itself, not `seq`: the reducer keeps the same `error` reference
  // across every later event while it stays set (it clears only at session.started/user.message),
  // so a `seq`-keyed trigger re-runs on every one of those unrelated events. A genuinely new
  // start refusal (an error the reducer sets outside a running turn — the shape every profile
  // launch guard failure takes) replaces the object, which is exactly the case that must
  // re-inspect a review opened before the refusal, or never opened.
  const profileReviewRefreshKey = selectedView?.error ?? undefined;
  // presence() reports "waiting" the moment a card opens, even mid-turn — exactly when the Stop
  // pill (and Esc, and the busy-refusal Enter guards) must NOT disappear, so running is read off
  // the turn itself rather than presence. Only the SAME check the reducer used to leave the turn
  // "running" qualifies: a turn that finished (success/cancelled/error) is never "running" again.
  const lastTurn = selectedView?.turns.at(-1);
  const runningComposer = lastTurn?.status === "running";
  function activityFor(
    selectedView: SessionView | undefined,
    agent: ChatAgent = "claude",
  ): ComposerActivity {
    const lastTurn = selectedView?.turns.at(-1);
    const runningComposer = lastTurn?.status === "running";
    if (!online)
      return {
        state: "offline",
        label:
          appSnapshot.status === "unauthorized"
            ? "Sign in required"
            : appSnapshot.status === "incompatible"
              ? "Connection incompatible"
              : appSnapshot.status === "connecting"
                ? "Connecting"
                : appSnapshot.status === "reconnecting"
                  ? "Reconnecting"
                  : "Disconnected",
      };
    if (selectedView && !selectedView.synced)
      return { state: "idle", label: "Syncing conversation" };
    if (selectedView?.cards.length)
      return {
        state: "waiting",
        label: selectedView.cards.some((card) => card.kind === "question")
          ? "Waiting for your answer"
          : selectedView.cards.some(
                (card) => card.kind === "permission" && card.data.kind === "plan",
              )
            ? "Waiting for plan approval"
            : "Waiting for approval",
      };
    if (selectedView?.closed) return { state: "idle", label: "Conversation closed" };
    if (selectedView?.error || selectedView?.blocked)
      return { state: "error", label: "Conversation needs attention" };
    if (runningComposer) {
      const lastBlock = lastTurn?.blocks.at(-1);
      const openRow =
        lastBlock?.kind === "tools" ? lastBlock.rows.findLast((row) => !row.done) : undefined;
      const label = selectedView?.compacting
        ? "Compacting context"
        : selectedView && presence(selectedView) === "thinking"
          ? "Thinking"
          : openRow
            ? openRow.command
              ? `Running ${openRow.row.head} ${openRow.row.rest}`.trimEnd()
              : openRow.tool.startsWith("mcp__")
                ? "Using a tool"
                : `Using ${openRow.tool}`
            : lastBlock?.kind === "routing" && lastBlock.status === "running"
              ? "Working with an agent"
              : ((selectedView && handoverWait(selectedView)) ?? "Writing");
      return {
        state: "active",
        label,
        ...(lastTurn && turnStartedAt(lastTurn)
          ? { since: Date.parse(turnStartedAt(lastTurn) ?? "") }
          : {}),
      };
    }
    if (lastTurn?.status === "error") return { state: "error", label: "Reply failed" };
    if (
      !hasOwnAccount(agent) &&
      !selectedView?.info &&
      !commandFor("session.new", shellSnapshot, view).enabled
    )
      return { state: "error", label: "Session start unavailable" };
    return { state: "idle", label: selectedView ? "No reply in progress" : "Start a conversation" };
  }
  // The independent fork draft stays with its source selection even after that source closes.
  const editorKey =
    forkArmedFrom === selectedIdState && forkEditorId
      ? forkEditorId
      : (selectedIdState ?? newEditorId);
  const editor = editorSnapshot.editors[editorKey];
  const refusalNote = sendRefusals[editorKey] ?? null;
  function setRefusalNote(note: string | null): void {
    setSendRefusals((current) => ({ ...current, [editorKey]: note }));
  }
  // A pane/single-mode transition remounts even the same editor's Composer.
  const composerOwner = `${
    visibleMultiPanes ? `pane:${panes.layout.focusedChat ?? panes.layout.focused}` : "single"
  }:${editorKey}`;
  const currentComposerTarget = useRef({ key: editorKey, id: selectedId, owner: composerOwner });
  currentComposerTarget.current = { key: editorKey, id: selectedId, owner: composerOwner };
  function composerTargetMatches(key: string, id: string | null): boolean {
    return (
      currentComposerTarget.current.key === key &&
      currentComposerTarget.current.id === id &&
      selectionRef.current === id &&
      editors.getSnapshot().selectedKey === key
    );
  }
  // RetryReview's own fill button stays disabled unless this is true.
  const editorEmpty = !editor?.text && !editor?.attachments?.length;
  const dictationApi = useContext(DictationContext);
  const markdownParser = useContext(MarkdownParserContext);
  // Whether VIKI's launcher panel is open. The open panel owns the window's voice (one voice
  // conversation per window): the main loop below leaves and the main boxes' captures are
  // cancelled while it is open, and its own loop (`launcherVoice`) leaves once it closes.
  const [launcherOpen, setLauncherOpen] = useState(false);
  const launcherShown = Boolean(decisionApi) && normalMode && !staleWindow;
  const launcherPanelOpen = launcherOpen && launcherShown;
  // The pane the `composer` slot renders in, and the tab in front there: a file, terminal or thread
  // tab takes the Message box off the page while its chat stays selected.
  const composerPane = visibleMultiPanes
    ? panesOnScreen?.find(
        (group) => group.id === (panes.layout.focusedChat ?? panes.layout.focused),
      )
    : panesOnScreen?.[0];
  const composerTab = composerPane?.active ?? null;
  const handsFree = useHandsFree({
    dictationApi,
    view: selectedView,
    readAloud: readAloudSettings,
    sessionKey: composerOwner,
    parser: markdownParser,
    // Where the `composer` slot below renders (`view` itself is derived further down), and not
    // while VIKI's panel is open.
    chatShown:
      !shellSnapshot.recovery &&
      nav.view === "chat" &&
      !staleWindow &&
      !archiveOpen &&
      codeRequest === null &&
      !handoffBlocked &&
      !archivingNow.current.has(editorKey) &&
      !selectedView?.openRefused &&
      (composerTab === null || composerTab === selectedTab || composerTab === editorKey) &&
      !launcherPanelOpen,
  });
  /** What the command record says about the submission the chips rode. `CommandRunner` settles the
   * POST inside `accept()`, when the row is written, so `accepted` says nothing about the excerpts:
   * the dispatch resolves them afterwards. Any later state does say, and a settled excerpt refusal
   * means the quotation never left the app — so it goes back in the composer, where each chip is
   * read again against the note as it is now and a changed one offers its Refresh. */
  function settleExcerpts(receipt: CommandReceipt): void {
    const sent = sentExcerpts.current.get(receipt.command_id);
    if (!sent || receipt.state === "accepted") return;
    sentExcerpts.current.delete(receipt.command_id);
    if (excerptRefusal(receipt))
      setEditorExcerpts(sent.editorKey, (parts) => sent.parts.reduce(withExcerpt, parts));
  }

  // The pending editor's own Check send result and Recheck the same send's receipt land here; the
  // send history's reads, the ones left after acceptance cleared the draft, come through
  // DraftRecovery below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: settleExcerpts reads a ref and this receipt only; taking it as a dependency would re-run the body on every render and undo the user's own Remove.
  useEffect(() => {
    for (const entry of Object.values(editorSnapshot.editors)) {
      if (entry.lastReceipt) settleExcerpts(entry.lastReceipt);
    }
  }, [editorSnapshot.editors]);

  const editorAvailable = editors.capacityAvailable(editorKey);
  useEffect(() => {
    // A recovery window serves no /api/v2/drafts route; asking anyway would only collect 404s.
    // Declared defence, not a guard with a reachable case today: the one read this window makes
    // is the mount-time one, which leaves before capabilities can report recovery, and the
    // recovery view renders no rail and no composer, so nothing can change `editorKey` after it.
    if (
      !editorAvailable ||
      durableSuspended.current ||
      handoffBlocked ||
      (selectedView?.openRefused && selectedView.openRefused !== "model_review_required")
    )
      return;
    editors.select(editorKey);
  }, [editors, editorKey, editorAvailable, handoffBlocked, selectedView?.openRefused]);

  const visibleEditorKeys =
    visibleMultiPanes &&
    nav.view === "chat" &&
    !shellSnapshot.recovery &&
    !staleWindow &&
    !archiveOpen &&
    !handoffBlocked
      ? paneGroups(panes.layout)
          .flatMap((group) => {
            if (kindOf(group) === "file") return [];
            const view = group.active ? appSnapshot.sessions[group.active] : undefined;
            if (
              group.active &&
              !panes.layout.drafts?.[group.active] &&
              (!view || (view.openRefused && view.openRefused !== "model_review_required"))
            )
              return [];
            return [
              group.active === forkArmedFrom && forkEditorId
                ? forkEditorId
                : (group.active ?? emptyPaneEditor(group.id)),
            ];
          })
          .join(",")
      : "";
  useEffect(() => {
    if (durableSuspended.current) return;
    for (const key of visibleEditorKeys.split(",").filter(Boolean)) {
      if (editors.capacityAvailable(key)) void editors.ensure(key);
    }
  }, [editors, visibleEditorKeys]);

  // Which subscription each session's cards were last checked under. A fresh one (a reconnect,
  // a reopen) is when an answer whose result was never heard is worth asking about again.
  const syncedRef = useRef(new Map<string, string>());
  // Every open card, in every session this window holds — not only the one on screen — is looked
  // up once, so a card answered in another window or before a reload says so rather than
  // offering the opposite choice. An entry is dropped when its card leaves the view.
  useEffect(() => {
    const open = new Set<string>();
    for (const [sessionId, view] of Object.entries(appSnapshot.sessions)) {
      if (view.synced && view.requestId && syncedRef.current.get(sessionId) !== view.requestId) {
        syncedRef.current.set(sessionId, view.requestId);
        approvals.resynced(sessionId);
      }
      if (!view.generation) continue;
      for (const card of view.cards) {
        if (!card.nativeRequest) continue;
        open.add(card.nativeRequest.request_id);
        approvals.observe(card, sessionId, view.generation);
      }
    }
    for (const requestId of Object.keys(approvalSnapshot.approvals))
      if (!open.has(requestId)) approvals.forget(requestId);
  }, [appSnapshot, approvalSnapshot, approvals]);

  function openSession(id: string, existingOnly = false): void {
    const sessionId = newestOf(id);
    if (archivingNow.current.has(sessionId) || !chatSinkAllowed(sessionId)) return;
    setDrawer(null);
    if (!allowEditor(sessionId)) return;
    if (existingOnly || hasOwnAccount(chatAgentOf(sessionId)))
      viki.actions.openExistingSession(sessionId);
    else viki.actions.openSession(sessionId);
    select(sessionId);
    setForks((current) => forkDrafts.showSource(current, sessionId, hasForkContent));
  }

  /** The run list's Jump: the run's own chat first when it is not the one on screen, then its
   * routing row (Conversation's block-level `jumpTo`). A chat-level approval row passes no
   * block, so its Jump stops at the chat. Returns whether the jump went ahead, so AgentRuns
   * marks a finished row reviewed only when it actually did. */
  function jumpToRun(sessionId: string, blockId: string | null): boolean {
    setDrawer(null);
    const turn =
      blockId === null
        ? undefined
        : chatViews[newestOf(sessionId)]?.turns.find((candidate) =>
            candidate.blocks.some((block) => block.kind === "routing" && block.id === blockId),
          );
    if (newestOf(sessionId) !== selectedId) {
      openSession(sessionId);
      // A refused selection (the editor cap) keeps the chat on screen: nothing to jump to there.
      if (selectionRef.current !== newestOf(sessionId)) return false;
    } else if (chatCovered) select(sessionId);
    // Set after openSession: select() clears turnJump on a selection change, and the later
    // update in this same batch is the one that lands.
    if (turn !== undefined && blockId !== null)
      setTurnJump({ turnId: turn.id, blockId, request: Date.now() });
    return true;
  }

  /** Sends one Allow or Deny given away from the request's own card: in Approvals or a run's
   * Peek. It settles once that choice is the recorded one and throws otherwise, with the
   * card's own words (Cards.tsx) as `ownerText`, so the places never drift apart. The connection
   * is checked first, because a dropped one unsyncs every view. */
  async function answerPermission(
    card: Extract<Card, { kind: "permission" }>,
    view: SessionView,
    allow: boolean,
  ): Promise<void> {
    const failed = (ownerText: string) =>
      Object.assign(new Error("answer_not_recorded"), { ownerText });
    if (viki.store.getSnapshot().status !== "open")
      throw failed("The app is not connected, so nothing was sent. Try again once it reconnects.");
    if (!view.synced)
      throw failed(
        "This conversation is not up to date yet, so nothing was sent. Try again in a moment.",
      );
    const sid = view.sessionId;
    const outcome = await approvals.decide(card, sid, view.generation ?? "", {
      kind: "permission",
      allow,
    });
    // The store keeps what became of the request under the id its card is bound to.
    const entry = approvals.getSnapshot().approvals[card.nativeRequest?.request_id ?? ""];
    if (outcome === "applied") {
      const recorded = entry?.choice;
      if (recorded?.kind === "permission" && recorded.allow !== allow)
        throw failed(`This request was already ${recorded.allow ? "allowed" : "denied"}.`);
      return;
    }
    const agent = sessionAgent(sid, view, restSnapshot.sessions);
    const refused = {
      over: REQUEST_OVER,
      save: approvalSaveFailed(agent),
      capacity: CAPACITY_FAILED,
      too_large: answerTooLong(agent),
    };
    throw failed(
      outcome === "unknown"
        ? UNCERTAIN_RESULT
        : entry?.refusal
          ? refused[entry.refusal]
          : "Nothing was recorded. Try again.",
    );
  }

  /** Peek's Allow once and Deny, for a request named by its id. It reads `viki.store`
   * afresh: a frame may already have passed this render's snapshot. */
  async function decideRequest(
    sessionId: string,
    toolUseId: string,
    allow: boolean,
  ): Promise<void> {
    const view = viki.store.getSnapshot().sessions[sessionId];
    const card = view?.cards.find(
      (candidate) => candidate.kind === "permission" && candidate.data.tool_use_id === toolUseId,
    );
    if (
      !view ||
      card?.kind !== "permission" ||
      !canAnswerFromSummary(card.data) ||
      !card.nativeRequest
    )
      throw new Error("not_ready");
    await answerPermission(card, view, allow);
  }

  function handleNewSession(modalOrigin?: HTMLElement): void {
    // The table refuses `session.new`: the button keeps its place and its focus, the click does
    // nothing, and the reason is the readiness banner the button already points at. No error
    // card — nothing failed, the app simply knows better than to try.
    if (newChatBlocked) return;
    // New session always opens Chat: a non-chat view has nowhere to show the new editor, or the
    // toast and banner below. A cancelled unsaved-work prompt leaves the user's view unchanged,
    // exactly as `navigate` already does for every other entry into Chat.
    if (view !== "chat" && !navigate({ view: "chat" }, undefined, modalOrigin)) return;
    setDrawer(null);
    if (liveIds.size >= maxLiveSessions) {
      setToastOpen(true);
      return;
    }
    // Whatever refused earlier no longer holds — a stale toast has nothing left to say.
    setToastOpen(false);
    if (choosesAgent || hasOwnAccount(defaultAgent)) {
      // New session starts an independent task. The session menu can still reuse a checkout.
      const source = view === "chat" && railChatId && rootsApi?.startTask ? chatRoot : null;
      const project =
        source && !source.additional_workspace_ids?.length
          ? codeFolders.find(
              (folder) =>
                folder.workspace_id === source.workspace_id &&
                shareable(folder) &&
                folder.root_physical_id,
            )
          : undefined;
      restoreText("", [], defaultAgent, project);
      return;
    }
    const id = crypto.randomUUID();
    if (!allowEditor(id)) return;
    // Minted here for a plain chat, so no profile can be bound to it.
    handleUnboundSession(id);
    viki.actions.newSession(id);
    startedHereRef.current.add(id);
    select(id);
  }

  /** The Projects view's starts: the same checks, then `record` the root of a fresh session id,
   * then the chat opens in Chat. Answers null once the session has started, else the refusal. A
   * cancelled unsaved-work prompt answers null too, with the recorded root left unused. With
   * `onlyIfStill` (the chat New worktree opens) the chat opens only if the user is still where the
   * start began and has not opened New worktree again; when none opens, Projects keeps the `draft`
   * (`keepFirstMessage`). A `draft` (an issue's text, or New worktree's first message) goes in the
   * new chat's message box, unsent, as `restoreText` puts its text in a new editor. */
  async function startRecordedSession(
    record: (id: string) => Promise<void>,
    onlyIfStill: boolean,
    draft?: string,
  ): Promise<RootsApiError | null> {
    if (!rootsApi || sessionStart.current.pending || !sessionStart.current.mounted)
      return new RootsApiError("unavailable");
    // Single-project starts, Also in and its Retry all reach this same choice.
    const chooseAgent = choosesAgent || hasOwnAccount(defaultAgent);
    if (sessionsBlocked && !chooseAgent) return new RootsApiError("unavailable");
    // The chat column's toast is not on screen in the Projects view, so the limit is answered in
    // words by the page that asked rather than by opening it.
    if (liveIds.size >= maxLiveSessions) return new RootsApiError("too_many_sessions");
    const id = crypto.randomUUID();
    // `allowEditor` would set a refusal note in the chat column, where the user cannot see it.
    if (!editors.capacityAvailable(id)) return new RootsApiError("unavailable");
    const origin = currentNavigation.current;
    const selection = selectionGeneration.current;
    sessionStart.current.pending = true;
    try {
      try {
        await record(id);
      } catch (error) {
        return error instanceof RootsApiError ? error : new RootsApiError("unavailable");
      }
      if (!sessionStart.current.mounted) return null;
      const moved =
        onlyIfStill &&
        (newWorktreeOpen.current ||
          currentNavigation.current !== origin ||
          (chooseAgent && selectionGeneration.current !== selection));
      if (moved || !navigate({ view: "chat" })) {
        if (onlyIfStill && draft) keepFirstMessage(draft);
        return null;
      }
      setToastOpen(false);
      if (chooseAgent) {
        showAgentDraft(id, draft ?? "", [], defaultAgent);
        return null;
      }
      handleUnboundSession(id);
      viki.actions.newSession(id);
      startedHereRef.current.add(id);
      select(id);
      if (draft) editors.edit(id, draft);
      return null;
    } finally {
      sessionStart.current.pending = false;
    }
  }

  function keepFirstMessage(message: string): void {
    setKeptMessage((kept) => (kept ? `${kept}\n\n${message}` : message));
  }

  startRecordedRef.current = startRecordedSession;

  /** A chat started from Projects in a project's main checkout or one of its worktrees: Start chat,
   * New chat, an issue's start (with its `draft`) and the chat New worktree opens. */
  startSessionInRef.current = async (root, draft, onlyIfStill = false) => {
    const refusal = await startRecordedSession(
      async (id) => {
        if (!rootsApi) throw new RootsApiError("unavailable");
        noteRoot(
          await rootsApi.record({
            session_id: id,
            workspace_id: root.workspace_id,
            worktree_id: root.worktree_id,
          }),
        );
      },
      onlyIfStill,
      draft,
    );
    return refusal?.code ?? null;
  };

  /** Review's Send to chat: the chats whose root is the worktree, listed first in the listing's
   * order, then any the window holds that the listing does not yet have; archived and Bot chats
   * are left out. Each carries the title the window shows for it. */
  chatsInWorktreeRef.current = (worktreeId) => {
    const listed = restSnapshot.sessions.map((row) => row.session_id);
    const listedIds = new Set(listed);
    const held = Object.keys(appSnapshot.sessions).filter((id) => !listedIds.has(id));
    return [...listed, ...held]
      .filter(
        (id) =>
          workTreeOf(
            id,
            roots,
            Boolean(rootsApi),
            shellSnapshot.workspaces?.workspaces ?? [],
            activeWorkspaceId,
          )?.worktreeId === worktreeId &&
          !archivedIds.has(id) &&
          !botChatIds.has(id),
      )
      .map((id) => ({
        session_id: id,
        title: sessionLabel(id, restSnapshot.sessions, metadata.sessions),
      }));
  };

  const currentArchivedIds = useRef(archivedIds);
  currentArchivedIds.current = archivedIds;

  /** Review's Send to chat: `text` goes into the chosen chat's unsent draft after what is already
   * there, or into a new chat rooted in the worktree (the Issues tab's start). An existing chat's
   * draft is checked as a Bot's request is before it joins it: loaded, saved, no send pending,
   * and still within the draft cap together; a refusal changes nothing. Nothing is sent. */
  sendPullToChatRef.current = async (target, text) => {
    if (!("session_id" in target)) {
      if (!draftFits(text)) return "too_long";
      return startSessionInRef.current(target, text);
    }
    const sessionId = target.session_id;
    // An archive can start and finish while the draft loads.
    const unavailable = () =>
      !sessionStart.current.mounted ||
      currentNavigation.current.view !== "projects" ||
      archivingNow.current.has(sessionId) ||
      currentArchivedIds.current.has(sessionId);
    if (unavailable() || !editors.capacityAvailable(sessionId)) return "unavailable";
    try {
      await editors.ensure(sessionId);
    } catch {
      return "unavailable";
    }
    if (unavailable()) return "unavailable";
    const draft = editors.getSnapshot().editors[sessionId];
    if (draft?.status !== "saved" || draft.pendingCommand) return "draft_busy";
    const joined = `${draft.text}${draft.text ? "\n\n" : ""}${text}`;
    if (!draftFits(joined)) return "too_long";
    if (!navigate({ view: "chat" })) return "unavailable";
    openSession(sessionId, true);
    // The text joins the chat's own draft, so an unfinished fork's box must not cover it.
    setForks(forkDrafts.disarm);
    editors.edit(sessionId, joined);
    return null;
  };

  // The keydown effect above reads this rather than closing over `handleNewSession` directly, so
  // Alt+N and Ctrl+Shift+O always see the current `liveIds` (the session-limit check) even though
  // the listener itself is installed once.
  newSessionRef.current = () => {
    // Not from behind the palette. It covers the screen, so the new session would arrive unseen,
    // and the Esc that dismissed the palette would land them in a conversation they never asked
    // for. The check lives here rather than in the keydown handler because that listener is
    // installed once and would close over the palette state as it was at mount; this assignment
    // runs every render. The New session BUTTON needs no such guard - the palette covers it.
    if (paletteOpen) return;
    handleNewSession();
  };

  // Recovery is derived, never stored: whatever the remembered navigation says, a window whose
  // capabilities report `app.mode: recovery` has exactly one view.
  const recovery = shellSnapshot.recovery;
  const view: View = recovery ? "recovery" : nav.view;
  const selecting = selectMode || selectedTurns.size > 0;
  // The bar acts on the replies it ticks. A code preview over the chat, or a file, terminal or
  // thread tab in front of it, hides them: the bar goes, the selection stays.
  const codePreviewShown = Boolean(codeApi && codeRequest);
  const messagesGroup = !drawnPanes
    ? undefined
    : visibleMultiPanes
      ? paneGroups(panes.layout).find(
          (group) => group.id === (panes.layout.focusedChat ?? panes.layout.focused),
        )
      : focusedGroup(panes.layout);
  const front = messagesGroup?.active ?? null;
  const sideTabInFront =
    front !== null &&
    !panes.layout.drafts?.[front] &&
    (Boolean(fileOf(panes.layout.files, front)) || isTerminalTab(front) || isThreadTab(front));
  const selectionShown =
    selecting &&
    !codePreviewShown &&
    !sideTabInFront &&
    Boolean(archives && assets && selectedView) &&
    view === "chat" &&
    !recovery &&
    !archiveOpen &&
    !staleWindow;
  const selectionArchive =
    selectedView && selectedTurns.size
      ? selectedArchive(selectedView, selectedTurns, headerTitle)
      : undefined;
  /** The replies that have a box. An earlier part's have none, also where the same session is the
   * newest part again. */
  function selectAllTurns(): void {
    const turns = selectedId ? (chatViews[selectedId]?.turns ?? []) : [];
    const own = turns.filter((turn) => !turn.part && turn.status !== "running");
    setSelectedTurns(new Set(own.map((turn) => turn.id)));
  }
  function exitSelection(): void {
    clearSelection();
    setFocusWanted("composer");
  }
  useEffect(() => {
    if (view !== "bots") setSeatRequest(null);
    if (view !== "agents") setProfileFocus(null);
    if (view !== "projects") {
      setProjectsNote(null);
      // A desktop notice can leave Projects while one of its dialogs is open.
      setCleanUp(null);
      setRemoving(null);
      setAddingProject(false);
    }
  }, [view]);
  // The font size of the terminals and the code preview: the setting when it is a whole number
  // from 11 to 20, else 13.
  const codeFontPx =
    typeof codeFontSize === "number" &&
    Number.isInteger(codeFontSize) &&
    codeFontSize >= 11 &&
    codeFontSize <= 20
      ? codeFontSize
      : 13;
  // The one TerminalScreens per App (never disposed with the view), made once the first
  // `terminal.list` reply is in: that reply is also where `windowsBuild` comes from.
  const terminalScreensRef = useRef<TerminalScreens | null>(null);
  if (!terminalScreensRef.current && terminals && terminalStreams && terminalsSnapshot.ready) {
    terminalScreensRef.current = new TerminalScreens(terminalStreams, {
      fontSize: codeFontPx,
      ...(terminalsSnapshot.windowsBuild !== null
        ? { windowsBuild: terminalsSnapshot.windowsBuild }
        : {}),
      openUrl: viki.actions.openUrl,
    });
  }
  useEffect(() => {
    terminalScreensRef.current?.setFontSize(codeFontPx);
  }, [codeFontPx]);
  // A row leaves the server's list only once that terminal is closed, here or in another window:
  // dispose its screen, whose detach (`terminal.detach`) lets the server release it. A disconnect
  // keeps the last list, and the screens exist only once the first list is in.
  useEffect(() => {
    terminalScreensRef.current?.retain(terminalsSnapshot.rows.map((row) => row.terminal_id));
  }, [terminalsSnapshot.rows]);
  // Every list prunes the terminal tabs `staleTerminalTabs` names: on the first, each terminal it
  // does not list; later, only one it listed before, so a tab whose start reply beat the list
  // stays. Each goes the way its tab's × closes it, so the selected chat stays.
  const terminalsSeen = useRef<ReadonlySet<string>>(new Set());
  const terminalsFirstList = useRef(true);
  useEffect(() => {
    if (!terminalsSnapshot.ready) return;
    const listed = new Set(terminalsSnapshot.rows.map((row) => row.terminal_id));
    const { drop, seen } = staleTerminalTabs(
      newestPanes.current.terminals,
      listed,
      terminalsSeen.current,
      terminalsFirstList.current,
    );
    terminalsSeen.current = seen;
    terminalsFirstList.current = false;
    for (const tab of drop) currentCloseChatTab.current(tab);
    setTerminalsListed(true);
  }, [terminalsSnapshot.ready, terminalsSnapshot.rows]);
  // Only the current launch's vault can host a terminal. A pending selection needs a restart.
  const terminalVaultId =
    activeVault?.kind === "vault" &&
    activeVault.workspace_id === activeWorkspaceId &&
    !shellSnapshot.workspaces?.chat_only
      ? activeWorkspaceId
      : null;
  const terminalFolders = (shellSnapshot.workspaces?.workspaces ?? []).filter((folder) =>
    terminalFolder(folder, terminalVaultId),
  );
  /** A notice's `{where}` placeholder: the caption the terminal's own tab shows. */
  function terminalWhere(row: TerminalRow): string {
    return folderCaption(row, terminalFolders, roots.worktrees);
  }
  /** Terminal tab `tab`'s list row; undefined while the list does not name its terminal. */
  function terminalRowOf(tab: string): TerminalRow | undefined {
    const id = terminalOf(panes.layout, tab);
    return id === undefined
      ? undefined
      : terminalsSnapshot.rows.find((row) => row.terminal_id === id);
  }
  // A window without a terminals client never gets a list to prune the restored terminal tabs
  // by, so they go at mount, the way the first list drops each terminal it does not name.
  useEffect(() => {
    if (terminals) return;
    for (const tab of Object.keys(newestPanes.current.terminals)) currentCloseChatTab.current(tab);
  }, [terminals]);
  /** The terminals whose tabs are active in a pane on screen in the chat: every pane while they
   * sit side by side, else the one pane shown. None before the first list (`terminalsListed`). */
  function terminalsOnScreen(l: PaneLayout): string[] {
    if (view !== "chat" || !organization || staleWindow || archiveOpen || !terminalsListed)
      return [];
    return (visibleMultiPanes ? paneGroups(l) : [focusedGroup(l)]).flatMap((group) => {
      const id = group.active === null ? undefined : terminalOf(l, group.active);
      return id === undefined ? [] : [id];
    });
  }
  const terminalNotices = useTerminalNotices({
    snapshot: terminalsSnapshot,
    enabled: routineControls.notificationsEnabled,
    quietStart: routineControls.quietStart,
    quietEnd: routineControls.quietEnd,
    notifier,
    onScreen: (id) =>
      terminalsOnScreen(newestPanes.current).includes(id) &&
      document.visibilityState === "visible" &&
      document.hasFocus(),
    where: terminalWhere,
    // The chat shows the terminal's tab; a window without tabs, or with no room for one more,
    // still lands on the chat and shows nothing more.
    onOpen: (id) => {
      if (!navigate({ view: "chat" })) return;
      if (organization) openTerminalTab(id);
    },
  });
  // Whatever terminal this window is now showing is read, however its tab got there (a tab
  // click or a notice's onOpen above).
  const shownTerminals = terminalsOnScreen(panes.layout).join(" ");
  useEffect(() => {
    for (const id of shownTerminals.split(" ").filter(Boolean)) terminalNotices.seen(id);
  }, [shownTerminals, terminalNotices.seen]);
  // A mark a terminal earned while the window was in the background clears when the window comes
  // back, though the shown set did not change.
  useEffect(() => {
    const markShown = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      for (const id of shownTerminals.split(" ").filter(Boolean)) terminalNotices.seen(id);
    };
    window.addEventListener("focus", markShown);
    document.addEventListener("visibilitychange", markShown);
    return () => {
      window.removeEventListener("focus", markShown);
      document.removeEventListener("visibilitychange", markShown);
    };
  }, [shownTerminals, terminalNotices.seen]);
  // The ways into a terminal tab (the New menu, Ctrl+K's terminals, Live now's terminal rows,
  // Open in terminal) need the terminals client present, ready and supported, and the window's
  // tabs, since each opens a tab.
  const terminalEntries =
    Boolean(
      terminals && terminalStreams && terminalsSnapshot.ready && terminalsSnapshot.supported,
    ) &&
    Boolean(organization) &&
    !recovery &&
    !staleWindow;
  // The tab establishes focus even before terminal.list arrives. Until then, don't show
  // another chat's checkout in a starting or restored terminal.
  const focusedTab = chatViewShown && drawnPanes ? focusedGroup(panes.layout).active : null;
  const shownTerminal = focusedTab === null ? undefined : terminalOf(panes.layout, focusedTab);
  const terminalFocused = shownTerminal !== undefined;
  const focusedTerminal = terminalFocused
    ? terminalsSnapshot.rows.find((row) => row.terminal_id === shownTerminal)
    : undefined;
  const terminalRows = terminalEntries
    ? terminalLiveRows(terminalsSnapshot.rows, terminalFolders, roots.worktrees).map(
        (row): LiveNowRow => ({
          key: row.key,
          kind: "terminal",
          state: row.state,
          title: row.title,
          caption: row.caption,
          line: row.line,
          who: { kind: "agent", agent: row.agent, label: row.label },
          color: null,
          selected: row.terminalId === shownTerminal,
          onOpen: () => openTerminalInChat(row.terminalId),
          onClose: () => void endTerminal(row.terminalId),
        }),
      )
    : [];
  // The labels the New menu's last agent list gave, so the starting line names the program.
  const agentLabels = useRef(new Map<string, string>());
  const menuTerminals = useMemo(
    () =>
      terminals
        ? {
            agents: async () => {
              const rows = await terminals.agents();
              for (const row of rows ?? []) agentLabels.current.set(row.id, row.label);
              return rows;
            },
          }
        : null,
    [terminals],
  );
  useEffect(() => {
    if (!terminalEntries) setNewMenuOpen(false);
  }, [terminalEntries]);
  newTerminalRef.current = () => {
    if (!terminalEntries) return false;
    // A narrow window's rail is a drawer: it opens first, and the menu opens inside it.
    if (!layout.leftDocked) setDrawer("left");
    setNewMenuOpen(true);
    return true;
  };
  /** Terminal `terminalId`'s tab shown in the chat from whatever page is on screen: Ctrl+K, a
   * Live now row and a started terminal come here. Nothing happens when leaving the page is
   * refused. From another page, or from the open `palette` (which holds the keyboard until it
   * closes), the screen takes the keyboard in the commit that draws it. `askedFrom` is the page a
   * start was asked for on: when the user has moved to another page since, the tab joins the layout
   * alone, with no navigation, no question about unsaved work and no keyboard. */
  function openTerminalInChat(
    terminalId: string,
    palette?: HTMLElement,
    askedFrom: View = view,
  ): void {
    if (askedFrom !== view) {
      updatePanes((l) => openTerminal(l, terminalId) ?? l);
      return;
    }
    const away = view !== "chat";
    if (away && !navigate({ view: "chat" }, undefined, palette ?? sidebarModalOrigin())) return;
    const tab = openTerminalTab(terminalId);
    if (tab !== null && (away || palette)) freshTerminalTab.current = tab;
  }
  // A start's reply arrives some renders later, so it opens the tab through the newest render's.
  const openTerminalInChatRef = useRef(openTerminalInChat);
  openTerminalInChatRef.current = openTerminalInChat;
  const startSerial = useRef(0);
  /** Starts `agent` ("shell" or an agent's id) in `place`; the New menu, its shortcut and Open in
   * terminal all start here. A status line names it while it starts. On success the place and
   * program are remembered and its tab opens in the chat; a refusal's words show in a banner above
   * the page, and nothing else changes. */
  async function startTerminal(agent: string, place: RunInPlace): Promise<void> {
    if (!terminals) return;
    const askedFrom = view;
    const serial = ++startSerial.current;
    const program =
      agent === "shell" ? t("terminals.shell") : (agentLabels.current.get(agent) ?? agent);
    const where = folderCaption(
      { workspace_id: place.workspaceId, worktree_id: place.worktreeId },
      terminalFolders,
      roots.worktrees,
    );
    setTerminalRefused(null);
    setTerminalStarting(tf("terminals.starting_in", { program, place: where }));
    // A starting size only; the screen fits itself once it mounts.
    const result = await terminals.start({
      workspaceId: place.workspaceId,
      worktreeId: place.worktreeId,
      agent,
      cols: 120,
      rows: 30,
    });
    if (startSerial.current === serial) setTerminalStarting(null);
    if (!("terminalId" in result)) {
      setTerminalRefused(refusalWords(result.code));
      return;
    }
    rememberLast({ ...place, program: agent });
    openTerminalInChatRef.current(result.terminalId, undefined, askedFrom);
  }
  const lastTerminal = readLast();
  const launchPlace = focusedTerminal && {
    workspaceId: focusedTerminal.workspace_id,
    worktreeId: focusedTerminal.worktree_id,
  };
  const newMenu =
    terminalEntries && menuTerminals ? (
      <NewTerminalMenu
        terminals={menuTerminals}
        folders={terminalFolders}
        vaultId={terminalVaultId}
        worktrees={roots.worktreesStale ? [] : roots.worktrees}
        initial={{
          place: terminalFocused
            ? launchPlace
            : (terminalRoot(selectedId ?? newEditorId) ??
              runInDefault(null, lastTerminal, terminalFolders, roots.worktrees, terminalVaultId)),
          program: lastTerminal?.program ?? null,
        }}
        open={newMenuOpen}
        onOpenChange={setNewMenuOpen}
        onStart={(agent, place) => void startTerminal(agent, place)}
        onOpenUrl={viki.actions.openUrl}
        onOpenSettings={() => openProjectsPage(null, sidebarModalOrigin())}
      />
    ) : null;
  // The selected chat's own code folder (codeFolderOf), the one folder its git chip reports on and
  // its file rows open in; null without a code client or outside the chat view's selected chat.
  const railChatId =
    view === "chat"
      ? (selectedId ??
        (selectedIdState === null && mintedRef.current.has(newEditorId) ? newEditorId : null))
      : null;
  const chatCodeFolder =
    codeApi && !recovery && view === "chat" && railChatId
      ? codeFolderOf(
          railChatId,
          roots,
          Boolean(rootsApi),
          shellSnapshot.workspaces?.workspaces ?? [],
          activeWorkspaceId,
        )
      : null;
  // The folder the right sidebar's Files tab shows: the chat's own code folder, or for a chat in a
  // worktree its project's folder (the git chip and the chat's file rows still wait for the
  // worktree's own folder). A chat in a worktree is one in its root's, or one a vault chat made.
  const chatRoot = view === "chat" && railChatId ? roots.roots.get(railChatId) : undefined;
  // The worktree the selected chat works in (`workTreeOf`): its root's, or for a vault chat the
  // newest live one it made itself.
  const workAncestors = railChatId && railChatId === chatOnScreen ? inheritedWork : undefined;
  const chatTree =
    view === "chat" && railChatId
      ? workTreeOf(
          railChatId,
          roots,
          Boolean(rootsApi),
          shellSnapshot.workspaces?.workspaces ?? [],
          activeWorkspaceId,
          workAncestors,
        )
      : null;
  const chatFilesFolder =
    chatCodeFolder ??
    (codeApi && !recovery && chatTree
      ? (codeFolders.find(
          (folder) => folder.workspace_id === chatTree.workspaceId && folder.root_available,
        ) ?? null)
      : null);
  /** Opens a path of the selected chat in `folder` (`openFile`), once `folder`'s registration
   * admits it, as `openCodeFile` does; kept unless `intent` asks for a preview. */
  function openFolderCode(
    folder: WorkspaceJson | null,
    path: string,
    withDiff: boolean,
    intent: OpenIntent = "keep",
  ): void {
    if (!codeApi || !folder) return;
    const request = {
      api: codeApi,
      folder: { ...folder },
      folderKey: codeFolderKey(folder),
      path,
      withDiff,
    };
    if (admittedCodeRequest(request))
      openFile({ workspaceId: folder.workspace_id, ref: path }, intent, { withDiff });
  }
  /** Opens a path of the selected chat, in the chat's code folder: a "Files in this chat" row's
   * click asks for a preview, its double click for a kept tab. */
  function openChatCode(path: string, withDiff: boolean, intent: OpenIntent = "keep"): void {
    openFolderCode(chatCodeFolder, path, withDiff, intent);
  }
  // Asked, not re-derived: the button, both chords (through `handleNewSession`) and the
  // composer's new-session branch are three entry points for one rule, and the rule is the
  // table's (commands.ts). A later gate added there reaches all three by itself.
  const sessionsBlocked = !commandFor("session.new", shellSnapshot, view).enabled;
  const newChatBlocked = sessionsBlocked && !choosesAgent;

  function vaultSnapshot(): VaultNavigationSnapshot | null {
    const active = shellStore.getSnapshot().workspaces;
    if (currentNavigation.current.view !== "vault" || !active || active.chat_only) return null;
    const snapshot = vaultNavigation.current?.snapshot();
    return snapshot?.workspaceId === active.active_id ? snapshot : null;
  }
  function rememberVault(
    history: NavigationHistory,
    snapshot: VaultNavigationSnapshot | null,
  ): void {
    const context = history.at(-1);
    if (snapshot && context?.navigation.view === "vault")
      vaultSnapshots.current.set(context, snapshot);
  }

  /** Called only after the mounted leaf's own note admission; no second global dirty prompt. */
  function recordVaultNavigation(
    previous: VaultNavigationSnapshot,
    next: VaultNavigationSnapshot,
    owner: VaultNavigationHandle,
  ): boolean {
    const current = vaultSnapshot();
    if (
      owner !== vaultNavigation.current ||
      !current ||
      current.workspaceId !== previous.workspaceId ||
      current.ref !== previous.ref ||
      next.workspaceId !== previous.workspaceId
    )
      return false;
    const context = navigationContext();
    const history = recordTransition(
      navigationHistory.current,
      context,
      {
        ...context,
        note: next.ref === null ? null : { workspace_id: next.workspaceId, ref: next.ref },
      },
      true,
    );
    if (history !== navigationHistory.current) rememberVault(history, previous);
    navigationHistory.current = history;
    pendingBack.current = null;
    applyNavigation({ ...currentNavigation.current });
    return true;
  }

  function navigationContext(): NavigationContext {
    const recoveryNow = shellStore.getSnapshot().recovery;
    if (historyRecovery.current !== recoveryNow) {
      navigationHistory.current = [];
      historyRecovery.current = recoveryNow;
    }
    const region = document.querySelector<HTMLElement>('[data-region="view"]');
    const leaf = vaultSnapshot();
    return {
      navigation: {
        ...currentNavigation.current,
        view: recoveryNow ? "recovery" : currentNavigation.current.view,
      },
      routineId: selectedRoutineRef.current,
      botId: selectedBotRef.current,
      note: leaf?.ref ? { workspace_id: leaf.workspaceId, ref: leaf.ref } : null,
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      scroll: { top: region?.scrollTop ?? 0, left: region?.scrollLeft ?? 0 },
    };
  }

  /** Compare visible destinations before admission; inactive remembered fields are not steps. */
  function navigate(
    patch: Partial<Navigation>,
    routineId = selectedRoutineRef.current,
    modalOrigin?: HTMLElement,
    botId = selectedBotRef.current,
  ): boolean {
    if ((patch.view === "bots" || patch.view === "kanban") && !botsAvailable) return false;
    const origin = currentNavigation.current;
    const previous = navigationContext();
    const leaf = vaultSnapshot();
    const next = { ...currentNavigation.current, ...patch };
    const history = recordTransition(
      navigationHistory.current,
      previous,
      {
        ...previous,
        routineId,
        botId,
        navigation: { ...next, view: historyRecovery.current ? "recovery" : next.view },
      },
      true,
    );
    if (
      history !== navigationHistory.current &&
      ((leaf && !vaultNavigation.current?.canLeave(modalOrigin)) || !confirmLeaveUnsaved())
    )
      return false;
    if (
      currentNavigation.current !== origin ||
      selectedRoutineRef.current !== previous.routineId ||
      selectedBotRef.current !== (previous.botId ?? null) ||
      vaultSnapshot()?.ref !== leaf?.ref ||
      vaultSnapshot()?.workspaceId !== leaf?.workspaceId ||
      navigationContext().navigation.view !== previous.navigation.view
    )
      return false;
    if (history !== navigationHistory.current && previous.opener) {
      const identity = navigationOpenerIdentity(previous.opener);
      if (identity) openerIdentities.current.set(previous.opener, identity);
    }
    pendingBack.current = null;
    if (history !== navigationHistory.current) rememberVault(history, leaf);
    setVaultRestore(null);
    navigationHistory.current = history;
    selectedRoutineRef.current = routineId;
    setSelectedRoutine(routineId);
    selectedBotRef.current = botId;
    setSelectedBot(botId);
    setDrawer(null);
    if (next.view !== "chat") setHandoffActive(false);
    selectCodeRequest(null);
    applyNavigation(next);
    return true;
  }

  /** The toast's, the error card's and a project page's "Change limit": Settings › Chat with
   * the live-session field focused. A cancelled unsaved-work prompt leaves the toast and the
   * focus key alone, exactly as `navigate` already does for every other caller. */
  function openLimitSetting(): void {
    if (!navigate({ view: "settings", page: "chat" })) return;
    setToastOpen(false);
    limitFocusNav.current = currentNavigation.current;
    setLimitFocusKey("chat.max_live_sessions");
  }
  openLimitSettingRef.current = openLimitSetting;

  /** `modalOrigin`: the modal the request came from (the rail as a drawer), which `navigate`
   * hands to a view that refuses to be left under an open modal. */
  function showBot(botId: string | null, modalOrigin?: HTMLElement): boolean {
    // A profile editor can be replaced without changing the view or selected Bot.
    if (
      currentNavigation.current.view === "bots" &&
      botsSection === "profiles" &&
      selectedBotRef.current === botId &&
      !confirmLeaveUnsaved()
    )
      return false;
    if (!navigate({ view: "bots" }, undefined, modalOrigin, botId)) return false;
    setBotsSection("team");
    return true;
  }

  /** Bot settings' "Open chat" (the MCP servers section): that Bot's own chat, opened as its desk
   * opens it, with no turn started. The Bot is read again first: the section's row may be older
   * than a change made on the same page (its code folder), and the server refuses a stale
   * revision. A chat that cannot start, and any failed read, goes to the Bot's desk instead,
   * which says what blocks it. Leaving asks about unsaved profile edits, as `navigate` does. */
  async function openBotChatFromSettings(botId: string): Promise<void> {
    if (!botsApi) return;
    const origin = currentNavigation.current;
    const workspaceGeneration = activeWorkspaceGeneration.current;
    const here = () =>
      currentNavigation.current === origin &&
      origin.view === "bots" &&
      activeWorkspaceGeneration.current === workspaceGeneration;
    let bot: BotRow | null = null;
    let preview: Awaited<ReturnType<BotsApi["chat"]>>["preview"] | null = null;
    try {
      bot = (await botsApi.get(botId)).bot;
      if (!here()) return;
      const answer = await botsApi.chat(bot);
      if (answer.bot_id === bot.bot_id && answer.state_revision === bot.state_revision)
        preview = answer.preview;
    } catch {
      // The desk reads the Bot again and names the failure.
    }
    if (!here()) return;
    if (
      !bot ||
      !preview ||
      !("session_id" in preview) ||
      preview.session_id !== bot.chat_session_id ||
      preview.profile_id !== bot.profile_id ||
      preview.workspace_id !== bot.workspace_id ||
      preview.workspace_id !== shellStore.getSnapshot().workspaces?.active_id
    ) {
      showBot(botId);
      return;
    }
    if (!navigate({ view: "chat" }, undefined, undefined, botId)) return;
    handleProfileSession(preview.session_id, preview.identity ?? null);
    markBotSession(preview.session_id, bot.profile_id);
    openSession(preview.session_id, true);
  }

  function goBack(): boolean {
    const current = navigationContext();
    const { context } = peekBack(navigationHistory.current, current.navigation.view);
    if (
      context === null ||
      (vaultSnapshot() && !vaultNavigation.current?.canLeave()) ||
      !confirmLeaveUnsaved()
    )
      return false;
    return restoreBack(context);
  }

  /** Only RoutinesView calls this, after its actual leave wrapper admits the mounted page. */
  function goBackAfterRoutineLeave(): boolean {
    const current = navigationContext();
    if (current.navigation.view !== "routines") return false;
    const { context } = peekBack(navigationHistory.current, current.navigation.view);
    return context === null ? false : restoreBack(context);
  }

  function restoreBack(context: NavigationContext): boolean {
    const leaf = vaultSnapshots.current.get(context);
    if (context.navigation.view === "vault") {
      const active = shellStore.getSnapshot().workspaces;
      const workspaceId = leaf?.workspaceId ?? context.note?.workspace_id;
      if (workspaceId && (!active || active.chat_only || active.active_id !== workspaceId))
        return false;
    }
    const currentView = navigationContext().navigation.view;
    const previous = navigationHistory.current;
    const next = commitBack(previous, currentView, context, true);
    if (next === previous) return false;
    navigationHistory.current = next;
    selectCodeRequest(null);
    setDrawer(null);
    const navigation = { ...context.navigation };
    pendingBack.current = { navigation, context };
    if (navigation.view === "vault") {
      setVaultRestore(leaf ?? null);
      setNoteRequest((request) => ({
        ref: leaf ? "" : (context.note?.ref ?? ""),
        vault: context.note?.workspace_id ?? null,
        mount: request.mount + 1,
      }));
    }
    selectedRoutineRef.current = context.routineId;
    setSelectedRoutine(context.routineId);
    selectedBotRef.current = context.botId ?? null;
    setSelectedBot(context.botId ?? null);
    applyNavigation(navigation);
    return true;
  }

  const backTarget = peekBack(
    historyRecovery.current === recovery ? navigationHistory.current : [],
    view,
  );
  useEffect(() => {
    const restore = pendingBack.current;
    pendingBack.current = null;
    if (!restore || recovery || nav !== restore.navigation || currentNavigation.current !== nav)
      return;
    if (restore.context.navigation.view === "vault" && vaultSnapshots.current.has(restore.context))
      return;
    const region = document.querySelector<HTMLElement>('[data-region="view"]');
    const scope = region ?? document.querySelector<HTMLElement>('[data-region="conversation"]');
    const opener = restore.context.opener;
    let target = opener && eligibleNavigationOpener(opener) ? opener : null;
    const identity = opener ? openerIdentities.current.get(opener) : undefined;
    const identityScope = opener?.closest('[data-region="left-rail"]')
      ? document.querySelector<HTMLElement>('[data-region="left-rail"]')
      : identity?.scope === "right-rail-panel"
        ? document.querySelector<HTMLElement>(
            `[data-region="right-rail"] [role="tabpanel"][data-tab="${CSS.escape(identity.tab)}"]`,
          )
        : scope;
    if (!target && identity && identityScope) {
      const candidates = Array.from(
        identityScope.querySelectorAll<HTMLElement>(navigationControls),
      ).filter((element) => {
        const matches =
          "attribute" in identity
            ? element.getAttribute(identity.attribute) === identity.value
            : element.tagName === identity.tag &&
              element.getAttribute("role") === identity.role &&
              navigationControlName(element) === identity.name;
        return matches && eligibleNavigationOpener(element);
      });
      if (candidates.length === 1) target = candidates[0] ?? null;
    }
    for (const selector of ["h1[tabindex]", 'textarea[aria-label="Message"]', "button"]) {
      target ??=
        (nav.view === "chat" && selector.startsWith("textarea")
          ? [focusedMessageBox()].filter((element): element is HTMLElement => element !== null)
          : Array.from(scope?.querySelectorAll<HTMLElement>(selector) ?? [])
        ).find(eligibleNavigationOpener) ?? null;
    }
    target?.focus({ preventScroll: true });
    if (region) {
      region.scrollTop = restore.context.scroll.top;
      region.scrollLeft = restore.context.scroll.left;
    }
  }, [nav, recovery]);
  function renderBack(onBack: () => void): ReactNode {
    const unavailable = backTarget.context === null;
    // On a page Back is an arrow beside the title; the chat view's row has room for the word.
    const onPage = view !== "chat";
    const reason =
      backTarget.reason === "recovery_root"
        ? "Back is unavailable in Recovery mode."
        : "No earlier page in this window.";
    return (
      <div key="page-back" className="page-back">
        <button
          type="button"
          className="btn txt sm"
          disabled={unavailable}
          aria-describedby={unavailable ? backReasonId : undefined}
          title={unavailable ? reason : onPage ? "Back" : undefined}
          ref={(element) => {
            pageBack.current = element ? { element, navigation: nav } : null;
          }}
          onClick={onBack}
        >
          <Icon name="back" size={20} />
          <span className={onPage ? "sr-only" : undefined}>Back</span>
        </button>
        {unavailable ? (
          <span id={backReasonId} className="sr-only">
            {reason}
          </span>
        ) : null}
      </div>
    );
  }

  /** The Routine leaf has admitted this selection or completed Save. */
  function selectRoutineAfterLeave(routineId: string): void {
    const previous = navigationContext();
    if (previous.navigation.view !== "routines" || routineId === previous.routineId) return;
    navigationHistory.current = recordTransition(
      navigationHistory.current,
      previous,
      { ...previous, routineId },
      true,
    );
    if (previous.opener) {
      const identity = navigationOpenerIdentity(previous.opener);
      if (identity) openerIdentities.current.set(previous.opener, identity);
    }
    pendingBack.current = null;
    selectedRoutineRef.current = routineId;
    setSelectedRoutine(routineId);
    applyNavigation({ ...currentNavigation.current });
  }

  /** BotsView calls only after its mounted leaf has admitted leaving or completed a mutation. */
  function leaveBotsAfterAdmission(
    nextView: "chat" | "bots",
    botId = selectedBotRef.current,
  ): boolean {
    const previous = navigationContext();
    if (previous.navigation.view !== "bots" || !botsAvailable) return false;
    const next = { ...previous.navigation, view: nextView };
    navigationHistory.current = recordTransition(
      navigationHistory.current,
      previous,
      { ...previous, navigation: next, botId },
      true,
    );
    if (previous.opener) {
      const identity = navigationOpenerIdentity(previous.opener);
      if (identity) openerIdentities.current.set(previous.opener, identity);
    }
    pendingBack.current = null;
    setVaultRestore(null);
    selectedBotRef.current = botId;
    setSelectedBot(botId);
    setDrawer(null);
    if (nextView !== "chat") setHandoffActive(false);
    applyNavigation(next);
    return true;
  }

  function openRoutine(routineId: string, origin?: HTMLElement): void {
    if (navigate({ view: "routines" }, routineId, origin)) setRoutineVisit((value) => value + 1);
  }
  openRoutineRef.current = openRoutine;

  /** A run notice opens the chat, then its routing row, matching
   * AgentRuns' own Jump. */
  function openRun(sessionId: string, blockId: string | null): void {
    if (!navigate({ view: "chat" })) return;
    jumpToRun(sessionId, blockId);
  }
  openRunRef.current = openRun;

  /** A quoted code range goes on the end of the selected draft, on a line of its own. The chat
   * is shown first and the draft written only when the user did not cancel leaving the view. */
  function quoteCode(text: string): boolean {
    if (!navigate({ view: "chat" })) return false;
    const draft = editors.getSnapshot().editors[editorKey]?.text ?? "";
    editors.edit(editorKey, `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${text}\n`);
    return true;
  }

  function selectCodeRequest(request: CodeOpenRequest | null): void {
    currentCodeRequest.current = request;
    setCodeRequest(request);
  }

  /** `request` still reads through its folder's current registration, with `api`: the code
   * client, or a file pane's `fileApi`. */
  function admittedCodeRequest(request: CodeOpenRequest, api = currentCodeApi.current): boolean {
    const folder = shellStore
      .getSnapshot()
      .workspaces?.workspaces.find(
        (row) => row.kind === "code" && row.workspace_id === request.folder.workspace_id,
      );
    return (
      api === request.api &&
      folder?.root_available === true &&
      codeFolderKey(folder) === request.folderKey
    );
  }

  function openCodeRequest(request: CodeOpenRequest): void {
    if (!admittedCodeRequest(request)) return;
    codeOpener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRefusalNote(null);
    if (drawer === "right") setDrawer(null);
    selectCodeRequest(request);
  }

  /** The folder tree's, the project page's and the Git chip's open: a kept file tab
   * (`openFile`) once `request`'s folder registration admits it. */
  function openCodeFile(request: CodeOpenRequest): void {
    if (!admittedCodeRequest(request)) return;
    openFile({ workspaceId: request.folder.workspace_id, ref: request.path }, "keep", {
      withDiff: request.withDiff,
    });
  }

  /** The one opener for a file of this window's code folders. The chat view shows first. With
   * the panes drawn, `target` opens as a tab of the chat's own pane (`openFileTab`): a "preview"
   * tab the next preview replaces, or a kept one, which also takes the keyboard; a file with
   * unsaved changes always opens kept. The middle preview and a right drawer then close. Without
   * panes, when no tab fits, or when only a file pane nobody sees would show it, the file opens in
   * the middle preview. A note of the open vault opens as such a tab too (`VaultNoteTab`), or in
   * the Vault view where no tab fits. Nothing for a file outside a registered folder with its root
   * available. */
  function openFile(
    target: { workspaceId: string; ref: string },
    intent: OpenIntent,
    options: { withDiff?: boolean } = {},
  ): void {
    const found = codeRequestFor(target);
    if (!found && target.workspaceId !== vaultViewId) return;
    if (view !== "chat" && !navigate({ view: "chat" })) return;
    const request = found ? { ...found, withDiff: options.withDiff ?? false } : null;
    const noRoom = () => (request ? openCodeRequest(request) : openVaultNote(target.ref));
    if (!organization || staleWindow || archiveOpen || (request && !fileApi)) {
      noRoom();
      return;
    }
    const kept = getBuffer(target.workspaceId, target.ref) !== undefined ? "keep" : intent;
    const before = newestPanes.current;
    const next = updatePanes((l) => {
      const placed = openFileTab(l, target, kept);
      // One pane shows a chat pane: a file pane it would focus stays out of sight.
      return placed && (visibleMultiPanes || kindOf(focusedGroup(placed)) === "chat") ? placed : l;
    });
    const tab = focusedGroup(next).active;
    const shown = tab === null ? undefined : fileOf(next.files, tab);
    if (tab === null || shown?.workspaceId !== target.workspaceId || shown.ref !== target.ref) {
      noRoom();
      return;
    }
    // The double click that keeps the preview its first click opened reads nothing more.
    const keeping =
      kept === "keep" && before.preview.includes(tab) && focusedGroup(before).active === tab;
    if (target.workspaceId === vaultViewId && !keeping) {
      noteRereads.current.set(tab, (noteRereads.current.get(tab) ?? 0) + 1);
      setRereads((n) => n + 1);
    }
    // A tab already open reads its file again, keeping a diff it had. The one editing it keeps its
    // request: a new one would end the edit.
    const held = fileRequests.current.get(tab);
    const same = held?.folder.workspace_id === target.workspaceId && held.path === target.ref;
    const enough =
      same &&
      (editorOwner(target.workspaceId, target.ref) === tab ||
        (keeping && (held.withDiff || !request?.withDiff)));
    if (request && fileApi && !enough) {
      const withDiff = request.withDiff || (same && held.withDiff);
      fileRequests.current.set(tab, { ...request, api: fileApi, withDiff });
      setRereads((n) => n + 1);
    }
    // The pick of a file whose tab already fronts the pane mounts nothing new, so the focus goes
    // to that tab's button, where Keep open sends it, as the Ctrl+P palette does not restore it.
    if (kept === "keep") {
      if (focusedGroup(before).active === tab) focusFileTabButton(tab);
      else focusOpenedFile(before);
    }
    if (currentCodeRequest.current) selectCodeRequest(null);
    if (drawer === "right") setDrawer(null);
  }

  /** After a change that opened a file tab, active in the focused pane: its preview takes the
   * keyboard focus as it mounts (`freshFileTab`). Nothing when the layout did not change, since
   * no commit would then show the tab. */
  function focusOpenedFile(before: PaneLayout): void {
    const next = newestPanes.current;
    if (next !== before) freshFileTab.current = focusedGroup(next).active;
  }

  function closeCodePreview(): void {
    if (!currentCodeRequest.current) return;
    codeCloseFocus.current = "opener";
    selectCodeRequest(null);
  }

  /** Puts a quoted range of `request`'s file, read with `api`, at the end of the selected draft;
   * refuses, in the refusal note, a folder other than the active one or a draft over 1 MiB. True
   * once the draft holds it. */
  function quoteInDraft(quote: CodeQuote, request: CodeOpenRequest, api?: CodeApi): boolean {
    if (!admittedCodeRequest(request, api)) return false;
    const current = shellStore.getSnapshot();
    const active = current.capabilities?.workspace.active;
    if (
      active?.kind !== "code" ||
      active.id !== quote.workspaceId ||
      quote.workspaceId !== request.folder.workspace_id ||
      !current.workspaces?.workspaces.some(
        (folder) => folder.kind === "code" && folder.workspace_id === quote.workspaceId,
      )
    ) {
      setRefusalNote("Only files in the active project can be quoted");
      return false;
    }
    const draft = editors.getSnapshot().editors[editorKey]?.text ?? "";
    const candidate = `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${quote.text}\n`;
    if (new TextEncoder().encode(candidate).byteLength > 1 << 20) {
      setRefusalNote(TOO_LONG_NOTE);
      return false;
    }
    setRefusalNote(null);
    return quoteCode(quote.text);
  }

  function quoteSidebar(quote: CodeQuote, request: CodeOpenRequest): void {
    if (currentCodeRequest.current === request && quoteInDraft(quote, request))
      codeCloseFocus.current = "composer";
  }

  /** A file tab's quote: only from the request that tab still shows (`fileRequests`); the
   * Message box takes the focus after it. A file tab in a chat pane stands where that pane's chat
   * and Message box go, so the selected chat (or, with none, the empty pane's new chat) shows
   * first and the box takes the focus once it is drawn (`messageBoxWish`). */
  function quotePane(tab: string, quote: CodeQuote, request: CodeOpenRequest): void {
    if (fileRequests.current.get(tab) !== request) return;
    if (!quoteInDraft(quote, request, currentFileApi.current)) return;
    const own = groupOf(newestPanes.current, tab);
    if (!own || kindOf(own) === "file") {
      focusedMessageBox()?.focus();
      return;
    }
    const selected = selectionRef.current;
    const before = newestPanes.current;
    const next = updatePanes((l) =>
      selected !== null ? openChatIn(l, selected) : clearActive(focusGroup(l, own.id)),
    );
    if (next === before) focusedMessageBox()?.focus();
    else messageBoxWish.current = next;
  }

  function selectRightRail(panel: RailTabId): void {
    setRightRailPanel(panel);
    if (panel !== "files") return;
    setCodeRailVisited(true);
    if (!codeApi) return;
    const current = shellStore.getSnapshot();
    if (!current.workspaces && current.workspacesStatus !== "loading")
      void shellStore.refreshWorkspaces();
  }

  /** The header pill's click: the right rail's own Agents list, docked or (below 1280px) in its
   * drawer. */
  function showRuns(): void {
    selectRightRail("home");
    if (layout.rightDocked) {
      setRightRailRequest((n) => n + 1);
      setRunsFocus((n) => n + 1);
    } else setDrawer("right");
  }

  function openVault(folder: string, modalOrigin?: HTMLElement): void {
    const mounted = vaultSnapshot() !== null;
    if (!navigate({ view: "vault" }, undefined, modalOrigin)) return;
    setVaultFolder(folder);
    // A mounted browser read its first folder already.
    if (mounted && folder !== "") vaultNavigation.current?.browse(folder);
    // A folder entry opens the browser, not whichever note a decision named last; the mount
    // counter is left alone, so this never remounts a browser holding an unsaved edit.
    setNoteRequest((request) =>
      request.ref === "" && !request.draft
        ? request
        : { ref: "", vault: null, mount: request.mount },
    );
  }

  /** A mounted Vault admits note changes itself; requests from another view consume initialRef
   * once through a fresh mount. */
  function openVaultNote(ref: string, origin?: HTMLElement): boolean {
    if (vaultSnapshot() && vaultNavigation.current)
      return vaultNavigation.current.open(ref, origin);
    if (view === "vault" && !confirmLeaveUnsaved()) return false;
    if (!navigate({ view: "vault" })) return false;
    const vault = shellStore.getSnapshot().workspaces?.active_id ?? null;
    setNoteRequest((request) => ({ ref, vault, mount: request.mount + 1 }));
    return true;
  }

  /** Open a reply's "Save as note" draft on a fresh mount, since `initialDraft` (like
   * `initialRef`) is consumed once per mount and a draft is not just a ref the already-mounted
   * browser's own `open(ref)` could jump to. */
  function openNoteDraft(draft: NoteDraft): void {
    if (!confirmLeaveUnsaved()) return;
    if (!navigate({ view: "vault" })) return;
    const vault = shellStore.getSnapshot().workspaces?.active_id ?? null;
    setNoteRequest((request) => ({ ref: "", vault, mount: request.mount + 1, draft }));
  }

  // `initialDraft` is consumed once at VaultBrowser's own mount (its seededDraft ref), the same
  // commit where the draft arrives; App's own copy has then done its job, and clearing it
  // keeps a later remount (a workspace switch, Back) from seeding a stale draft again.
  useEffect(() => {
    if (view !== "vault" || !noteRequest.draft) return;
    setNoteRequest(({ draft: _draft, ...request }) => request);
  }, [view, noteRequest.draft]);

  /** The inbox tile's other destination, when VIKI can triage captures: refused in a recovery
   * window, closes the native inbox first so only one modal is ever on screen, then opens the
   * triage dialog. */
  function openTriage(): void {
    if (shellStore.getSnapshot().recovery) return;
    showDecisions(false);
    setTriageOpen(true);
  }

  /** The readiness banner's own sentence, so the composer refuses in the same words the button
   * points at. Read from the banner rather than re-derived: the priority order that picks it
   * lives in ReadinessBanner, and a second copy here would be a second thing to keep true. */
  function readinessSentence(): string {
    const banner = document.getElementById("readiness-reason");
    return banner?.querySelector("span")?.textContent || t("reason.provider_not_ready");
  }

  /** Every dispatched command comes through here, and one the table refuses does nothing at all.
   *
   * Not every `CommandId` has a case: the table describes what the app offers and why a row is
   * off, which is a wider list than what anything dispatches. `session.new` is the sidebar button
   * and Alt+N, both straight into `handleNewSession`, which reads the table's own answer through
   * `sessionsBlocked`; `diagnostics.check` is
   * ProvidersPage calling `store.runCheck` itself; `settings.search` has
   * no key and no row (Ctrl+, dispatches `settings.open`); `workspace.later` is OnboardingView's
   * own PATCH, and one rule wants one implementation. A case here for any of them would be a
   * second copy of something with nothing to call it.
   *
   * No dispatched row carries an argument either: `diagnostics.check` is the only id whose state
   * depends on one, and the Providers page asks `commandFor` for each of its two checks itself. */
  function onCommand(id: CommandId): void {
    if (!commandFor(id, shellSnapshot, view).enabled) return;
    switch (id) {
      case "search.conversations":
        setDrawer(null);
        setPaletteOpen(true);
        return;
      case "workspace.create":
        navigate({ view: "onboarding", onboardingMode: "create" });
        return;
      case "workspace.open":
        navigate({ view: "onboarding", onboardingMode: "open" });
        return;
      case "workspace.select":
        // Settings › Vault (page id `workspaces`) lists vault rows only.
        navigate({ view: "settings", page: "workspaces" });
        return;
      case "bots.open":
        if (botsAvailable) navigate({ view: "bots" });
        return;
      case "settings.open":
        navigate({ view: "settings" });
        return;
      case "diagnostics.open":
        navigate({ view: recovery ? "recovery" : "settings", page: "diagnostics" });
        return;
      case "data.open":
        navigate({ view: "data", panel: "locations" });
        return;
      case "data.export_diagnostics":
        navigate({ view: "data", panel: "export" });
        return;
      case "data.import_settings":
        navigate({ view: "data", panel: "import" });
        return;
      case "data.reset":
        navigate({ view: "data", panel: "reset" });
        return;
      case "provider.setup":
        navigate({ view: "settings", page: "providers" });
        return;
    }
  }
  commandRef.current = onCommand;

  escapeRef.current = () => {
    if (selectionShown) {
      exitSelection();
      return true;
    }
    const active = document.activeElement;
    if (
      isTextEntryTarget(active) ||
      active instanceof HTMLSelectElement ||
      active?.closest(".code-editor")
    )
      return false;
    if (currentCodeRequest.current) {
      closeCodePreview();
      return true;
    }
    const current = navigationContext();
    const control = pageBack.current;
    if (
      !control ||
      control.navigation !== currentNavigation.current ||
      current.navigation.view === "recovery" ||
      (current.navigation.view === "onboarding" &&
        current.navigation.onboardingMode !== "choose") ||
      peekBack(navigationHistory.current, current.navigation.view).context === null ||
      !eligibleNavigationOpener(control.element)
    )
      return false;
    // The mounted page supplies admission, including Routine's leave wrapper.
    control.element.click();
    return true;
  };

  findRef.current = (target) => {
    if (
      view !== "chat" ||
      staleWindow ||
      archiveOpen ||
      codePreviewShown ||
      !archives ||
      !assets ||
      !conversationSearch ||
      !selectedView ||
      (target instanceof HTMLElement && target.closest(".code-preview, .code-editor"))
    )
      return false;
    openTools();
    return true;
  };

  /** Every close door in the app goes through here, and closes at once: the row menu's Close, an
   * open card's, Running work's own Close in the Agents view, and the session-limit toast's.
   * Closing leaves the chat's files on disk and its transcript in the list, so there is nothing
   * to ask (the uncommitted-changes question confused more than it protected). */
  function requestClose(sessionId: string): Promise<void> {
    setDrawer(null);
    setSessionActionNote("");
    return closeChat(sessionId).then((outcome) => {
      if (outcome === "unknown") setSessionActionNote(t("shell.close_unheard"));
      else if (outcome !== "applied") setSessionActionNote(t("shell.close_failed"));
    });
  }

  /** Ends chat `sessionId`. Once the server applies the close, its tab leaves this window's
   * panes as its own × would (`closeChatTab`), so no tab stays behind for a chat that has
   * ended; any other outcome leaves the tab where it is, `unknown` (no answer came) included. */
  async function closeChat(sessionId: string) {
    const outcome = await viki.actions.closeSession(sessionId);
    if (outcome === "applied") currentCloseChatTab.current(sessionId);
    return outcome;
  }

  async function updateSessionMetadata(
    sessionId: string,
    patch: SessionMetadataPatch,
  ): Promise<SessionMetadata | null> {
    if (archivingNow.current.has(sessionId)) return null;
    if (patch.archived !== true) return metadata.update(sessionId, patch);
    if (metadata.pending.has(sessionId)) return null;
    archivingNow.current.add(sessionId);
    setArchivingIds(new Set(archivingNow.current));
    setSessionActionNote("");
    try {
      const outcome = viki.store.getSnapshot().sessions[sessionId]
        ? await closeChat(sessionId)
        : "applied";
      if (outcome !== "applied") {
        const closed = t(outcome === "unknown" ? "shell.close_unheard" : "shell.close_failed");
        setSessionActionNote(`${closed} It has not been archived.`);
        return null;
      }
      const updated = await metadata.update(sessionId, patch);
      if (updated) currentCloseChatTab.current(sessionId);
      return updated;
    } finally {
      archivingNow.current.delete(sessionId);
      setArchivingIds(new Set(archivingNow.current));
    }
  }

  function handleMissingUnpin(sessionId: string): void {
    void metadata.update(sessionId, { pinned: false });
  }

  /** The missing-source rail's Remove: drops the label. metadata.remove never rejects itself; a
   * failed delete keeps the label and reports through metadata.error, shown by App's own reload
   * notice above. */
  async function handleMissingRemove(sessionId: string): Promise<void> {
    const record = missing.find((item) => item.session_id === sessionId);
    if (!record) return;
    setRemovingIds((current) => new Set(current).add(sessionId));
    try {
      if (record.revision !== null) await metadata.remove(sessionId);
    } finally {
      setRemovingIds((current) => {
        const next = new Set(current);
        next.delete(sessionId);
        return next;
      });
    }
  }

  /** Nothing starts from a chat that was asked for a check: it only reads. */
  function canFork(id: string): boolean {
    return CHAT_CAPABILITIES[chatAgentOf(id)].fork && !handovers?.reads(id);
  }

  /** The row menu's Fork and BlockedCard's onFork both land here: select the source (so the
   * user types the fork's opening message into a conversation they can see) and arm the send. */
  function armFork(sourceId: string): void {
    if (!canFork(sourceId)) return;
    setDrawer(null);
    const existing = forks.editors.get(sourceId);
    const kept = forkDrafts.prune(forks, (id) => id === existing || hasForkContent(id));
    const fork = forkDrafts.armFork(kept, sourceId, () => crypto.randomUUID());
    if (fork.minted) {
      if (!allowEditor(fork.editorId)) return;
      // The server refuses to fork a profile session (profile_locked), so a fork is always plain.
      handleUnboundSession(fork.editorId);
    }
    openSession(sourceId);
    setForks(fork.state);
    setFocusWanted("composer");
  }

  /** Disarms the fork. Its editor keeps what was typed for it, so choosing Fork again shows it.
   * A fork whose send has begun cannot be cancelled. */
  function cancelFork(sourceId: string, forkId: string): void {
    // Enter and the click can land in one batch, before the button has rendered disabled.
    if (sendingKeys.current.has(forkId)) return;
    setForks((current) => forkDrafts.cancel(current, sourceId));
    setFocusWanted("composer");
  }

  /** Opens `text` in a NEW editor, keeping the current one. False when this window has no editor
   * left: then nothing was opened, and the caller must not say a draft exists. */
  function restoreText(
    text: string,
    attachments: readonly Attachment[] = [],
    agent: ChatAgent = defaultAgent,
    project?: WorkspaceJson,
    excerptParts: readonly VaultExcerptPart[] = [],
  ): boolean {
    const key = crypto.randomUUID();
    // Clears any earlier refusal (a cut prompt this action itself may have just named) before
    // allowEditor sets its own, so a stale refusal never stays up above the prompt it restores.
    setRefusalNote(null);
    if (!allowEditor(key)) return false;
    if (project) draftProjects.choose(key, project);
    if (excerptParts.length) setEditorExcerpts(key, excerptParts);
    showAgentDraft(key, text, attachments, agent);
    return true;
  }

  function showAgentDraft(
    key: string,
    text: string,
    attachments: readonly Attachment[],
    agent: ChatAgent,
  ): void {
    // A fresh new-chat editor: its first send starts a plain chat under this id.
    mintedRef.current.add(key); // minted as new: the pre-start chip may offer a held pick
    agentDrafts.choose(key, agent);
    if (text) editors.edit(key, text);
    if (attachments.length) editors.attach(key, attachments);
    selectDraft(key);
  }

  /** Reuse the surviving pane's unsent draft. Once its id has become a session, only an
   * explicit selection may send to it again. */
  function selectDraft(explicit?: string, closed?: string): void {
    const layout = newestPanes.current;
    const group = layout.focusedChat ?? layout.focused;
    let key = explicit ?? emptyPaneEditors.current.get(group) ?? newEditorId;
    if (
      explicit === undefined &&
      (key === closed || !mintedRef.current.has(key) || layout.drafts?.[key])
    ) {
      key = crypto.randomUUID();
      mintedRef.current.add(key);
    }
    if (mintedRef.current.has(key)) handleUnboundSession(key);
    const tab = explicit && mintedRef.current.has(key) && (choosesAgent || layout.drafts?.[key]);
    if (!tab) emptyPaneEditors.current.set(group, key);
    setNewEditorId(key);
    setForks(forkDrafts.disarm);
    select(null, tab ? key : undefined, key);
  }

  function consumeDraft(key: string): void {
    mintedRef.current.delete(key);
    picks.delete(key);
    updatePanes((layout) => {
      if (!layout.drafts?.[key]) return layout;
      const drafts = { ...layout.drafts };
      delete drafts[key];
      return { ...layout, drafts };
    });
    for (const [group, draft] of emptyPaneEditors.current)
      if (draft === key) emptyPaneEditors.current.delete(group);
  }

  function chooseDraftAgent(key: string, agent: ChatAgent): void {
    if (sendingKeys.current.has(key) || !mintedRef.current.has(key)) return;
    agentDrafts.choose(key, agent);
    setSendRefusals((current) => ({ ...current, [key]: null }));
  }

  /** Another chat handed this one its work. */
  function wasHanded({ sessionId, worker, turns }: SessionView): boolean {
    if (worker || askers.has(sessionId)) return true;
    // A fork of such a chat has its messages too, but is a chat of its own: ask the record first.
    const asker = handovers?.askedBy(sessionId);
    return asker === undefined ? turns.some((turn) => turn.user?.fromAgent) : asker !== null;
  }

  function switchPlace(source: SessionView): ContinuationPlace {
    if (wasHanded(source)) return { kind: "handed" };
    return continuationPlace(source, roots, Boolean(rootsApi));
  }

  /** True when the chat's next message will go to `agent`. */
  function continueWithAgent(id: string, agent: ChatAgent): boolean {
    if (
      selectionRef.current !== id ||
      !choosesAgent ||
      !agentReady(agent) ||
      sendingKeys.current.has(id) ||
      isAgentBot(id)
    )
      return false;
    const source = viki.store.getSnapshot().sessions[id];
    const cancel = agent === chatAgentOf(id);
    if (!source || (!cancel && switchBlocked(source, switchPlace(source)))) return false;
    const previous = nextAgents.get(id);
    if (previous) {
      agentDrafts.forget(previous.key);
      picks.delete(previous.key);
    }
    const draft = cancel ? null : chatSwitch.draftFor(id, agent);
    if (draft && !draft.back) agentDrafts.choose(draft.key, agent);
    chatSwitch.choose(id, draft);
    setSendRefusals((current) => ({ ...current, [id]: null }));
    return true;
  }

  /** The way to another agent on the card of a reply that stopped at its usage limit,
   * offered where the message box offers the agent menu. Sends nothing. */
  function limitCard(view: SessionView): ReactNode {
    const data = view.rateLimit;
    if (!data) return null;
    const id = view.sessionId;
    const agent = chatAgentOf(id);
    const stopped = data.status === "rejected" && view.turns.at(-1)?.status === "error";
    const binding = bindings.has(id)
      ? bindings.get(id)
      : mintedRef.current.has(id)
        ? "unbound"
        : undefined;
    const offered =
      stopped &&
      choosesAgent &&
      !isAgentBot(id) &&
      (binding === "unbound" || !CHAT_CAPABILITIES[agent].profiles) &&
      id !== forkArmedFrom &&
      view.synced &&
      !view.closed;
    const others = offered
      ? CHAT_AGENTS.filter((other) => {
          if (other === agent) return false;
          if (!hasOwnAccount(other)) return true;
          const { status } = accounts[other];
          return status !== null && status.state !== "missing";
        })
      : [];
    return (
      <RateLimitCard
        data={data}
        {...(data.status === "rejected" ? { agent: agentLabel(agent) } : {})}
        stopped={stopped}
      >
        {others.map((other) => (
          <AgentContinuation
            key={`${id}:${view.turns.at(-1)?.id}:${other}`}
            agent={other}
            blocked={
              switchBlocked(view, switchPlace(view)) ??
              // The agent menu is off in the same moments.
              composerBlockedReason(editorSnapshot.editors[id]) ??
              (switching.has(id) ? "Sending…" : undefined) ??
              startBlocked(other, id)
            }
            limitedUntil={async () => {
              if (!CHAT_CAPABILITIES[other].planUsage || (!hasOwnAccount(other) && !normalMode))
                return null;
              const reading = await accountApi(other)?.limits(undefined, { sessionId: id });
              return limitedUntil(reading ?? null, Date.now());
            }}
            onContinue={() => {
              // Choosing the same agent again would drop the model and effort picked for it.
              if (nextAgents.get(id)?.agent !== other && !continueWithAgent(id, other)) return;
              const entry = editors.getSnapshot().editors[id];
              if (
                !entry?.text.trim() &&
                !entry?.attachments.length &&
                !excerptsByEditor[id]?.length
              )
                editors.edit(id, t("chat.agent.limit.draft"));
              focusedMessageBox()?.focus();
            }}
          />
        ))}
      </RateLimitCard>
    );
  }

  async function sendContinuation(id: string, draft: SwitchDraft, text: string): Promise<boolean> {
    const { agent, key } = draft;
    const source = viki.store.getSnapshot().sessions[id];
    const refused = (note: string) => {
      setSendRefusals((current) => ({ ...current, [id]: note }));
      return false;
    };
    if (
      !source ||
      !choosesAgent ||
      agent === chatAgentOf(id) ||
      isAgentBot(id) ||
      (bindings.get(id) !== "unbound" && CHAT_CAPABILITIES[chatAgentOf(id)].profiles)
    )
      return refused(t("chat.agent.wait"));
    if (modePending.has(id) || modePending.has(key)) return refused(t("chat.agent.mode_pending"));
    const place = switchPlace(source);
    const blocked = switchBlocked(source, place);
    if (blocked) return refused(blocked);
    const existing = editors.getSnapshot().editors[id];
    if (existing?.pendingCommand || existing?.conflictRevision != null || existing?.submitting)
      return false;
    if (existing?.attachments.length || excerptsByEditor[id]?.length || text.startsWith("/"))
      return refused(t("chat.agent.text_only"));
    const prestart = prestarts.current.get(key);
    const preview = prestart?.preview(key);
    const own = draft.back ? viki.store.getSnapshot().sessions[key] : undefined;
    const block = startBlocked(agent, key);
    if (block) return refused(block);
    const model = hasOwnAccount(agent)
      ? own
        ? (own.info?.model ?? own.savedModel ?? null)
        : agentDrafts.pick(key, agent).model
      : (own?.info?.model ?? preview?.model ?? null);
    if (liveIds.size >= maxLiveSessions) {
      setToastOpen(true);
      return false;
    }
    sendingKeys.current.add(id);
    setSendRefusals((current) => ({ ...current, [id]: null }));
    outgoing.show(id, outgoingOf(text, 0, source));
    try {
      if ((await modePicks.wait(key)) === false) return refused(t("chat.agent.mode_failed"));
      const result = await chatSwitch.send({
        source,
        draft,
        change: { from: chatAgentOf(id), to: agent, model },
        text,
        place,
        rootsApi,
        mode: agentDrafts.requestedMode(key, agent),
        current: () => composerTargetMatches(id, id) && !archivingNow.current.has(id),
        ...(CHAT_CAPABILITIES[agent].connectedModels && prestart?.holds(key)
          ? { savePreferences: (targetId: string) => prestart.commit(key, targetId) }
          : {}),
        onOpen: (targetId) => {
          handleUnboundSession(targetId);
          startChat(agent, targetId, key, preview);
        },
        onSent: (targetId) => {
          handleUnboundSession(targetId);
          agentDrafts.forget(key);
          picks.delete(key);
          startedHereRef.current.add(targetId);
          const typing = document.activeElement === focusedMessageBox();
          updatePanes((layout) => replaceChatTab(layout, id, targetId));
          if (selectionRef.current === id) select(targetId);
          if (typing) messageBoxWish.current = newestPanes.current;
          void metadata.reload();
          void restStore.refreshSessions();
        },
      });
      if (!("note" in result)) return true;
      void restStore.refreshSessions(); // another window may have changed the agent
      return refused(result.note);
    } finally {
      sendingKeys.current.delete(id);
      outgoing.drop(id);
    }
  }

  function sendBlocked(agent: ChatAgent, key: string, hasImages: boolean): string | undefined {
    if (!hasOwnAccount(agent)) return undefined;
    const words = { agent: agentLabel(agent) };
    if (!agentReady(agent)) return tf("chat.agent.send.workspace_unavailable", words);
    if (modePending.has(key)) return t("chat.agent.mode_pending");
    if (hasImages && !CHAT_CAPABILITIES[agent].images)
      return tf("chat.agent.send.text_only", words);
    const account = accounts[agent];
    if (account.status?.state !== "ready" || account.status.login_pending)
      return accountFileMessage(agent, account) ?? tf("chat.agent.send.account_required", words);
    const pick =
      mintedRef.current.has(key) || agentDrafts.choices.has(key)
        ? agentDrafts.pick(key, agent).model
        : null;
    if (pick && !account.status.models.some((model) => model.value === pick))
      return tf("chat.agent.send.switch_model", words);
    return undefined;
  }

  function startBlocked(agent: ChatAgent, key: string): string | undefined {
    if (hasOwnAccount(agent)) return sendBlocked(agent, key, false);
    return sessionsBlocked ? readinessSentence() : undefined;
  }

  function startChat(
    agent: ChatAgent,
    id: string,
    preferenceKey: string,
    preview?: { model: string | null } | null,
  ): void {
    if (!hasOwnAccount(agent)) {
      if (preview) viki.actions.newSession(id, preview.model);
      else viki.actions.newSession(id);
      return;
    }
    const pick = agentDrafts.pick(preferenceKey, agent);
    const supported = codexModelOption(
      accounts[agent].status?.models ?? [],
      pick.model,
    )?.reasoning_efforts;
    const effort = pick.effort && supported?.includes(pick.effort) ? pick.effort : undefined;
    viki.actions.newSession(id, pick.model, agent, effort);
  }

  function takeDraftMode(key: string, generation: string | null, agent: ChatAgent) {
    const mode = agentDrafts.requestedMode(key, agent);
    if (mode) firstModes.current.set(key, { generation, mode });
    agentDrafts.forget(key);
  }

  async function changeChatPermission(key: string, mode: AgentMode) {
    if (sendingKeys.current.has(key) || modePending.has(key)) return;
    setModePending((current) => new Set(current).add(key));
    setSendRefusals((current) => ({ ...current, [key]: null }));
    try {
      const ready = await viki.actions.prepareTarget(key);
      if (firstModes.current.has(key)) {
        // Replace a failed draft choice only on an explicit selection.
        firstModes.current.set(key, { generation: ready?.generation ?? null, mode });
      }
      if (!ready || (await viki.actions.setMode(key, mode)) !== "applied") {
        setSendRefusals((current) => ({ ...current, [key]: t("chat.agent.mode_failed") }));
      }
    } finally {
      setModePending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  function allowEditor(key: string): boolean {
    if (editors.capacityAvailable(key)) return true;
    setRefusalNote(t("decisions.editor_full"));
    return false;
  }

  /** Opens `sessionId` in a new window. Resolves to the refusal message on failure (so a caller
   * with nowhere else to show `windowErrors`, like the tab menu, can still surface it), or `null`
   * once it is either showing inline (the rail's own `newWindowErrorOf`) or not needed. */
  async function openSessionWindow(sessionId: string): Promise<string | null> {
    if (
      !sessionWindowsApi ||
      recovery ||
      staleWindow ||
      windowCalls.current.has(sessionId) ||
      !chatSinkAllowed(sessionId)
    )
      return null;
    const controller = new AbortController();
    windowCalls.current.set(sessionId, controller);
    setWindowPending(new Set(windowCalls.current.keys()));
    setWindowErrors((prior) => {
      const next = new Map(prior);
      next.delete(sessionId);
      return next;
    });
    let message: string | null = null;
    try {
      await sessionWindowsApi.open(sessionId, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return null;
      // Only the server's own code says that no window opens.
      const code = error instanceof SessionWindowsError ? error.code : "timeout";
      message =
        code === "window_limit"
          ? "Too many session windows are open. Close one and try again."
          : code === "unavailable_target"
            ? "This conversation is unavailable. Refresh sessions and try again."
            : code === "timeout"
              ? "No answer came. The window may still open."
              : "The new window could not be opened. Try again.";
      setWindowErrors((prior) => new Map(prior).set(sessionId, message as string));
    } finally {
      if (windowCalls.current.get(sessionId) === controller) {
        windowCalls.current.delete(sessionId);
        if (!controller.signal.aborted) setWindowPending(new Set(windowCalls.current.keys()));
      }
    }
    return message;
  }

  /** Stay in the chat's own project (main checkout if the worktree is gone).
   * A missing root means a vault chat only after the server lists every root. */
  function terminalRoot(sessionId: string): RunInPlace | null {
    if (!terminalEntries || appSnapshot.sessions[sessionId]?.info?.code_copy) return null;
    const root = roots.roots.get(sessionId);
    if (!root) {
      if (rootsApi && !roots.rootsComplete) return null;
      const vault = terminalFolders.find((folder) => folder.kind === "vault");
      return vault ? { workspaceId: vault.workspace_id, worktreeId: null } : null;
    }
    const place = runInDefault(root, null, terminalFolders, roots.worktrees, terminalVaultId);
    return place?.workspaceId === root.workspace_id ? place : null;
  }

  function openSessionTerminal(sessionId: string): void {
    const place = terminalRoot(sessionId);
    if (place) void startTerminal("shell", place);
  }

  /** Shows the chat's tools panel at once: its `hidden` DOM property flips synchronously, ahead
   * of the `toolsOpen` render React otherwise defers, so Ctrl+F lands in the search field the
   * same tick, or on the panel itself when there is no search field. */
  function openTools(): void {
    const panel = exportTools.current;
    if (!panel) return;
    panel.hidden = false;
    setToolsOpen(true);
    (panel.querySelector<HTMLInputElement>(".conversation-search input") ?? panel).focus();
  }

  function closeTools(): void {
    setToolsOpen(false);
    toolsButton.current?.focus();
  }

  function revealSessionExport(sessionId: string): void {
    if (!archives || !assets || !navigate({ view: "chat" }, undefined, sidebarModalOrigin()))
      return;
    openSession(sessionId, true);
    if (selectionRef.current !== sessionId) return;
    setSelectMode(true);
    setFocusWanted("selection");
  }

  async function handleSend(text: string, key = editorKey, id = selectedId): Promise<boolean> {
    // Freeze the displayed raw preference before a held effort/model save can await a reply.
    const agent = id ? chatAgentOf(id) : agentDrafts.agent(key);
    const ownAccount = hasOwnAccount(agent);
    const preview = ownAccount ? undefined : prestarts.current.get(key)?.preview(key);
    const setSendRefusal = (note: string | null) =>
      setSendRefusals((current) => ({ ...current, [key]: note }));
    if (viki.store.getSnapshot().sessions[key]?.openRefused === "model_review_required")
      return false;
    if (archivingNow.current.has(key)) {
      setSendRefusal("This conversation is being archived. The draft remains.");
      return false;
    }
    if (!composerTargetMatches(key, id)) return false;
    const nextAgent = id === key ? nextAgents.get(key) : undefined;
    if (nextAgent && !sendingKeys.current.has(key)) return sendContinuation(key, nextAgent, text);
    const excerptParts = excerptsByEditor[key] ?? [];
    const attachments = (editors.getSnapshot().editors[key]?.attachments ?? []).map((item) => ({
      ...item,
    }));
    // Composer's own `steer` prop (Boolean(selectedId) && !forkArmed) is this exact gate: it
    // calls onSend while running only when it steers, so a send that reaches here running did
    // so because Composer decided to. A profile chat steers like any chat where its Claude Code
    // version has recorded steer evidence; elsewhere the server answers `turn_running` and the
    // box keeps the draft with its note. Refuse outright only when it did not steer.
    const forkArmed = Boolean(forkArmedFrom) && Boolean(forkEditorId) && key === forkEditorId;
    const steering = Boolean(id) && !forkArmed;
    if (sendingKeys.current.has(key) || (runningComposer && !steering)) return false;
    if (modePending.has(key) && firstModes.current.has(key)) {
      setSendRefusal(t("chat.agent.mode_pending"));
      return false;
    }
    setSendRefusal(null);
    const blocked = sendBlocked(agent, key, attachments.length > 0);
    if (blocked) {
      setSendRefusal(blocked);
      return false;
    }
    if (excerptParts.length > 0 && pendingExcerptEditors.current.size >= 64) {
      setSendRefusal(
        "Check send history to confirm earlier excerpt sends before sending another excerpt. The text stays in this box.",
      );
      return false;
    }
    if (appSnapshot.status !== "open") {
      setSendRefusal("Can't confirm the connection. The text remains.");
      return false;
    }
    if (new TextEncoder().encode(text).byteLength > 1 << 20) {
      setSendRefusal(TOO_LONG_NOTE);
      return false;
    }
    if (selectedIdState && !selectedId && forkArmedFrom !== selectedIdState) {
      setSendRefusal(
        "This conversation is closed. Open the draft in a new message box, then send.",
      );
      return false;
    }
    sendingKeys.current.add(key);
    // A ref renders nothing, and the fork note's Cancel has to show that the send has begun.
    if (forkArmed) setSendingFork(key);
    if (excerptParts.length > 0) pendingExcerptEditors.current.add(key);
    const shown = outgoingOf(text, attachments.length, viki.store.getSnapshot().sessions[key]);
    outgoing.show(key, shown);
    let sent = false;
    try {
      if (id !== null) {
        const pick = modePicks.wait(id);
        if (pick && !(await pick)) {
          setSendRefusal(t("chat.agent.mode_failed"));
          return false;
        }
      }
      let target: { session_id: string; generation: string } | null;
      if (forkArmedFrom && forkEditorId && key === forkEditorId) {
        target = null;
        if (attemptedForks.current.has(key)) {
          try {
            const existing = await durable.getTarget(key);
            viki.actions.openSession(key);
            const synced = await viki.actions.prepareTarget(key);
            if (synced?.generation === existing.generation && !existing.closed) target = synced;
          } catch (error) {
            if (!(error instanceof DurableApiError) || error.status !== 404) {
              setSendRefusal("Can't confirm the fork target's state. The text remains.");
              return false;
            }
          }
        }
        if (!target) {
          attemptedForks.current.add(key);
          target = await viki.actions.createFork(forkArmedFrom, key);
        }
        if (target) {
          startedHereRef.current.add(key);
          setForks((current) =>
            current.editors.get(forkArmedFrom) === key
              ? forkDrafts.sent(current, forkArmedFrom)
              : current,
          );
          if (currentForkEditor.current === key && selectionRef.current === forkArmedFrom) {
            select(key);
          }
        }
      } else {
        if (id === null) {
          // Same gate as the New session button, in the same words: the draft is already saved
          // and stays in the box, and no error card is produced.
          if (!ownAccount && sessionsBlocked) {
            setSendRefusal(readinessSentence());
            return false;
          }
          if (liveIds.size >= maxLiveSessions) {
            setToastOpen(true);
            return false;
          }
          // Recording Claude preferences can reserve this session for Claude.
          // Leave the draft free to change agents if creating the worktree fails.
          if (draftProjects.choices.has(key)) {
            const picksAtSend = picks.get(key);
            const selection = selectionGeneration.current;
            const origin = currentNavigation.current;
            try {
              await draftProjects.prepare(key, rootsApi, codeFolders);
            } catch (error) {
              setSendRefusal(
                error instanceof RootsApiError
                  ? refusalText(error.code)
                  : "Couldn’t confirm the worktree. Send again to check it, or start a new session.",
              );
              return false;
            }
            if (
              !sessionStart.current.mounted ||
              activeWorkspaceGeneration.current !== activeWorkspaceEpoch ||
              currentNavigation.current !== origin ||
              selectionGeneration.current !== selection ||
              !composerTargetMatches(key, id)
            ) {
              setSendRefusal(t("shell.send_left"));
              return false;
            }
            // Claude's held account, model and effort remain editable while Git runs.
            if (!ownAccount && picks.get(key) !== picksAtSend) {
              setSendRefusal("Claude Code settings changed. Check your choices and send again.");
              return false;
            }
          }
          // A pick held for this new chat is written before its first session.open, so that
          // start runs it. Nothing held, nothing awaited: the open goes out at once.
          if (
            !ownAccount &&
            prestarts.current.get(key)?.holds(key) &&
            !(await prestarts.current.get(key)?.commit(key))
          ) {
            setSendRefusal(PREFS_NOT_SAVED);
            return false;
          }
          if (!composerTargetMatches(key, id)) {
            setSendRefusal(t("shell.send_left"));
            return false;
          }
          consumeDraft(key);
          startChat(agent, key, key, preview);
          startedHereRef.current.add(key);
          select(key);
        }
        target = await viki.actions.prepareTarget(key);
      }
      if (id === null) takeDraftMode(key, target?.generation ?? null, agent);
      if (!target) {
        if (viki.store.getSnapshot().sessions[key]?.openRefused !== "model_review_required")
          setSendRefusal("Can't confirm the destination. The text remains.");
        return false;
      }
      const choice = firstModes.current.get(key);
      const sameGeneration = () =>
        choice?.generation === target.generation &&
        viki.store.getSnapshot().sessions[key]?.generation === target.generation;
      const confirmed = () => {
        const view = viki.store.getSnapshot().sessions[key];
        return (
          !!choice &&
          firstModes.current.get(key) === choice &&
          view?.synced === true &&
          !view.closed &&
          sameGeneration() &&
          reportedMode(view.mode) === choice.mode
        );
      };
      // Only the initial Send may issue the draft's permission request. A retry
      // checks the effective mode again, including immediately before dispatch.
      const requested =
        !choice || id !== null || (sameGeneration() && (await confirmMode(viki, key, choice.mode)));
      if (choice && (!requested || !confirmed())) {
        setSendRefusal(t("chat.agent.mode_failed"));
        return false;
      }
      const receipt = await editors.submit(
        key,
        target.generation,
        text,
        attachments,
        excerptParts,
        choice ? confirmed : undefined,
      );
      if (choice && !receipt && !confirmed()) {
        setSendRefusal(t("chat.agent.mode_failed"));
        return false;
      }
      if (choice && receipt && firstModes.current.get(key) === choice)
        firstModes.current.delete(key);
      // The chips belong to the message that carried them; the next turn starts without them.
      // Acceptance is not yet evidence that the quotation went out, so this submission keeps them
      // until its record settles: settleExcerpts puts them back on an excerpt refusal.
      if (receipt) {
        setLastSent((last) => ({ session: target.session_id, serial: (last?.serial ?? 0) + 1 }));
        sent = true;
        outgoing.accepted(key, shown, receipt.command_id);
        // Sending to an archived session also resumes it in the session list.
        if (archivedIds.has(target.session_id))
          void metadata.update(target.session_id, { archived: false });
        if (excerptParts.length > 0)
          rememberSent(sentExcerpts.current, receipt.command_id, {
            editorKey: key,
            parts: excerptParts,
          });
        setEditorExcerpts(key, (parts) => parts.filter((part) => !excerptParts.includes(part)));
        settleExcerpts(receipt);
      }
      // A dispatch refusal already has its own true sentence in the draft-status region (and,
      // unlike this generic note, there is no send record for the user to go check: the actor
      // guard runs before acceptance, so none was ever committed). A full draft store has one too.
      // Do not say both.
      const kept = editors.getSnapshot().editors[key];
      if (
        !receipt &&
        !kept?.dispatchRefusal &&
        kept?.error !== "capacity" &&
        kept?.status !== "conflict"
      )
        setSendRefusal(
          "Can't confirm the send result. Check the draft's status and the send history.",
        );
      return receipt !== null;
    } finally {
      if (!sent) outgoing.drop(key);
      sendingKeys.current.delete(key);
      setSendingFork((current) => (current === key ? null : current));
      pendingExcerptEditors.current.delete(key);
    }
  }

  /** The toast's own rows: the live sessions in tracking order, named as everywhere else, since a
   * row's Close ends that chat, and marked writing from the same presence() the rail rows use. */
  function liveSummaries(): LiveSessionSummary[] {
    return [...liveIds].map((id) => {
      const view = appSnapshot.sessions[id];
      const p = view ? presence(view) : "idle";
      return {
        sessionId: id,
        title: lookups.titleOf(id),
        writing: p === "writing" || p === "thinking",
      };
    });
  }

  /** One open card of session `sid`, answerable. The chat's card column, a handover's card, the
   * Decision page and Approvals all render through here, so a card has one answer path wherever it
   * is shown. `inColumn`: it stands in its own chat, where a request that was opened is scrolled
   * to. `onSend` is called as an answer is sent, with what becomes of it. */
  function renderCard(
    card: Card,
    sid: string,
    view: SessionView,
    {
      inColumn = false,
      onSend,
    }: { inColumn?: boolean; onSend?: (answer: Promise<AnswerOutcome>) => void } = {},
  ): ReactNode {
    // The ledger's own view of this request, when this page has one. The answer itself goes
    // through `approvals.decide`, which records it before the server delivers it.
    const approval = card.nativeRequest
      ? approvalSnapshot.approvals[card.nativeRequest.request_id]
      : undefined;
    const generation = view.generation ?? "";
    const targeted =
      inColumn &&
      cardTarget !== null &&
      cardTarget.sessionId === sid &&
      cardTarget.toolUseId === card.data.tool_use_id;
    return card.kind === "permission" ? (
      <PermissionCard
        key={card.nativeRequest?.request_id ?? card.data.tool_use_id}
        provider={chatAgentOf(sid)}
        data={card.data}
        disabled={!view.synced || appSnapshot.status !== "open" || !card.nativeRequest}
        recoveryKey={view.synced ? (view.requestId ?? "") : ""}
        {...(targeted ? { target: true, targetRequest: cardTarget.request } : {})}
        {...(approval ? { approval } : {})}
        onRespond={(_toolUseId, allow) => {
          if (inColumn) rememberAnswered(card, sid);
          const answer = approvals.decide(card, sid, generation, { kind: "permission", allow });
          onSend?.(answer);
          return answer.then((outcome) => {
            if (targeted) setCardTarget(null);
            return outcome;
          });
        }}
        onOpenUrl={viki.actions.openUrl}
      />
    ) : (
      <QuestionCard
        key={card.nativeRequest?.request_id ?? card.data.tool_use_id}
        provider={chatAgentOf(sid)}
        data={card.data}
        disabled={!view.synced || appSnapshot.status !== "open" || !card.nativeRequest}
        recoveryKey={view.synced ? (view.requestId ?? "") : ""}
        {...(targeted ? { target: true, targetRequest: cardTarget.request } : {})}
        {...(approval ? { approval } : {})}
        draft={answerDrafts.of(requestId(card))}
        onAnswer={(_toolUseId, answers, response) => {
          if (inColumn) rememberAnswered(card, sid);
          const answer = approvals.decide(card, sid, generation, {
            kind: "question",
            answers,
            response,
          });
          onSend?.(answer);
          return answer.then((outcome) => {
            if (targeted) setCardTarget(null);
            return outcome;
          });
        }}
      />
    );
  }

  // Where a link into the Decision page leads: a row of its settings, or null for what waits.
  // Back to null on leaving the view, so a later visit opens on what waits.
  const [decisionTarget, setDecisionTarget] = useState<{ row: string | null; serial: number }>({
    row: null,
    serial: 0,
  });
  useEffect(() => {
    if (view !== "decision")
      setDecisionTarget((target) => (target.row === null ? target : { ...target, row: null }));
  }, [view]);
  // One object per request, so asking for the same row again opens it again.
  const decisionOpenRow = useMemo(
    () => (decisionTarget.row === null ? null : { row: decisionTarget.row }),
    [decisionTarget],
  );
  const [launcherItems] = useState(createLauncherItems);

  // Context & loadout opens on its Decision tab for each new request (the launcher's "See what
  // was sent", the Decision page's "See the last state sent"). Cleared on leaving the view, so a
  // later visit starts on Context. `decisionRequestedCallId` rides beside it: the specific call an
  // item's own open_context action named (the launcher's "See why"), or null for a request
  // that named none (the Decision page's "See the last state sent" still wants the newest).
  const [decisionRequest, setDecisionRequest] = useState<number | undefined>(undefined);
  const [decisionRequestedCallId, setDecisionRequestedCallId] = useState<string | null>(null);
  useEffect(() => {
    if (view !== "context") {
      setDecisionRequest(undefined);
      setDecisionRequestedCallId(null);
    }
  }, [view]);
  // DecisionTab's own prop: undefined until the first request, exactly like `decisionRequest`
  // itself, so a tab opened by clicking it directly keeps picking the newest call, unchanged.
  const decisionRequestedCall = useMemo<RequestedCall | undefined>(
    () =>
      decisionRequest === undefined
        ? undefined
        : { callId: decisionRequestedCallId, request: decisionRequest },
    [decisionRequest, decisionRequestedCallId],
  );

  // Decision's settings writes (its page, the launcher's menu, position and chat) take the rail
  // widths' gate: a shell that can patch and a ready settings document that is neither read-only
  // nor unreadable (a recovery window shows neither).
  const decisionSettings = shellSnapshot.settingsStatus === "ready" ? shellSnapshot.settings : null;
  const decisionWritable =
    typeof shell?.patchSettings === "function" &&
    decisionSettings !== null &&
    !decisionSettings.read_only &&
    decisionSettings.values !== null;

  // Whether the skill/question-wording hint line under a finished reply has moved into the
  // launcher's own item instead (SkillTurnActions' own prop): Proactive VIKI on, not paused (a
  // `paused_until` that has already passed does not count), and Self-improvement not off.
  const decisionPausedUntil = effectiveSettings?.["decision.paused_until"];
  const decisionPaused =
    typeof decisionPausedUntil === "string" &&
    decisionPausedUntil !== "" &&
    Date.parse(decisionPausedUntil) > now;
  const hintInLauncher =
    effectiveSettings?.["decision.enabled"] === true &&
    !decisionPaused &&
    effectiveSettings?.["decision.watch.improve"] !== false;

  // VIKI's launcher: this mount's own window id for its presence reports, the panel's line
  // after a refused action, and the chats the launcher view says VIKI started (space-joined),
  // which the session list marks. Whether its panel is open is `launcherOpen`, above.
  const [decisionWindowId] = useState(() => crypto.randomUUID());
  const [launcherNotice, setLauncherNotice] = useState<LauncherNotice | null>(null);
  // The Decision page shows the line with nothing to dismiss it, so it goes when the user leaves.
  const onDecisionPage = view === "decision";
  useEffect(() => {
    if (!onDecisionPage) return;
    return () => setLauncherNotice(null);
  }, [onDecisionPage]);
  const [vikiStarted, setVikiStarted] = useState("");
  // Grows as the launcher's starts and stops settle, so an open Decision page reads itself again.
  const [decisionPageReads, setDecisionPageReads] = useState(0);
  const vikiStartedIds = useMemo(() => new Set(vikiStarted.split(" ")), [vikiStarted]);
  // Capabilities identify the active workspace before the listing arrives. Using a temporary
  // key in between would remount Message VIKI and discard a question typed during startup.
  const launcherThread = useDecisionChat(
    shellSnapshot.workspaces?.active_id ?? activeWorkspaceId ?? "scratch",
  );
  const launcherVoice = useHandsFree({
    dictationApi,
    view: launcherThread.voiceView,
    readAloud: readAloudSettings,
    sessionKey: `launcher:${launcherThread.scope}`,
    parser: markdownParser,
    chatShown: launcherPanelOpen,
  });
  // Alt+T with the panel closed: the toggle waits for the render where the panel shows, since the
  // `chatShown` flip voids an entry started before it.
  const pendingLauncherVoice = useRef(false);
  /** Alt+T (useLauncherShortcuts' "voice", after it opened a closed panel): starts or ends VIKI's
   * voice conversation; without dictation it does nothing more. */
  function toggleLauncherVoice(): void {
    if (!dictationApi) return;
    if (!launcherPanelOpen) {
      pendingLauncherVoice.current = true;
      return;
    }
    launcherVoice.toggle();
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the panel opening or closing runs this; the toggle it calls is this same render's.
  useEffect(() => {
    if (!launcherPanelOpen) {
      pendingLauncherVoice.current = false;
      return;
    }
    if (!pendingLauncherVoice.current) return;
    pendingLauncherVoice.current = false;
    launcherVoice.toggle();
  }, [launcherPanelOpen]);
  /** The panel's Escape: ends VIKI's voice conversation and keeps the panel (true); with
   * the loop off, false, so the panel closes. */
  function endLauncherVoice(): boolean {
    if (launcherVoice.state.phase === "off") return false;
    launcherVoice.toggle();
    return true;
  }

  function openDecisionTab(origin?: HTMLElement, callId?: string): void {
    if (contextApi && navigate({ view: "context" }, undefined, origin)) {
      setDecisionRequest((request) => (request ?? 0) + 1);
      setDecisionRequestedCallId(callId ?? null);
    }
  }

  /** A chat a launcher item names: in the chat view, selected when this
   * window holds it, else opened existing-only. `origin` is the open panel. Returns whether that
   * chat is selected now: the user can cancel leaving the page. */
  function showLauncherChat(sessionId: string, origin?: HTMLElement): boolean {
    if (view !== "chat" && !navigate({ view: "chat" }, undefined, origin)) return false;
    if (viki.store.getSnapshot().sessions[sessionId]) {
      select(sessionId);
      restoreFork(sessionId);
    } else openSession(sessionId, true);
    return selectionRef.current === sessionId;
  }

  /** A draft_chat action: its chat on screen, then its text after that chat's own draft. Null when
   * that chat is not shown: the user can keep an unsaved edit instead, and a chat being archived is
   * not selected. */
  async function draftInChat(action: ItemAction): Promise<boolean | null> {
    if (!action.session_id || !action.text) return false;
    if (!showLauncherChat(action.session_id, launcherPanelOrigin())) return null;
    // The text joins the chat's own draft, so an unfinished fork's box must not cover it.
    setForks(forkDrafts.disarm);
    // Keyed by the target chat's own id, not the (still stale this render) editorKey
    // showLauncherChat's own select() is about to move: see appendToDraft's own note.
    return appendToDraft(action.text, action.session_id);
  }

  /** An item's open_* action, through App's own openers with the open panel as the modal origin.
   * A note or the inbox opens only in the vault on screen, where the item's ref belongs.
   * Answers why when nothing can open; a page the user chose not to leave is no refusal. */
  function openFromLauncher(action: ItemAction): string | null {
    const origin = launcherPanelOrigin();
    const vaultOpen =
      Boolean(vaultApi) &&
      vaultSurfaces(shellSnapshot) &&
      shellSnapshot.workspaces?.chat_only === false;
    switch (action.type) {
      case "open_chat":
        if (!action.session_id) return OPEN_UNAVAILABLE;
        showLauncherChat(action.session_id, origin);
        return null;
      case "open_note":
        if (!vaultOpen || !action.ref) return OPEN_UNAVAILABLE;
        if (action.workspace_id !== shellSnapshot.workspaces?.active_id) return OPEN_OTHER_VAULT;
        openVaultNote(action.ref, origin);
        return null;
      case "open_approvals":
        showDecisions(true);
        return null;
      case "open_inbox":
        if (!vaultOpen) return OPEN_UNAVAILABLE;
        openVault("00-inbox", origin);
        return null;
      case "open_vault":
        if (!vaultOpen) return OPEN_UNAVAILABLE;
        if (action.workspace_id !== shellSnapshot.workspaces?.active_id) return OPEN_OTHER_VAULT;
        openVault("", origin);
        return null;
      case "open_triage":
        if (!vaultOpen || !capturesApi) return OPEN_UNAVAILABLE;
        openTriage();
        return null;
      case "open_messaging":
        if (!messagingApi) return OPEN_UNAVAILABLE;
        navigate({ view: "messaging" }, undefined, origin);
        return null;
      case "open_code":
        if (!projectsOn || !action.workspace_id) return OPEN_UNAVAILABLE;
        openProjectsPage({ kind: "project", workspaceId: action.workspace_id }, origin);
        return null;
      case "open_routine":
        if (!routinesStore || !action.routine_id) return OPEN_UNAVAILABLE;
        openRoutine(action.routine_id, origin);
        return null;
      case "open_runs": {
        const run = firstRun(appSnapshot.sessions, reviewedRuns);
        if (run) {
          if (navigate({ view: "chat" }, undefined, origin)) jumpToRun(run.sessionId, run.blockId);
        } else if (routinesStore) navigate({ view: "routines" }, undefined, origin);
        else return OPEN_UNAVAILABLE;
        return null;
      }
      case "open_context":
        if (!contextApi) return OPEN_UNAVAILABLE;
        openDecisionTab(origin, action.call_id);
        return null;
      // The drafts, starts and stops the launcher runs itself never open a page.
      default:
        return null;
    }
  }

  /** The launcher's `onDraft`: a `draft_new` in a new chat. */
  function placeLauncherDraft(action: ItemAction): boolean {
    return (
      Boolean(action.text) &&
      navigate({ view: "chat" }, undefined, launcherPanelOrigin()) &&
      restoreText(action.text ?? "")
    );
  }

  function openDecision(row?: string, origin?: HTMLElement): void {
    if (navigate({ view: "decision" }, undefined, origin))
      setDecisionTarget(({ serial }) => ({ row: row ?? null, serial: serial + 1 }));
  }
  function openChatAtRequest(sessionId: string): void {
    const card = appSnapshot.sessions[sessionId]?.cards[0];
    setCardTarget(null);
    if (!navigate({ view: "chat" }) || !jumpToRun(sessionId, null) || !card) return;
    setCardTarget({
      sessionId,
      toolUseId: card.data.tool_use_id,
      request: ++cardTargetSerial.current,
    });
  }

  function openLauncherPanel(): void {
    setLauncherOpen(true);
  }

  function closeLauncherPanel(): void {
    setLauncherNotice(null);
    setLauncherOpen(false);
  }

  function renderLauncherChat(
    view: LauncherView | null,
    checking: boolean,
    refresh: () => void,
  ): ReactNode {
    return (
      <>
        {launcherNotice ? (
          <p className="dloop-error" role="alert">
            {launcherNotice.text}
          </p>
        ) : null}
        <LauncherChat
          key={launcherThread.scope}
          thread={launcherThread}
          view={view}
          checking={checking}
          values={decisionSettings?.values != null ? decisionSettings.effective : null}
          writable={decisionWritable}
          patch={async (changes) => {
            await shellStore.patch(changes);
            refresh();
          }}
          onOpenDecision={(row) => {
            closeLauncherPanel();
            openDecision(row, launcherPanelOrigin());
          }}
          {...(dictationApi
            ? { handsFree: launcherVoice, voiceShortcut: launcherShortcutHint("voice") }
            : {})}
        />
      </>
    );
  }

  /** Drops the page a search hit opened and loads the newest one again. */
  function returnToLatest(sid: string): void {
    viki.store.update(sid, (current) => ({
      ...current,
      turns: current.turns.filter((turn) => !turn.history),
      historyCursor: undefined,
      historyRequestId: null,
      historyGap: false,
    }));
    if (selectionRef.current === sid) {
      clearSelection();
      setTurnJump(undefined);
    }
    viki.actions.reloadHistory(sid);
    focusedMessageBox()?.focus();
  }

  /** Two agents may give the same model id different names. */
  function modelName(model: string, agent: ChatAgent): string {
    const listed = [
      ...(hasOwnAccount(agent) ? (accountModels[agent] ?? []) : []),
      ...Object.values(appSnapshot.sessions).flatMap((view) =>
        viewAgent(view) === agent ? (view.info?.models ?? []) : [],
      ),
    ];
    return (
      listed.find((item) => item.value === model)?.label ??
      modelLabel(model, null, connectionLabels.labels, t("profiles.model.connected"))
    );
  }

  /** `messages`: <StaleWindow/> before anything else once the token is dead (nothing below can
   * work either way); else EmptyState with nothing selected or a selection with no turn, card,
   * or blocked/rate-limit/error state at all; else the transcript, its open cards in arrival
   * order, and any of BlockedCard/RateLimitCard/ErrorCard the view is carrying. HistoryNote
   * renders in the composer slot instead: it belongs beside the pill it describes, not in the
   * scroll box, where it would scroll away.
   *
   * The main column passes the selection; a call for any other chat (another pane's) gets no
   * search jump. Its turns show the same actions, so nothing moves when its pane becomes the
   * active one: a press activates the pane before the click acts on it. With tabs, every chat is its tab's
   * panel and every chat keeps its own saved scroll. */
  function renderMessagesFor(sid: string | null, own: SessionView | undefined): ReactNode {
    if (staleWindow) return <StaleWindow />;
    const main = sid === selectedId;
    const gap = Boolean(own?.historyGap);
    // The chat's earlier parts too, except above a search result that shows on its own.
    const chat = sid === null || gap ? undefined : chats.chat(sid);
    const view = chat?.view ?? own;
    if (
      (main && handoffBlocked) ||
      (view?.openRefused && view.openRefused !== "model_review_required")
    )
      return (
        <div role="status">
          <h2>
            {main && handoffActive && launchHandoff.kind === "invalid"
              ? "This conversation link is invalid."
              : view?.openRefused
                ? "This conversation is unavailable."
                : "Opening this conversation…"}
          </h2>
          {view?.openRefused === "storage_unavailable" ? (
            <p>Session storage is unavailable in this launch.</p>
          ) : null}
          <p>Choose another conversation in the sidebar to continue.</p>
          {sid && view?.openRefused ? (
            <button
              type="button"
              className="btn txt sm"
              onClick={() => {
                if (archivingNow.current.has(sid)) return;
                viki.actions.openExistingSession(sid);
                explicitVisit.current = {
                  id: sid,
                  requestId: viki.store.getSnapshot().sessions[sid]?.requestId ?? null,
                };
              }}
            >
              Try this conversation again
            </button>
          ) : null}
          <button type="button" className="btn txt sm" onClick={() => selectDraft()}>
            Go to conversations
          </button>
        </div>
      );
    const agent = sid === null ? "claude" : chatAgentOf(sid);
    const root = sid === null ? undefined : roots.roots.get(sid);
    const canDraftMarkdown =
      main &&
      !CHAT_CAPABILITIES[agent].notes &&
      writeScope !== null &&
      vaultApi !== undefined &&
      !recovery &&
      (root
        ? root.workspace_id === writeScope.workspaceId && root.worktree_id === null
        : !rootsApi || roots.rootsComplete);
    const outgoingItem = sid === null ? undefined : outgoing.messages[sid];
    // Checked here too: the effect that drops an answered row runs a render later.
    const outgoingHere =
      outgoingItem && stillOutgoing(outgoingItem, view) ? outgoingItem : undefined;
    const hasContent =
      view !== undefined &&
      (view.turns.length > 0 ||
        outgoingHere !== undefined ||
        view.cards.length > 0 ||
        view.blocked !== null ||
        view.rateLimit !== null ||
        view.error !== null ||
        // A session opened from the rail or a search hit has none of the above for as long as
        // its first history page is in flight. Without this the greeting "New conversation" paints
        // over a months-old transcript for that moment — the one thing the empty state must
        // never say about a conversation the user is reopening.
        view.historyLoading ||
        view.historyError !== null);
    const landingActions =
      main &&
      capabilitiesAvailable &&
      !recovery &&
      !archiveOpen &&
      !runningComposer &&
      (!selectedIdState || selectedId !== null)
        ? {
            landingSessions: allGrouped.groups
              .flatMap((group) => group.rows)
              .slice(0, 6)
              .map((row) => ({
                sessionId: row.session_id,
                title: sessionLabel(row.session_id, restSnapshot.sessions, metadata.sessions),
                pinned: metadata.sessions.some(
                  (item) => item.session_id === row.session_id && item.pinned,
                ),
                ...(folderOf?.(row.session_id)
                  ? { description: folderOf(row.session_id) ?? "" }
                  : {}),
              })),
            onOpenSession: openSidebarSession,
          }
        : {};
    if (!view || !sid || !hasContent)
      return <EmptyState tabId={organization ? (sid ?? selectedTab) : null} {...landingActions} />;
    const omitted = omittedStepsCopy(view.turns);
    const oldest = chat?.top ?? sid;
    // The question before a handover is asked on that handover's own card.
    const startCards = new Set(
      handovers && view.cards.length > 0 ? handoverBlocks(view).map((block) => block.id) : [],
    );
    const asker = askers.get(sid) ?? handovers?.askedBy(sid) ?? null;
    const handedFrom = wasHanded(view)
      ? (view.turns.find((turn) => turn.user?.fromAgent)?.user?.fromAgent ??
        (asker === null ? null : chatAgentOf(asker)))
      : null;
    return (
      <>
        {view.historyError ? (
          <div className="history-note jp" role="status">
            {historyErrorCopy(view.historyError, chatAgentOf(oldest))}
            {view.historyError === "busy" ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => viki.actions.reloadHistory(oldest)}
              >
                Reload
              </button>
            ) : null}
            {view.historyError === "unavailable" ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => viki.actions.reloadHistory(oldest)}
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
        {omitted ? (
          <div className="history-note jp" role="status">
            {omitted}
          </div>
        ) : null}
        {view.truncated ? (
          <div className="history-note jp" role="status">
            This window leaves out some of the older run content.
          </div>
        ) : null}
        {/* Skip this note whenever a note above already offers the same button, or says the
            record is missing (historyError === "transcript_missing"): history pages prepend
            (sessionReducer.ts's applyHistoryPage), so a view can hold cut history turns from an
            earlier page and then hit transcript_missing on an older one, and the two notes must
            not contradict each other. */}
        {view.historyError === null &&
        !view.truncated &&
        view.turns.some((turn) => turn.history && promptCut(turn)) ? (
          <div className="history-note jp" role="status">
            This window cuts off part of a long sent message partway through.
          </div>
        ) : null}
        {handedFrom ? (
          <div className="handed-by">
            <AgentIcon agent={handedFrom} size={16} />
            <span>{tf("handover.by", { agent: agentLabel(handedFrom) })}</span>
            {asker !== null ? (
              <button
                type="button"
                className="btn txt sm"
                aria-label={t("handover.back.label")}
                onClick={() => openSession(asker, true)}
              >
                {t("handover.back")}
              </button>
            ) : null}
          </div>
        ) : null}
        <ReplyContexts
          artifacts={
            (chat || CHAT_CAPABILITIES[agent].transcriptSearch) && conversationSearch
              ? { api: conversationSearch, sessionId: sid }
              : null
          }
          handovers={
            handovers
              ? {
                  parentId: sid,
                  ...(chat ? { chat: view } : {}),
                  services: {
                    store: viki.store,
                    observe: viki.actions.observeHistorySession,
                    records: handovers,
                    request: (id, toolUseId) => {
                      const from = appSnapshot.sessions[id];
                      const card =
                        toolUseId === undefined
                          ? from?.cards[0]
                          : from?.cards.find((open) => open.data.tool_use_id === toolUseId);
                      // This chat's own request, to hand the work over, stands here alone; the other
                      // agent's stands in its own chat too.
                      return from && card
                        ? renderCard(card, id, from, { inColumn: id === sid })
                        : null;
                    },
                    open: openHandover,
                    openUrl: viki.actions.openUrl,
                  },
                }
              : null
          }
        >
          <Conversation
            renderHandovers={renderLiveHandovers}
            // Keyed by the chat's first session, which stays when its agent changes: the scroll box
            // is Shell's and outlives any one conversation, so without this React reuses one
            // Conversation across a switch and the incoming session inherits the outgoing one's
            // scroll offset and auto-follow state — land mid-transcript with follow off and a
            // streaming reply arrives below the fold.
            key={chats.keyOf(sid)}
            view={view}
            chat={chat}
            changing={switching.get(sid)}
            asking={chats.asking(sid) || (gap && chats.partsOf(sid) !== undefined)}
            modelName={modelName}
            sent={lastSent?.session === sid ? lastSent.serial : undefined}
            onReturnToLatest={() => returnToLatest(sid)}
            jumpTo={main ? turnJump : undefined}
            tabPanel={Boolean(organization)}
            initialScroll={scrollBySession.current.get(view.sessionId)}
            onRememberScroll={(position: SavedScroll) =>
              scrollBySession.current.set(view.sessionId, position)
            }
            nowMs={now}
            // An empty display name is `undefined` here, so the component's own "You" stands.
            {...(displayName ? { userLabel: displayName } : {})}
            onOpenUrl={viki.actions.openUrl}
            onLoadOlder={() => (gap ? viki.actions : chats).loadOlder(sid)}
            outgoing={outgoingHere}
            {...(canDraftMarkdown ? { onDraftMarkdown: draftMarkdownInVault } : {})}
            // A pane that could not become the active one must not write to another chat.
            onRetryTurn={(turn: Turn) => {
              if (main) setRetryTurn({ turn, incomplete: view.truncated });
            }}
            {...(excerpts && activeWorkspaceId
              ? {
                  excerptApi: excerpts,
                  workspaceId: activeWorkspaceId,
                  // The citation's own Open note. The browser opens a note, not a line, so the
                  // excerpt's first line is not used here.
                  onOpenVault: (ref: string) => {
                    openVaultNote(ref);
                  },
                }
              : {})}
            {...(archives
              ? {
                  selectedTurns,
                  selecting: main && selecting,
                  onSelectTurn: (id: string, selected: boolean) => {
                    if (!main) return;
                    setSelectedTurns((current) => {
                      const next = new Set(current);
                      if (selected) next.add(id);
                      else next.delete(id);
                      return next;
                    });
                  },
                  onQuoteTurn: (turn: Turn) => {
                    if (main) quoteIntoDraft(turn);
                  },
                  onBranchTurn: (turn: Turn) =>
                    restoreText(`${quotedTurn(turn)}\n\n`, turn.user?.attachments, agent),
                  onReusePrompt: (turn: Turn) => {
                    const user = turn.user;
                    if (!user) return;
                    if (!promptCut(turn)) {
                      restoreText(sentWords(rejoinPrompt(user)), user.attachments, agent);
                      return;
                    }
                    // Only this window's copy was cut: opening it would pass part of the prompt
                    // off as the whole. The composer's refusal line says where the full text is.
                    setRefusalNote(
                      cutPromptNotice(turn, false, view.historyError === "transcript_missing"),
                    );
                  },
                }
              : {})}
            {...(skillProposals &&
            decisions &&
            shellSnapshot.capabilities?.workspace.active?.kind === "vault"
              ? {
                  renderTurnActions: (turn: Turn) => (
                    <SkillTurnActions
                      turn={turn}
                      view={view}
                      sessions={restSnapshot.sessions}
                      api={skillProposals}
                      workspaceId={activeWorkspaceId ?? ""}
                      hintsOff={skillHintsOff.has(sid)}
                      onHintsOff={() =>
                        setSkillHintsOff((prev) => (prev.has(sid) ? prev : new Set(prev).add(sid)))
                      }
                      onDraft={(text) => appendToDraft(text, main ? editorKey : sid)}
                      onOpenProposal={(item) => {
                        showDecisions(true);
                        if (item) setInspecting(item);
                      }}
                      hintInLauncher={hintInLauncher}
                      {...(decisionApi ? { questions: decisionApi } : {})}
                      onOpenQuestionProposal={(item) => {
                        showDecisions(true);
                        setInspecting(item);
                      }}
                    />
                  ),
                }
              : {})}
          />
        </ReplyContexts>
        {/* The cards sit inside the reply body, past VIKI's 36px face and
            its 12px gap — it is something VIKI is asking, not something the column is. The
            cards cannot live inside <Conversation/> (they can be open with no turn at all), so
            the offset is theirs to carry. BlockedCard below keeps the full width: it sits at
            column level, because it is about the session, not about a reply. */}
        <div className="card-column">
          {view.cards
            .filter((card) => !startCards.has(card.data.tool_use_id))
            .map((card) => renderCard(card, sid, view, { inColumn: true }))}
        </div>
        {view.blocked ? (
          <BlockedCard
            key={view.sessionId}
            data={view.blocked}
            forkArmed={forkArmedFrom === sid}
            {...(canFork(sid) ? { onFork: () => armFork(sid) } : {})}
            onClose={() => requestClose(sid)}
          />
        ) : null}
        {limitCard(view)}
        {view.error && !(view.error.code === "usage_limit" && view.rateLimit) ? (
          <ErrorCard
            data={view.error}
            agent={agent}
            // Submitted-text recovery below lets the user inspect uncertain attempts first.
            onRaiseLimit={openLimitSetting}
          />
        ) : null}
        {!hasOwnAccount(chatAgentOf(view.sessionId)) &&
        view.error?.code === "not_logged_in" &&
        signIn ? (
          // Keyed: one chat's "opened" line must not stand under another chat's account.
          <SignInStrip key={view.sessionId} api={signIn} account={view.error.account} />
        ) : null}
      </>
    );
  }

  /** The top bar's toggle for a rail the window cannot dock: opens its drawer, or closes it. */
  function railToggle(side: "left" | "right") {
    return { open: drawer === side, onToggle: () => setDrawer(drawer === side ? null : side) };
  }

  const shellApi = shell ?? null;

  /** The settings pages App builds; the document pages are `SettingsView`'s own and arrive as
   * `null` here. */
  function settingsPage(): ReactNode {
    switch (nav.page) {
      case "appearance":
        return <AppearancePage store={shellStore} onPreview={setAppearancePreview} />;
      case "providers":
        return (
          <ProvidersPage
            store={shellStore}
            snapshot={shellSnapshot}
            onOpenUrl={viki.actions.openUrl}
            accounts={enabledAccounts}
            cliUpdatesApi={cliUpdatesApi}
          />
        );
      case "workspaces":
        return (
          <VaultPage
            api={shellApi}
            store={shellStore}
            snapshot={shellSnapshot}
            onCommand={onCommand}
          />
        );
      case "bots":
        return (
          <BotsPage
            key={activeVault?.workspace_id}
            launchApi={profileLaunchApi ?? null}
            agents={botAgents}
            onManageBots={() => showBot(null)}
            botsApi={botsAvailable ? (botsApi ?? null) : null}
            profileApi={profileApi ?? null}
            vaultId={activeVault?.kind === "vault" ? activeVault.workspace_id : null}
            folders={shellSnapshot.workspaces?.workspaces ?? []}
            autoIds={autoIds}
            vaultAuto={autoVault}
            onOpenVault={() => navigate({ view: "settings", page: "workspaces" })}
            onOpenProject={openProjectSettings}
            onOpenProfile={openBotSettings}
          />
        );
      case "persona":
        return (
          <PersonaPage
            api={vaultApi ?? null}
            vault={activeVault ?? null}
            assistantName={identity.assistantName}
            displayName={displayName}
            {...(personaNextLaunch !== undefined ? { nextLaunch: personaNextLaunch } : {})}
            {...(personaStarterPlan ? { starterPlan: personaStarterPlan } : {})}
            onDraft={(text) => restoreText(text)}
            onBack={() => navigate({ view: "chat" })}
            onRefreshVault={() => void shellStore.afterMutation(["capabilities", "workspaces"])}
          />
        );
      case "diagnostics":
        return (
          <DiagnosticsPage
            api={shellApi}
            snapshot={shellSnapshot}
            onNavigate={navigate}
            approvalsRead={{
              status: attention.status,
              readAt: attention.readAt,
              workspaceId: attention.workspaceId,
              attention: attention.items?.filter((item) => item.attention).length ?? null,
            }}
            updates={{
              auto: effectiveSettings?.["updates.check"] !== false,
              onAutoChange: async (value: boolean) => {
                await shellStore.patch({ "updates.check": value });
              },
              onCheckNow:
                shellSnapshot.capabilities?.features.updates === true
                  ? () => viki.actions.checkForUpdates()
                  : undefined,
            }}
          />
        );
      default:
        return null;
    }
  }

  function openSkills(): void {
    if (shellStore.getSnapshot().recovery || !nativeAssetsApi || !profileApi) return;
    navigate({ view: "capabilities" });
  }

  function openProfiles(): void {
    if (shellStore.getSnapshot().recovery || !profileApi) return;
    if (!botsAvailable) {
      if (view === "agents") {
        if (agentsSection !== "profiles" && !confirmLeaveUnsaved()) return;
      } else if (!navigate({ view: "agents" })) return;
      setAgentsSection("profiles");
      return;
    }
    if (view === "bots") {
      if (botsSection !== "profiles" && !confirmLeaveUnsaved()) return;
    } else if (!navigate({ view: "bots" })) return;
    setBotsSection("profiles");
  }

  /** The Connectors tab's "Change in Bot settings": Bot settings on the profile of the Bot
   * whose chat is in front, where its MCP switches are. */
  function openBotSettings(profileId: string): void {
    if (shellStore.getSnapshot().recovery || !profileApi) return;
    if (!navigate({ view: "bots" })) return;
    setBotsSection("profiles");
    setProfileFocus(profileId);
  }

  function openSidebarSession(sessionId: string): void {
    if (view === "chat" || navigate({ view: "chat" }, undefined, sidebarModalOrigin()))
      openSession(sessionId);
  }

  function sidebarModalOrigin(): HTMLElement | undefined {
    return drawer === "left"
      ? (document.querySelector<HTMLElement>('[data-region="left-drawer"][aria-modal="true"]') ??
          undefined)
      : undefined;
  }

  const botRoutineProps: Omit<BotRoutinesProps, "bot"> | undefined =
    routinesApi && routinesStore
      ? {
          api: routinesApi,
          snapshot: routinesSnapshot,
          sessions: appSnapshot.sessions,
          nowMs: now,
          ...(profileApi ? { profiles: profileApi } : {}),
          workspaces: shellSnapshot.workspaces?.workspaces ?? [],
          controls: routineControls,
          onSettings: async (changes) => {
            await shellStore.patch(changes);
          },
          onRequestPermission: async () => {
            await notifier.request();
          },
          onRefresh: routinesStore.refresh,
          onOpenSession: (sessionId) => {
            if (navigate({ view: "chat" })) openSession(sessionId, true);
          },
          onStop: (sessionId) => viki.actions.interrupt(sessionId),
        }
      : undefined;

  /** Every view but the chat. Each one focuses its own heading on entry — App focuses nothing,
   * because a parent effect runs after its children and would steal the focus the data view
   * just put on the panel the user asked for. The one heading App renders itself, the Vault
   * view without a vault, focuses through its own ref. */
  function renderBotProfiles(sections?: ReactNode): ReactNode {
    if (!profileApi) return null;
    return (
      <ProfilesView
        sections={sections}
        title={view === "bots" ? t("bots.config") : "Profiles"}
        api={profileApi}
        botSettings={view === "bots"}
        agents={view === "bots" ? botAgents : null}
        {...(view === "bots" &&
        activeVault?.kind === "vault" &&
        activeVault.workspace_id === activeWorkspaceId
          ? {
              roleAgents: ACCOUNT_AGENTS.filter(
                (agent) => CHAT_CAPABILITIES[agent].botMode !== null && agentReady(agent),
              ),
              onRole: (agent: AccountAgent, context: string) => {
                if (navigate({ view: "chat" })) restoreText(context, [], agent);
              },
            }
          : {})}
        accountPicking={accountPicking(shellStore, shellSnapshot)}
        defaultMode={shellSnapshot.settings?.effective["chat.default_mode"]}
        defaultModel={
          typeof shellSnapshot.settings?.effective["chat.default_model"] === "string"
            ? shellSnapshot.settings.effective["chat.default_model"]
            : null
        }
        {...(botsApi && botsAvailable
          ? {
              bots: botsApi,
              onOpenBot: (id: string) => {
                showBot(id);
              },
            }
          : {})}
        {...(profileLaunchApi ? { launchApi: profileLaunchApi } : {})}
        {...(shellSnapshot.workspaces && !shellSnapshot.workspaces.chat_only
          ? { workspaceId: shellSnapshot.workspaces.active_id }
          : {})}
        {...(shellSnapshot.workspaces ? { workspaces: shellSnapshot.workspaces.workspaces } : {})}
        {...(view === "bots"
          ? {
              mcpOff: botMcpOff,
              ...(inventoryApi ? { inventoryApi } : {}),
              ...(mcpServersApi ? { mcpServersApi } : {}),
              ...(botsApi && botsAvailable
                ? { onOpenBotChat: (id: string) => void openBotChatFromSettings(id) }
                : {}),
            }
          : {})}
        {...(profileFocus ? { initialSelectedId: profileFocus } : {})}
        onPrepared={(sessionId, preparedIdentity) => {
          // Recorded before the chat opens, so it renders bound from its first frame.
          handleProfileSession(sessionId, preparedIdentity);
          openSession(sessionId);
          navigate({ view: "chat" });
        }}
      />
    );
  }

  function renderRunningWork(): ReactNode {
    return (
      <RunningWork
        rows={runningRows}
        maxLiveSessions={maxLiveSessions}
        others={appSnapshot.others}
        inspect={profileLaunchApi?.inspect ?? inspectNever}
        nowMs={now}
        botProfileIdOf={(id) =>
          botSessions.get(id) ?? (botChat?.sessionId === id ? botChat.bot.profile_id : undefined)
        }
        onOpen={(sessionId) => {
          if (navigate({ view: "chat" })) openSession(sessionId);
        }}
        onStop={(sessionId) => viki.actions.interrupt(sessionId)}
        onClose={requestClose}
      />
    );
  }

  /** What `startTaskThreads` needs of this window: a prepared thread's Bot is known before its
   * first message. */
  function taskThreadDeps(launch: ProfileLaunchApi): TaskThreadDeps {
    return {
      launch,
      actions: viki.actions,
      editors,
      onPrepared: (preview) => {
        handleProfileSession(preview.session_id, preview.identity ?? null);
        markBotSession(preview.session_id, preview.profile_id);
      },
    };
  }

  /** Binds a task thread's session to `ref` as a task run (the `card-run` action,
   * `kind: "task"`) before its first message: a failure throws, so `startTaskThreads` sends
   * nothing. */
  async function bindTaskRun(bot: BotRow, ref: string, sessionId: string): Promise<void> {
    await botsApi?.cardRun?.(bot.bot_id, {
      session_id: sessionId,
      ref,
      kind: "task",
      thread_id: null,
      review_key: null,
    });
  }

  /** `wakeBot`'s busy branch: answers `failed` for a Bot outside the active workspace, read
   * live from the shell store, since `useCardAnswer` may call this from the last render of a
   * Kanban view a workspace switch unmounted. With no thread text, or while `botTaskRoom` cannot
   * read `bots.max_tasks`, answers `busy` exactly as before task threads existed. With room,
   * starts one task thread carrying `threadText` (`startTaskThreads`), binds it to `ref`
   * (`bindTaskRun`, before the message) and answers `thread` once it is sent, else `failed`; with no room, answers
   * `full`. Every Bot first asks the card line's Start for that thread
   * (`claimCodeCard`): a code card's task run is then claimed before the thread starts, under the
   * thread's own id, so it runs in the card's worktree and is never bound late; a card with a Bot
   * worktree link, or in another status, starts without a claim. Never selects or shows the thread. */
  async function wakeBusy(
    bot: BotRow,
    threadText: string | null,
    ref: string,
  ): Promise<WakeResult> {
    if (bot.workspace_id !== shellStore.getSnapshot().workspaces?.active_id) return "failed";
    if (threadText === null) return "busy";
    const room = botTaskRoom(bot);
    if (room === null) return "busy";
    if (room === 0) return "full";
    if (!profileLaunchApi) return "failed";
    const claim = await claimCodeCard(bot, ref);
    if (claim === "unapproved") return "unapproved";
    if (claim === "held") return "busy";
    if (claim === "failed") return "failed";
    const result = await startTaskThreads(
      {
        ...taskThreadDeps(profileLaunchApi),
        ...(claim === null ? { beforeSend: (id: string) => bindTaskRun(bot, ref, id) } : {}),
      },
      bot,
      [threadText],
      new AbortController().signal,
      claim === null ? undefined : [claim],
    );
    // A claimed code card's run is bound already; other cards bind before their first message.
    if (claim !== null && result.started.length === 0) {
      // The thread never opened, so the claim is given back as `startCardLine` does: no signal,
      // a lost call leaves it to end on its own.
      try {
        await cardLineApi?.unclaim(bot.workspace_id, { ref, session_id: claim });
      } catch {}
    }
    return result.started.length > 0 ? "thread" : "failed";
  }

  /** A busy wake's or a Resume's card, plain cards too: claims its task run through the card
   * line's Start for a fresh session id, which makes or reuses the card's worktree (a plain card
   * has none), and answers that id. A wake never grants first-start approval. A refusal of
   * `unapproved` leaves the saved answer on the card and offers Start in Needs you. Null when the
   * wake starts without a claim: no card-line client, or a Start the server refuses with
   * `not_code_card`, `several_projects`, `unknown_project`, `untrusted`, `not_found`, `card_changed` or
   * `vault_not_ordinary` (it refuses those before any write). `held` while another Bot works the
   * card; `failed` for any other refusal or a lost request. */
  async function claimCodeCard(
    bot: BotRow,
    ref: string,
  ): Promise<string | "held" | "failed" | "unapproved" | null> {
    if (!cardLineApi) return null;
    const sessionId = crypto.randomUUID();
    try {
      await cardLineApi.start(bot.workspace_id, {
        ref,
        bot_id: bot.bot_id,
        session_id: sessionId,
        wake: true,
      });
      waitForStart(bot.workspace_id, ref, false);
      return sessionId;
    } catch (error) {
      const code = error instanceof CardLineApiError ? error.code : "";
      if (code === "auto_unapproved") {
        waitForStart(bot.workspace_id, ref, true);
        return "unapproved";
      }
      if (
        [
          "not_code_card",
          "several_projects",
          "unknown_project",
          "untrusted",
          "not_found",
          "card_changed",
          "vault_not_ordinary",
        ].includes(code)
      )
        return null;
      return code === "card_held" ? "held" : "failed";
    }
  }

  /** Kanban's wake: one `turn.send` into the seat Bot's own chat, as if the owner typed
   * it, while that chat is idle: no reply runs and no background agent works. In a vault Kanban
   * saves to, this is the fixed wake, sent once `useCardAnswer`'s undo window runs out and never
   * for Approve; in any other vault, it is the answer message the owner read in full and chose
   * **Send message** for, Approve included. A busy chat falls to `wakeBusy` instead, which may
   * open a fresh task thread there; a send refused while the chat turned busy answers `busy`. A
   * send with no receipt may have reached the chat, so it answers `unknown`, busy or not, and
   * starts no thread. Never selects or shows
   * that chat or thread. Never steers a running reply: idle is checked before and after
   * `prepareTarget`, and the server also refuses a send mid-turn (SessionActor.send's
   * turn_running). */
  async function wakeBot(
    bot: BotRow,
    text: string,
    threadText: string | null,
    ref: string,
  ): Promise<WakeResult> {
    const stillHere = () => bot.workspace_id === shellStore.getSnapshot().workspaces?.active_id;
    if (!stillHere() || viki.store.getSnapshot().status !== "open" || bot.chat.archived || !botsApi)
      return "failed";
    const id = bot.chat_session_id;
    const idle = () => {
      const view = viki.store.getSnapshot().sessions[id];
      return !view || (presence(view) === "idle" && (view.background ?? 0) === 0);
    };
    if (!idle()) return wakeBusy(bot, threadText, ref);
    const tracked = Boolean(viki.store.getSnapshot().sessions[id]);
    if (!tracked && (newChatBlocked || liveIds.size >= maxLiveSessions)) return "failed";
    let answer: Awaited<ReturnType<BotsApi["chat"]>>;
    try {
      answer = await botsApi.chat(bot);
    } catch {
      return "failed";
    }
    const preview = answer.preview;
    if (
      !("session_id" in preview) ||
      !preview.launchable ||
      preview.session_id !== bot.chat_session_id ||
      answer.bot_id !== bot.bot_id ||
      !stillHere() ||
      preview.workspace_id !== bot.workspace_id ||
      preview.workspace_id !== activeVault?.workspace_id
    )
      return "failed";
    handleProfileSession(id, preview.identity ?? null);
    markBotSession(id, bot.profile_id);
    if (!tracked) viki.actions.openExistingSession(id);
    if ((await viki.actions.prepareTarget(id)) === null || !stillHere()) return "failed";
    if (!idle()) return wakeBusy(bot, threadText, ref);
    const outcome = await viki.actions.sendTurn(id, text);
    if (outcome === "applied") return "sent";
    if (outcome === "unknown") return "unknown";
    return idle() ? "failed" : "busy";
  }

  /** True while the Verifier runs in this vault: the card line runs in this vault and a Bot holds the seat. */
  const checksHere = (id: string) => lineScope?.workspaceId === id && verifierVaults.has(id);

  /** A stopped card's Resume: a fresh task thread of the run's own Bot (never
   * necessarily the card's current wakeTarget — the caller, KanbanView's `resumeItem`, already
   * resolved that), carrying the resume text unread (`plain` for a card with no project) and bound to `ref` the same
   * way `wakeBusy` binds a busy wake's task thread. Never `sent` or `busy`: with no task-thread
   * room it answers `full`; anything else that stops it short of a started thread answers
   * `failed`. Claims the card first (`claimCodeCard`) as `wakeBusy` does: a claimed run is
   * bound already and gets no late bind; `held` and `failed` answer `failed`, and a claim whose
   * thread never opened is given back. Never selects or shows the thread. */
  async function resumeCard(bot: BotRow, ref: string, plain: boolean): Promise<WakeResult> {
    if (bot.workspace_id !== shellStore.getSnapshot().workspaces?.active_id) return "failed";
    const seated = checksHere(bot.workspace_id);
    const text = (plain ? resumePlainThreadMessage : resumeThreadMessage)(ref, seated);
    if (text === null) return "failed";
    const room = botTaskRoom(bot);
    if (room === null) return "failed";
    if (room === 0) return "full";
    if (!profileLaunchApi) return "failed";
    const claim = await claimCodeCard(bot, ref);
    if (claim === "held" || claim === "failed" || claim === "unapproved") return "failed";
    const result = await startTaskThreads(
      {
        ...taskThreadDeps(profileLaunchApi),
        ...(claim === null ? { beforeSend: (id: string) => bindTaskRun(bot, ref, id) } : {}),
      },
      bot,
      [text],
      new AbortController().signal,
      claim === null ? undefined : [claim],
    );
    if (claim !== null && result.started.length === 0) {
      // The thread never opened: give the claim back, as `wakeBusy` does.
      try {
        await cardLineApi?.unclaim(bot.workspace_id, { ref, session_id: claim });
      } catch {}
    }
    return result.started.length > 0 ? "thread" : "failed";
  }

  /** The Verifier launcher's one start (`CardCheckRunner`): claims a check or fix run
   * for `action.bot` under a fresh session id (`card-run`, no thread, the action's review key),
   * then starts that task thread with the check or fix message under the same id, so the
   * server's claim decides before anything starts. Answers `failed` for a Bot outside the active
   * workspace (read live, as `wakeBusy` does), a refused message or no claim client; `busy` while
   * sessions cannot start, with no task-thread room (or `bots.max_tasks` unreadable), or when the
   * claim fails in any way but a refusal (`card_held`, a Bot whose profile can't start a chat, an
   * aborted or lost request, a timeout, a server error), since a lost claim that did land is refused on a later try; `refused` only for
   * the refusals `checked`, `capped`, `invalid_input`, `not_found` and `main_chat`. An
   * `unapproved` answer waits for Start and lets the same handoff be checked afterwards.
   * A claim answers `started` once the thread is sent, else `failed`. An `ungranted` refusal (a code card whose
   * project is untrusted or removed) answers `busy`, so a retry goes through once the project is
   * trusted again, and puts its words under the card on Kanban; a later claim of that card clears
   * them. Never selects or shows the thread. */
  async function launchCardCheck(
    action: CheckAction,
    signal: AbortSignal,
  ): Promise<CheckLaunchResult> {
    const { ref, kind } = action;
    let { bot } = action;
    if (bot.workspace_id !== shellStore.getSnapshot().workspaces?.active_id) return "failed";
    const text = kind === "check" ? checkThreadMessage(ref) : fixThreadMessage(ref);
    if (text === null) return "failed";
    const room = botTaskRoom(bot);
    if (sessionsBlocked || room === null || room === 0) return "busy";
    if (!botsApi?.cardRun || !profileLaunchApi) return "failed";
    try {
      // The runner's list can be older than a repair of the profile, whose old revision no
      // longer opens a chat.
      const read = await botsApi.get(bot.bot_id, signal);
      if (read.bot.bot_id === bot.bot_id) bot = read.bot;
    } catch {
      return "busy";
    }
    const sessionId = crypto.randomUUID();
    const noteKey = JSON.stringify([bot.workspace_id, ref]);
    const putCheckNote = (words: string | null) =>
      setCheckNotes((notes) => {
        if (words === null ? !notes.has(noteKey) : notes.get(noteKey) === words) return notes;
        const next = new Map(notes);
        if (words === null) next.delete(noteKey);
        else next.set(noteKey, words);
        return next;
      });
    try {
      await botsApi.cardRun(
        bot.bot_id,
        { session_id: sessionId, ref, kind, thread_id: null, review_key: action.reviewKey },
        signal,
      );
    } catch (error) {
      if (error instanceof BotsApiError && error.code === "ungranted") {
        putCheckNote(t("kanban.check.ungranted"));
        return "busy";
      }
      if (error instanceof BotsApiError && error.code === "auto_unapproved") {
        putCheckNote(null);
        waitForStart(bot.workspace_id, ref, true);
        return "unapproved";
      }
      const refused =
        error instanceof BotsApiError &&
        ["checked", "capped", "invalid_input", "not_found", "main_chat"].includes(error.code);
      return refused ? "refused" : "busy";
    }
    putCheckNote(null);
    waitForStart(bot.workspace_id, ref, false);
    try {
      const result = await startTaskThreads(taskThreadDeps(profileLaunchApi), bot, [text], signal, [
        sessionId,
      ]);
      if (result.started.length > 0) return "started";
    } catch {}
    // Give back the claim even when the runner has already cancelled its signal.
    try {
      await cardLineApi?.unclaim(bot.workspace_id, { ref, session_id: sessionId });
    } catch {}
    return "failed";
  }

  /** The Projects row of card `ref`'s worktree in vault `vaultId` that is a Bot copy made for that
   * card (`facts.card`), or null. */
  function cardCopyRow(vaultId: string, ref: string): ProjectRow | null {
    return (
      projectGroups
        .flatMap((group) => group.rows)
        .find(
          (row) =>
            row.card?.vault_id === vaultId &&
            row.card.ref === ref &&
            row.facts.card === true &&
            row.worktreeId !== null,
        ) ?? null
    );
  }

  function copyFacts(row: ProjectRow): CardCopyFacts {
    const pr = row.facts.pr;
    const pull = pr?.read === "ok" ? pr.pull : null;
    return {
      openPr: pull?.state === "open",
      merged: pull?.state === "merged",
      ...(pull?.state === "merged" ? { mergedHead: pull.headOid } : {}),
      ...(pr?.read === "ok" ? {} : { unread: true }),
      lands: landingIds.has(row.workspaceId),
    };
  }

  /** Card `ref`'s copy as Kanban and Bot Home show it, or null when it has none. */
  function shownCardCopy(vaultId: string, ref: string): CardCopyFacts | null {
    const row = cardCopyRow(vaultId, ref);
    return row === null ? null : copyFacts(row);
  }

  /** The runner's view of card `ref`'s copy in the active vault, for an automatic publish: null
   * while there is no copy or its pull request read is not `ok` (so a closed or open pull request
   * is never judged from an unread state), else the copy's project and what its pull request is. */
  function cardCopyOf(ref: string): CardCopyState | null {
    const row = lineScope ? cardCopyRow(lineScope.workspaceId, ref) : null;
    const pr = row?.facts.pr;
    if (row === null || pr?.read !== "ok") return null;
    const state = pr.pull?.state;
    return {
      workspaceId: row.workspaceId,
      openPr: state === "open",
      merged: state === "merged",
      closed: state === "closed",
    };
  }

  /** What App knows of a card copy may be stale after a card-line write: read the roots again,
   * and the git health and pull requests of the copy's project. */
  function refreshCardProjects(workspaceId: string | null): void {
    if (rootsApi) void refreshRoots(rootsApi).catch(() => {});
    if (workspaceId === null) return;
    projectsStore?.gitChanged(workspaceId);
    projectsStore?.prChanged(workspaceId);
  }

  /** Kanban's Start on a card, also a stopped card's Resume when Start takes it: claims the task run on
   * the server for a fresh session id (which makes or reuses the card's worktree), then starts the
   * owner Bot's task thread under exactly that id, as `launchCardCheck` does for a check. The claim
   * is the run's binding, so nothing binds it again. Rejects with the client's refusal for
   * KanbanView to word; a thread that does not start gives the claim back (`unclaim`) and rejects
   * with `launch_blocked` when the Bot's profile preview was not launchable, else `unavailable`.
   * Never selects or shows the thread. With `auto` (the start runner's automatic start), the
   * claim carries `auto: true` under the given session id, plus `start_key` when the action has
   * one (a hand-off, where the session id is the keyed one); a todo card's first message follows
   * `auto.message` (`first`, `handoff` or `wait_over`). With `auto.retry` (the heal runner's one
   * retry of a stopped card) the claim adds `retry: true` and the message is the resume text
   * whatever the card's status (`resumePlainThreadMessage` for a plain card). A thread that does
   * not start rejects with `no_thread`. `wake` marks the owner's answer rather than their Start:
   * the server then refuses a card that never had its first Start, which waits for it here. */
  async function startCardLine(
    vaultId: string,
    card: KanbanCard,
    botId: string,
    auto?: {
      sessionId: string;
      signal: AbortSignal;
      startKey: string | null;
      message: StartMessage;
      retry?: true;
    },
    wake?: true,
  ): Promise<void> {
    if (!cardLineApi || !botsApi || !profileLaunchApi) throw new CardLineApiError("unavailable");
    const { bot } = await botsApi.get(botId);
    if (
      bot.bot_id !== botId ||
      bot.workspace_id !== vaultId ||
      bot.workspace_id !== shellStore.getSnapshot().workspaces?.active_id
    )
      throw new CardLineApiError("unavailable");
    // A todo card is picked up fresh; a working one was stopped mid-run and continues.
    const seated = checksHere(vaultId);
    const plain = card.project === undefined;
    const text = auto?.retry
      ? (plain ? resumePlainThreadMessage : resumeThreadMessage)(card.ref, seated)
      : card.status === "todo"
        ? auto?.message === "handoff"
          ? handoffThreadMessage(card.ref, seated, plain)
          : auto?.message === "wait_over"
            ? waitOverThreadMessage(card.ref, seated, plain)
            : (plain ? startPlainThreadMessage : startThreadMessage)(card.ref, seated)
        : (plain ? resumePlainThreadMessage : resumeThreadMessage)(card.ref, seated);
    const room = botTaskRoom(bot);
    if (text === null || sessionsBlocked || room === null)
      throw new CardLineApiError("unavailable");
    if (room === 0) throw new CardLineApiError("tasks_full");
    const sessionId = auto?.sessionId ?? crypto.randomUUID();
    try {
      await cardLineApi.start(
        vaultId,
        {
          ref: card.ref,
          bot_id: botId,
          session_id: sessionId,
          ...(wake ? { wake } : {}),
          ...(auto ? { auto: true } : {}),
          ...(auto?.startKey ? { start_key: auto.startKey } : {}),
          ...(auto?.retry ? { retry: true as const } : {}),
        },
        auto?.signal,
      );
    } catch (error) {
      if (wake && error instanceof CardLineApiError && error.code === "auto_unapproved")
        waitForStart(vaultId, card.ref, true);
      throw error;
    }
    waitForStart(vaultId, card.ref, false);
    const result = await startTaskThreads(
      taskThreadDeps(profileLaunchApi),
      bot,
      [text],
      auto?.signal ?? new AbortController().signal,
      [sessionId],
    );
    if (result.started.length === 0) {
      // The chat never opened, so the claim is given back at once and the card doesn't count as
      // started. No signal (a cancelled runner still gives it back); a lost call or a client
      // without the route leaves the claim to end on its own, as before.
      try {
        await cardLineApi.unclaim(vaultId, { ref: card.ref, session_id: sessionId });
      } catch {}
      throw new CardLineApiError(
        auto ? "no_thread" : result.failed === "launch_blocked" ? "launch_blocked" : "unavailable",
      );
    }
  }

  /** Asks the server's dry run which of these cards still wait for the owner's first Start. It
   * writes nothing and starts nothing. */
  async function checkFirstStarts(cards: CardCheckItem[]): Promise<void> {
    const vaultId = lineScope?.workspaceId;
    if (!cardLineApi || !vaultId) return;
    const before = cards.map((card) => clearsOf(vaultId, card.ref));
    const answer = await cardLineApi.check(vaultId, cards);
    for (const [slot, { ref }] of cards.entries()) {
      const missing = firstStartMissing(answer[slot]);
      if (missing !== null && clearsOf(vaultId, ref) === before[slot])
        waitForStart(vaultId, ref, missing);
    }
  }

  /** The start runner's one start (`CardStartRunner`): `startCardLine` with `auto: true`
   * under the runner's session id, so a retry after `busy` replays the same claim. `busy` for the
   * refusals that clear by themselves or once the owner frees worktrees (`card_held`,
   * `card_busy`, `tasks_full`, `overloaded`, `card_cleaning`, `vault_unavailable`, `limit`, `folder_busy`), the four
   * launch codes (`provider_unavailable`, `models_unread`, `model_unlisted`, `launch_blocked`:
   * the Bot's profile can't start a chat now, and fixing it lets the card start by itself), blocked
   * sessions or no task-thread room (`unavailable` from the shared body) and a lost request (any
   * error that is not the client's own); `held` for `auto_held` and `auto_full`, which every card
   * would get, so the runner stops that pass; `refused` for every other refusal code (`card_seat`
   * and `auto_budget` among them: the card then waits for the owner's Start); `failed` when the
   * claim landed but no thread started; else `started`. The action's `startKey` and `message` go
   * to `startCardLine`, so a hand-off start is sent under its start key and its hand-off text. */
  async function launchCardStart(
    action: StartAction,
    signal: AbortSignal,
    sessionId: string,
  ): Promise<StartLaunchResult> {
    try {
      await startCardLine(action.bot.workspace_id, action.card, action.bot.bot_id, {
        sessionId,
        signal,
        startKey: action.startKey,
        message: action.message,
      });
      return "started";
    } catch (error) {
      if (!(error instanceof CardLineApiError)) return "busy";
      if (error.code === "auto_unapproved") waitForStart(action.bot.workspace_id, action.ref, true);
      if (error.code === "no_thread") return "failed";
      if (error.code === "auto_held" || error.code === "auto_full") return "held";
      return CARD_START_WAITS.includes(error.code) ? "busy" : "refused";
    }
  }

  /** The heal runner's one retry (`CardHealRunner`): `startCardLine` with `auto: true`, the retry
   * key as the start key and `retry: true`, under the key's own session id, so a retry after
   * `busy` replays the same claim. The answers are `healAnswer`'s. */
  async function launchCardRetry(
    action: RetryAction,
    signal: AbortSignal,
    sessionId: string,
  ): Promise<HealLaunchResult> {
    try {
      await startCardLine(action.bot.workspace_id, action.card, action.bot.bot_id, {
        sessionId,
        signal,
        startKey: action.key,
        message: "first",
        retry: true,
      });
      return "started";
    } catch (error) {
      if (error instanceof CardLineApiError && error.code === "auto_unapproved")
        waitForStart(action.bot.workspace_id, action.ref, true);
      return healAnswer(error);
    }
  }

  /** The heal runner's one Ops delivery (`CardHealRunner`): claims the Ops Bot's keyed task run
   * through the card line's Ops route (`cardLineApi.ops`, under the key's own session id), then
   * starts that Bot's task thread under the same id with the trouble's message
   * (`opsThreadMessage`). Everything the thread needs is checked before the claim, as
   * `startCardLine` does; a thread that does not start gives the claim back (`unclaim`, no
   * signal) and answers `failed`. The answers are `healAnswer`'s. */
  async function launchCardOps(
    action: OpsAction,
    signal: AbortSignal,
    sessionId: string,
  ): Promise<HealLaunchResult> {
    try {
      if (!cardLineApi || !botsApi || !profileLaunchApi) throw new CardLineApiError("unavailable");
      const vaultId = action.bot.workspace_id;
      const { bot } = await botsApi.get(action.bot.bot_id);
      if (
        bot.bot_id !== action.bot.bot_id ||
        bot.workspace_id !== vaultId ||
        bot.workspace_id !== shellStore.getSnapshot().workspaces?.active_id
      )
        throw new CardLineApiError("unavailable");
      const text = opsThreadMessage(action.ref, action.trouble);
      const room = botTaskRoom(bot);
      if (text === null || sessionsBlocked || room === null)
        throw new CardLineApiError("unavailable");
      if (room === 0) throw new CardLineApiError("tasks_full");
      await cardLineApi.ops(
        vaultId,
        { ref: action.ref, bot_id: bot.bot_id, session_id: sessionId, ops_key: action.key },
        signal,
      );
      const result = await startTaskThreads(taskThreadDeps(profileLaunchApi), bot, [text], signal, [
        sessionId,
      ]);
      if (result.started.length === 0) {
        // The thread never opened: the claim goes back at once, with no signal (a cancelled runner
        // still gives it back); a lost call leaves it to end on its own.
        try {
          await cardLineApi.unclaim(vaultId, { ref: action.ref, session_id: sessionId });
        } catch {}
        throw new CardLineApiError("no_thread");
      }
      return "started";
    } catch (error) {
      if (error instanceof CardLineApiError && error.code === "auto_unapproved")
        waitForStart(action.bot.workspace_id, action.ref, true);
      return healAnswer(error);
    }
  }

  /** Publish's one fresh read: the card copy's health read now, giving exactly what the
   * confirm shows and the server pins: the branch and HEAD checked out in the copy, the base
   * branch it is compared with (`baseBranch` of the read's base, as the worktree page's Publish
   * names it), the folder's policy revision and root as the worktree page's pull request actions
   * send them, and the card's title. */
  async function readCardPublish(vaultId: string, card: KanbanCard): Promise<CardPublishValues> {
    const row = cardCopyRow(vaultId, card.ref);
    if (row === null || row.worktreeId === null) throw new CardLineApiError("not_card_worktree");
    const worktreeId = row.worktreeId;
    const folder = codeFolders.find((item) => item.workspace_id === row.workspaceId);
    const rootPhysicalId = folder?.root_physical_id;
    if (!syncApi || !folder || rootPhysicalId === undefined)
      throw new CardLineApiError("unavailable");
    const health = await syncApi.health(row.workspaceId, worktreeId);
    const tree = health.worktrees.find((item) => item.worktree_id === worktreeId);
    if (!tree || "error" in tree || tree.branch === null || health.base === null)
      throw new CardLineApiError("unavailable");
    // The server refuses such a base, so the confirm never opens for it.
    if (health.base.remote === null || health.base.oid === null)
      throw new CardLineApiError("no_base");
    return {
      worktree_id: worktreeId,
      policy_revision: folder.policy_revision,
      root_physical_id: rootPhysicalId,
      branch: tree.branch,
      base: baseBranch(health.base),
      head_oid: tree.head_oid,
      title: card.title,
    };
  }

  /** Sends the confirmed values as read, then reads Projects and Kanban again. With `auto` (the
   * Verifier launcher's automatic publish) the body carries `auto: true` under the runner's signal. */
  async function publishCard(
    vaultId: string,
    card: KanbanCard,
    values: CardPublishValues,
    auto?: { signal: AbortSignal },
  ): Promise<CardPublishJson> {
    if (!cardLineApi) throw new CardLineApiError("unavailable");
    const published = await cardLineApi.publish(
      vaultId,
      { ref: card.ref, ...values, ...(auto ? { auto: true as const } : {}) },
      auto?.signal,
    );
    refreshCardProjects(cardCopyRow(vaultId, card.ref)?.workspaceId ?? null);
    setKanbanBump((count) => count + 1);
    return published;
  }

  /** The Verifier launcher's one publish (`CardCheckRunner`): the card copy's health read now
   * (`readCardPublish`) after a fetch of the project's base (`offline` is `busy`), sent with
   * `auto: true`, then Projects and Kanban read again. Only the
   * active vault's cards. `held` for `auto_held`, which every card would get, so the runner stops
   * that pass; `busy` for the answers that clear by themselves (`card_busy`, `pr_busy`,
   * `overloaded`, `unavailable`, `push_unknown`) and for any error that is not the client's own
   * (a lost or aborted request, a failed health read); `refused` for every other refusal. */
  async function launchCardPublish(
    action: PublishAction,
    signal: AbortSignal,
  ): Promise<PublishLaunchResult> {
    const vaultId = shellStore.getSnapshot().workspaces?.active_id;
    if (!vaultId || vaultId !== lineScope?.workspaceId) return "busy";
    try {
      // The server refuses an automatic publish when the base moved on the remote since the last
      // fetch, so the base is fetched right before; offline publishes nothing.
      const workspaceId = cardCopyRow(vaultId, action.card.ref)?.workspaceId;
      const folder = codeFolders.find((item) => item.workspace_id === workspaceId);
      if (!syncApi || !workspaceId || !folder || folder.root_physical_id === undefined)
        return "busy";
      const fetched = await syncApi.fetch(
        workspaceId,
        { policy_revision: folder.policy_revision, root_physical_id: folder.root_physical_id },
        signal,
      );
      if (fetched.outcome === "offline") return "busy";
      const values = await readCardPublish(vaultId, action.card);
      await publishCard(vaultId, action.card, values, { signal });
      return "started";
    } catch (error) {
      if (!(error instanceof CardLineApiError)) return "busy";
      if (error.code === "auto_held") return "held";
      const waits = ["card_busy", "pr_busy", "overloaded", "unavailable", "push_unknown"];
      return waits.includes(error.code) ? "busy" : "refused";
    }
  }

  /** Approve or Cancel card passed its undo window: let the card's worktree go. */
  async function releaseCard(vaultId: string, card: Pick<KanbanCard, "ref">): Promise<void> {
    if (!cardLineApi) return;
    const workspaceId = cardCopyRow(vaultId, card.ref)?.workspaceId ?? null;
    await cardLineApi.release(vaultId, { ref: card.ref });
    refreshCardProjects(workspaceId);
  }

  /** The worktree page's Merge of a card copy went through (`onCardMerged`): the card's file is
   * written done with `mergedCard`, only from `review` and against the sha just read, then the
   * card's worktree is let go, best effort (a merge with no cleanup left the copy bound). True only
   * when the card file was written; false for any refusal or failure (also when `worktreeId` is not
   * the card's Bot copy, matched through `cardCopyRow`); null when the card was not
   * in review (nothing to finish). Never throws. */
  async function finishMergedCard(
    card: { vault_id: string; ref: string },
    number: number,
    worktreeId: string,
  ): Promise<boolean | null> {
    try {
      if (
        !vaultApi ||
        !writeScope ||
        cardCopyRow(card.vault_id, card.ref)?.worktreeId !== worktreeId ||
        card.vault_id !== writeScope.workspaceId ||
        card.vault_id !== shellStore.getSnapshot().workspaces?.active_id
      )
        return false;
      const read = readCard(await vaultApi.note(card.vault_id, card.ref));
      if (read === null) return false;
      const finished = mergedCard(read.source, number, cardDate(Date.now()));
      if (finished === null) return null;
      try {
        const outcome = await vaultApi.saveNote(
          writeScope.workspaceId,
          writeScope.policyRevision,
          writeScope.rootPhysicalId,
          card.ref,
          finished,
          read.sha256,
        );
        if (outcome.status !== "saved") return false;
      } catch {
        // A save whose answer was lost may still have written the card.
        const written = { api: vaultApi, workspaceId: writeScope.workspaceId };
        if (!(await holds(written, card.ref, finished))) return false;
      }
    } catch {
      return false;
    }
    setKanbanBump((count) => count + 1);
    try {
      await releaseCard(card.vault_id, card);
    } catch {
      // The worktree stays until the owner lets it go.
    }
    return true;
  }

  /** A card copy's Open card: Kanban, where the card's Publish lives. A card of another vault
   * says so instead. */
  function openKanbanCard(card: { vault_id: string; ref: string }): void {
    if (card.vault_id !== activeVault?.workspace_id) {
      noteAboutProject({ text: t("kanban.open_card.other_vault"), alert: false });
      return;
    }
    navigate({ view: "kanban" });
  }

  /** Every card-line prop KanbanView takes, for vault `vaultId`; typed `Required` so a prop left
   * out fails the typecheck instead of going quietly dead. */
  function cardLineProps(
    vaultId: string,
    api: CardLineApi,
  ): Required<
    Pick<
      KanbanViewProps,
      | "onStartCard"
      | "onCheckStarts"
      | "autoIds"
      | "autoVault"
      | "cardCopy"
      | "readPublish"
      | "onPublishCard"
      | "onPublishRefresh"
      | "onReleaseCard"
      | "onLetItLand"
    >
  > {
    return {
      onStartCard: (card, botId, wake) => startCardLine(vaultId, card, botId, undefined, wake),
      // `async`, so a client without `check` rejects (KanbanView shows nothing) instead of throwing.
      onCheckStarts: async (cards) => api.check(vaultId, cards),
      autoIds,
      autoVault: vaultAutoOn(shellSnapshot, vaultId),
      cardCopy: (ref) => shownCardCopy(vaultId, ref),
      readPublish: (card) => readCardPublish(vaultId, card),
      onPublishCard: (card, values) => publishCard(vaultId, card, values),
      onPublishRefresh: () => {
        // No card here: read every project's health and pull requests, and Kanban.
        refreshCardProjects(null);
        for (const group of projectGroups) {
          projectsStore?.gitChanged(group.workspaceId);
          projectsStore?.prChanged(group.workspaceId);
        }
        setKanbanBump((count) => count + 1);
      },
      onReleaseCard: (card) => releaseCard(vaultId, card),
      onLetItLand: async (hold) => {
        if (!api.letItLand) throw new CardLineApiError("unavailable");
        await api.letItLand(vaultId, hold);
        setKanbanBump((count) => count + 1);
      },
    };
  }

  /** What App puts under a Kanban card: the check launcher's refusal words, then the chips. */
  function cardExtras(vaultId: string, ref: string): ReactNode {
    const note = checkNotes.get(JSON.stringify([vaultId, ref]));
    const chips = projectsOn ? cardChips(vaultId, ref) : null;
    if (!note && chips === null) return null;
    return (
      <>
        {note ? (
          <p className="kanban-card-note" role="status">
            {note}
          </p>
        ) : null}
        {chips}
      </>
    );
  }

  /** What a thread's pane takes besides what names the thread: the store, its snapshot, the vault,
   * the send right, and how a Bot's turns and open questions draw. */
  function threadSurface() {
    return {
      store: botThreads,
      snapshot: botThreadSnapshot,
      choices: railBotRows && teamVaultId ? threadMembers(railBotRows, teamVaultId) : undefined,
      // Passed as the app holds it: `undefined` is "not read yet", which the pane must not read as
      // "no vault" (`null`).
      workspaceId: teamVaultId,
      canStart: typeof teamVaultId === "string",
      canSend: !newChatBlocked && appSnapshot.status === "open",
      sendBlockedReason:
        appSnapshot.status === "open" ? readinessSentence() : t("bots.thread.disconnected"),
      sessions: appSnapshot.sessions,
      assets,
      activityOf: (id: string | null) => activityFor(id ? appSnapshot.sessions[id] : undefined),
      onOpenSession: (id: string) => {
        if (navigate({ view: "chat" })) openSession(id, true);
      },
      renderTurn: (turn: Turn, sessionId: string) => (
        <IdentityContext.Provider value={identityFor(sessionId)}>
          <Reply turn={displayThreadTurn(turn)} onOpenUrl={viki.actions.openUrl} />
        </IdentityContext.Provider>
      ),
      renderCards: (session: SessionView) =>
        session.cards.map((card) => renderCard(card, session.sessionId, session)),
    };
  }

  /** A worktree's page holds typed text (a commit message, a new check) that goes with it. */
  function mayLeaveWorktreePage(next: ProjectsSelection | null): boolean {
    if (projectsSelection?.kind !== "worktree") return true;
    if (next?.kind === "worktree" && next.worktreeId === projectsSelection.worktreeId) return true;
    return confirmLeaveUnsaved();
  }

  /** Going to `selection` in Projects, from elsewhere or from another of its pages. */
  function mayShowProjects(selection: ProjectsSelection | null, origin?: HTMLElement): boolean {
    return view === "projects"
      ? mayLeaveWorktreePage(selection)
      : navigate({ view: "projects" }, undefined, origin);
  }

  /** Shows a Projects page (null: the tree alone), going to Projects first when elsewhere. */
  function openProjectsPage(selection: ProjectsSelection | null, origin?: HTMLElement): void {
    if (!mayShowProjects(selection, origin)) return;
    setDrawer(null);
    setProjectsNote(null);
    setProjectLanding(null);
    setProjectsSelection(selection);
  }

  /** Trust this project (and a gone project's Remove from list): the project's page, on its
   * Settings tab, with focus on the trust button once the panel shows it. */
  function openProjectTrust(workspaceId: string): void {
    if (!mayShowProjects({ kind: "project", workspaceId })) return;
    setProjectsNote(null);
    setProjectsSelection({ kind: "project", workspaceId });
    setProjectLanding((landing) => ({
      workspaceId,
      serial: (landing?.serial ?? 0) + 1,
      focus: true,
    }));
  }

  /** A project's page on its Settings tab, without moving focus to the trust button. */
  function openProjectSettings(workspaceId: string): void {
    if (!mayShowProjects({ kind: "project", workspaceId })) return;
    setProjectsNote(null);
    setProjectsSelection({ kind: "project", workspaceId });
    setProjectLanding((landing) => ({
      workspaceId,
      serial: (landing?.serial ?? 0) + 1,
      focus: false,
    }));
  }

  function openChatFromProjects(sessionId: string): void {
    if (navigate({ view: "chat" })) openSession(sessionId, true);
  }

  /** A row's chat: the one a card waits in, the one a reply runs in, else the first one there; a
   * worktree with none gets a new chat. */
  function openRowChat(row: ProjectRow): void {
    const id =
      row.facts.chats.waitingId ??
      row.facts.chats.runningId ??
      (row.worktreeId ? chatsInWorktreeRef.current(row.worktreeId)[0]?.session_id : undefined);
    if (id) openChatFromProjects(id);
    else if (row.worktreeId) void startChatInWorktree(row.workspaceId, row.worktreeId);
  }

  /** Words about a project's row: above Projects while it is open, else under the chat list, since
   * the Work tab beside a chat presses the same buttons. */
  function noteAboutProject(note: { text: string; alert: boolean }): void {
    if (currentNavigation.current.view === "projects") setProjectsNote(note);
    else setSessionActionNote(note.text);
  }

  /** New chat and Start chat on a worktree. A refused start says why; a press while a start is
   * under way is ignored. */
  async function startChatInWorktree(workspaceId: string, worktreeId: string): Promise<void> {
    if (sessionStart.current.pending) return;
    setProjectsNote(null);
    setSessionActionNote("");
    const code = await startSessionInRef.current({
      workspace_id: workspaceId,
      worktree_id: worktreeId,
    });
    if (code !== null) noteAboutProject({ text: refusalText(code), alert: true });
  }

  function finishWorktree(worktreeId: string): void {
    const row = projectRowOf(worktreeId);
    setCleanUp({
      worktreeId,
      name: row?.name || row?.branch || t("projects.table.worktree"),
      branch: row?.branch ?? null,
    });
  }

  /** The open page of a worktree that is gone gives way to its project's page. A user who
   * already moved to another page stays there. */
  function leaveWorktreePage(worktreeId: string): void {
    setProjectsSelection((open) =>
      open?.kind === "worktree" && open.worktreeId === worktreeId
        ? { kind: "project", workspaceId: open.workspaceId }
        : open,
    );
  }

  /** The outcome of removing a worktree. A user who left Projects meanwhile still hears that the
   * worktree is not gone; a removal that went as asked needs no words elsewhere. */
  function noteRemoval(note: { text: string; alert: boolean }): void {
    if (note.alert || currentNavigation.current.view === "projects") noteAboutProject(note);
  }

  /** Clean up and Remove from list: `done` removes merged work, else archives it; a kept reason
   * or a refusal is said in words (`noteRemoval`). */
  async function runFinishWorktree(worktreeId: string): Promise<void> {
    if (!rootsApi?.done) return;
    setProjectsNote(null);
    setSessionActionNote("");
    let note: { text: string; alert: boolean };
    try {
      const decision = await rootsApi.done(worktreeId);
      note =
        decision.action === "keep"
          ? { text: keptReasonText(decision), alert: true }
          : { text: doneText(decision), alert: false };
      if (decision.action !== "keep") leaveWorktreePage(worktreeId);
    } catch (error) {
      note = { text: doneRefusalText(error), alert: true };
    }
    noteRemoval(note);
    void refreshRoots(rootsApi).catch(() => {});
  }

  /** A main button the Projects tree or the Work tab pressed (all but a failed create's Retry). */
  function projectAction(action: PrimaryAction, { workspaceId, row }: ProjectActionTarget): void {
    switch (action.kind) {
      case "trust":
        openProjectTrust(workspaceId);
        return;
      case "remove_from_list":
      case "clean_up":
        // A project whose folder is gone leaves the list from its page's Settings tab.
        if (!row?.worktreeId) openProjectTrust(workspaceId);
        // A folder that is gone has nothing to delete; Clean up asks first.
        else if (action.kind === "remove_from_list") void runFinishWorktree(row.worktreeId);
        else finishWorktree(row.worktreeId);
        return;
      case "answer_in_chat":
      case "open_chat":
      case "commit_in_chat":
      case "start_chat":
        if (row) openRowChat(row);
        return;
      case "commit":
      case "integrate":
      case "fix_conflicts":
      case "update_from_base":
      case "sync":
      case "pull":
      case "push":
      case "publish":
      case "open_draft":
      case "mark_ready":
      case "merge":
      case "send_failures":
      case "send_review":
      case "remove_worktree":
        if (row?.worktreeId)
          openProjectsPage({ kind: "worktree", workspaceId, worktreeId: row.worktreeId });
        return;
      // A card copy publishes from its Kanban card.
      case "open_card":
        if (row?.card) openKanbanCard(row.card);
        return;
      case "waiting_checks":
      case "waiting_review":
        // Words only: nothing to run until GitHub answers.
        return;
      case "retry":
        // The Projects view answers a failed creation's Retry itself (`ProjectsView`'s `act`), so
        // the chat opens with its first message; no other surface lists a creation.
        return;
      case "none":
        return;
    }
  }

  /** Remove worktree…'s confirmed removal: the folder goes, its branch stays. */
  async function removeWorktree(worktree: WorktreeJson): Promise<void> {
    setRemoving(null);
    const folder = codeFolders.find((row) => row.workspace_id === worktree.workspace_id);
    if (!rootsApi || !folder?.root_physical_id) return;
    setSessionActionNote("");
    let note: { text: string; alert: boolean };
    let removed = false;
    try {
      const removal = await rootsApi.remove(worktree.worktree_id, {
        policy_revision: folder.policy_revision,
        root_physical_id: folder.root_physical_id,
      });
      noteWorktree(removal.worktree);
      removed = removal.outcome === "removed";
      note = { text: outcomeWords(worktree, removal), alert: !removed };
    } catch (error) {
      note = {
        text:
          error instanceof RootsApiError ? refusalText(error.code) : t("projects.done.no_answer"),
        alert: true,
      };
      // Without an answer the worktree may be gone already; the list says what is there.
      if (!(error instanceof RootsApiError)) void refreshRoots(rootsApi).catch(() => {});
    }
    noteRemoval(note);
    if (removed) leaveWorktreePage(worktree.worktree_id);
  }

  /** A worktree New worktree made: its chat opens, or, when the chat cannot start, Projects keeps
   * the first message and, if the user is still there, says why. */
  async function openCreatedWorktree(
    made: WorktreeJson,
    firstMessage: string | undefined,
  ): Promise<void> {
    const code = await startSessionInRef.current(
      { workspace_id: made.workspace_id, worktree_id: made.worktree_id },
      firstMessage,
      true,
    );
    if (code === null) return;
    if (firstMessage) keepFirstMessage(firstMessage);
    if (currentNavigation.current.view !== "projects") return;
    setProjectsNote({
      text: tf("projects.created.chat_failed", {
        name: made.name || made.branch,
        reason: refusalText(code),
      }),
      alert: true,
    });
  }

  /** Fix conflicts in chat: the draft goes into the worktree's chat, or a new chat there, unsent;
   * when it cannot, the note above the view says why. */
  async function fixConflictsInChat(target: PullChatTarget, draft: string): Promise<void> {
    const code = await sendPullToChatRef.current(target, draft);
    if (code === null || currentNavigation.current.view !== "projects") return;
    setProjectsNote({
      text: code === "draft_busy" || code === "too_long" ? t(`pulls.${code}`) : refusalText(code),
      alert: true,
    });
  }

  function renderProjectPage(workspaceId: string, tools: ProjectsPageTools): ReactNode {
    const folder = codeFolders.find((row) => row.workspace_id === workspaceId);
    const group = projectGroups.find((row) => row.workspaceId === workspaceId);
    if (!folder || !group || !rootsApi || !codeApi) return null;
    const landing = projectLanding?.workspaceId === workspaceId ? projectLanding : null;
    const shared =
      shareable(folder) &&
      sharedIds(shellSnapshot.settings?.effective["chat.workspace_ids"]).includes(workspaceId);
    return (
      <ProjectPage
        key={landing ? `${workspaceId}:${landing.serial}` : workspaceId}
        folder={folder}
        group={group}
        tools={tools}
        shared={shared}
        {...(landing ? { initialTab: "settings" as const } : {})}
        settings={
          <ProjectSettings
            folder={folder}
            api={shellApi}
            store={shellStore}
            snapshot={shellSnapshot}
            focusTrust={landing?.focus ?? false}
            onFocusDone={landingFocusDone}
            onRemoved={() => {
              setProjectLanding(null);
              if (currentNavigation.current.view === "projects") setProjectsSelection(null);
            }}
          />
        }
        rootsApi={rootsApi}
        codeApi={codeApi}
        {...(issuesApi ? { issuesApi } : {})}
        {...(outsideApi ? { outsideApi } : {})}
        selected={codeRequest?.folder.workspace_id === workspaceId ? codeRequest : null}
        onOpenFile={openCodeFile}
        onOpenUrl={viki.actions.openUrl}
        onStartSession={(root) => startSessionInRef.current(root)}
        onOpenCard={openKanbanCard}
        onOpenChat={openRowChat}
        onOpenTrust={(id) => openProjectTrust(id)}
        onRetry={tools.retry}
        onDismiss={tools.dismiss}
        onRaiseLimit={() => openLimitSettingRef.current()}
        storage={projectsSnapshot.storage?.data ?? null}
      />
    );
  }

  /** The Projects header's Storage panel: the store's storage read, every project's cleanup plan,
   * the worktrees' names as the tree shows them, and the two settings it writes. */
  function renderStoragePanel(api: StorageApi, tools: ProjectsPageTools): ReactNode {
    const decisions = new Map<string, DecisionJson>();
    for (const read of projectsSnapshot.decisions.values())
      for (const [id, decision] of read.byWorktree) decisions.set(id, decision);
    const names = new Map<string, StorageRowName>();
    for (const group of projectGroups)
      for (const row of group.rows)
        if (row.worktreeId !== null)
          names.set(row.worktreeId, { project: group.name, name: row.name });
    const settings = shellSnapshot.settings;
    const budget = settings?.effective["code.storage_budget_gb"];
    return (
      <StoragePanel
        storage={projectsSnapshot.storage ?? { status: "unread", data: null }}
        decisions={decisions}
        names={names}
        cleanupOn={settings?.effective["workbench.worktree_cleanup"] === true}
        budgetGb={typeof budget === "number" ? budget : null}
        // The settings page's own rule: a read-only document takes no edit.
        canEdit={settings !== null && settings.read_only !== true}
        patchSettings={shellStore.patch}
        api={api}
        onChanged={() => tools.storageChanged?.()}
      />
    );
  }

  function renderWorktreePage(worktreeId: string, tools: ProjectsPageTools): ReactNode {
    const row = projectRowOf(worktreeId);
    const folder = codeFolders.find((item) => item.workspace_id === row?.workspaceId);
    if (!row || !folder || !rootsApi || !reviewApi) return null;
    const worktree = roots.worktrees.find((item) => item.worktree_id === worktreeId);
    const backToProject = () => tools.select({ kind: "project", workspaceId: row.workspaceId });
    return (
      <WorktreePage
        key={worktreeId}
        row={row}
        folder={folder}
        api={rootsApi}
        review={{ api: reviewApi, onOpenUrl: viki.actions.openUrl }}
        {...(syncApi ? { sync: syncApi } : {})}
        onGitChanged={(workspaceId) => projectsStore?.gitChanged(workspaceId)}
        // The page calls this after its pull request actions and after a push or sync.
        onPrChanged={(workspaceId) => tools.prChanged?.(workspaceId)}
        {...(prActionsApi ? { prActions: prActionsApi } : {})}
        onOpenCard={openKanbanCard}
        onCardMerged={finishMergedCard}
        onFixConflicts={({ sessionId, conflicts, operation }) =>
          void fixConflictsInChat(
            sessionId
              ? { session_id: sessionId }
              : { workspace_id: row.workspaceId, worktree_id: worktreeId },
            fixConflictsDraft(conflicts, operation),
          )
        }
        {...(worktreeChecks ? { checks: worktreeChecks } : {})}
        {...(worktreePreviews ? { previews: worktreePreviews } : {})}
        {...(worktreePulls ? { pulls: worktreePulls } : {})}
        chats={chatsInWorktreeRef
          .current(worktreeId)
          .map((chat) => ({ id: chat.session_id, title: chat.title }))}
        onBack={backToProject}
        onOpenChat={(sessionId) => {
          if (sessionId) openChatFromProjects(sessionId);
          else void startChatInWorktree(row.workspaceId, worktreeId);
        }}
        onTrust={() => openProjectTrust(row.workspaceId)}
        {...(terminalEntries
          ? {
              onOpenTerminal: () =>
                void startTerminal("shell", { workspaceId: row.workspaceId, worktreeId }),
            }
          : {})}
        {...(worktree ? { onRemove: () => setRemoving(worktree) } : {})}
        onFinished={(decision, sentence) => {
          // The worktree is gone, so nothing written on its page can be kept: no question.
          leaveWorktreePage(worktreeId);
          setProjectsNote({
            text: sentence ? `${doneText(decision)} ${sentence}` : doneText(decision),
            alert: false,
          });
          if (rootsApi) void refreshRoots(rootsApi).catch(() => {});
        }}
      />
    );
  }

  /** Kanban's chips: one per worktree made for card `ref` of vault `vaultId`, opening its page. */
  function cardChips(vaultId: string, ref: string): ReactNode {
    const rows = projectGroups
      .flatMap((group) => group.rows)
      .filter((row) => row.card?.vault_id === vaultId && row.card.ref === ref && row.worktreeId);
    if (rows.length === 0) return null;
    return (
      <p className="kanban-card-chips">
        {rows.map((row) => (
          <WorktreeChip
            key={row.key}
            worktreeId={row.worktreeId ?? ""}
            name={row.name}
            stage={row.stage}
            onOpen={(worktreeId) =>
              openProjectsPage({ kind: "worktree", workspaceId: row.workspaceId, worktreeId })
            }
          />
        ))}
      </p>
    );
  }

  function renderView(): ReactNode {
    if (view === "kanban" && botsAvailable)
      return (
        <>
          {renderBack(goBack)}
          {vaultApi && activeVault?.kind === "vault" && !codeActive ? (
            <KanbanView
              key={activeVault.workspace_id}
              api={vaultApi}
              workspaceId={activeVault.workspace_id}
              onOpenNote={openVaultNote}
              {...(cardFocus ? { focusCard: cardFocus } : {})}
              {...(botsApi ? { botsApi } : {})}
              readiness={teamReadiness}
              onOpenSeat={(seat) => {
                if (showBot(null)) setSeatRequest(seat);
              }}
              changes={(appSnapshot.kanban?.[activeVault.workspace_id] ?? 0) + kanbanBump}
              online={online}
              {...(writeScope ? { write: { api: vaultApi, ...writeScope } } : {})}
              {...(botsApi ? { onWake: wakeBot, onResume: resumeCard } : {})}
              onOpenChat={(sessionId) => {
                if (navigate({ view: "chat" })) openSession(sessionId, true);
              }}
              asking={askingSessions}
              cardChip={(ref: string) => cardExtras(activeVault.workspace_id, ref)}
              awaitingStart={awaitingStart.get(activeVault.workspace_id)}
              onStartWait={waitForStart}
              heal={healFor(activeVault.workspace_id)}
              {...(cardLineApi ? cardLineProps(activeVault.workspace_id, cardLineApi) : {})}
            />
          ) : (
            <div className="bots-view">
              <header className="page-head">
                <h1 className="page-title" ref={focusOnMount} tabIndex={-1}>
                  {t("kanban.title")}
                </h1>
              </header>
              <p>{t("kanban.no_vault")}</p>
            </div>
          )}
        </>
      );
    if (view === "bots") {
      const sections = (
        <nav className="bot-thread-tabs" aria-label="Bots sections">
          <button
            type="button"
            className="btn alt"
            aria-current={botsSection === "team" ? "page" : undefined}
            onClick={() => {
              if (botsSection === "team" || confirmLeaveUnsaved()) setBotsSection("team");
            }}
          >
            Team
          </button>
          <button
            type="button"
            className="btn alt"
            aria-current={botsSection === "profiles" ? "page" : undefined}
            onClick={openProfiles}
          >
            {t("bots.config")}
          </button>
          {botUsageApi ? (
            <button
              type="button"
              className="btn alt"
              aria-current={botsSection === "usage" ? "page" : undefined}
              onClick={() => {
                if (botsSection === "usage" || confirmLeaveUnsaved()) setBotsSection("usage");
              }}
            >
              {t("botUsage.nav.usage")}
            </button>
          ) : null}
        </nav>
      );
      return botsApi && botsAvailable ? (
        <>
          {renderBack(goBack)}
          {botsSection === "profiles" ? (
            renderBotProfiles(sections)
          ) : botsSection === "usage" && botUsageApi ? (
            <BotUsage
              sections={sections}
              api={botUsageApi}
              onOpenSession={(id) => {
                if (navigate({ view: "chat" })) openSession(id, true);
              }}
            />
          ) : (
            <BotsView
              sections={sections}
              api={botsApi}
              taskLabelOf={taskLabelOf}
              {...(profileApi ? { profiles: profileApi } : {})}
              {...(profileLaunchApi ? { launch: profileLaunchApi } : {})}
              workspaces={shellSnapshot.workspaces?.workspaces ?? []}
              activeWorkspaceId={activeWorkspaceId ?? ""}
              selectedId={selectedBot}
              onSelect={(id) => {
                leaveBotsAfterAdmission("bots", id);
              }}
              onCreateProfile={() => {
                if (leaveBotsAfterAdmission("bots")) {
                  setBotsSection("profiles");
                }
              }}
              team={{ live: teamLive, readiness: teamReadiness }}
              initialSeat={seatRequest}
              createRequest={createRequest}
              onCreateRequestHandled={() => setCreateRequest(0)}
              onBotsChanged={(bots) => {
                if (!bots || JSON.stringify(bots) !== JSON.stringify(railBots.bots))
                  setBotsChanged((count) => count + 1);
              }}
              onEditProfile={(id) => {
                if (leaveBotsAfterAdmission("bots")) {
                  setBotsSection("profiles");
                  setProfileFocus(id);
                }
              }}
              onRecheckTeam={() => setTeamCheck((check) => check + 1)}
              {...(botLearningApi
                ? {
                    learningApi: botLearningApi,
                    learningAuto: {
                      reflect: effectiveSettings?.["bots.auto_reflect"] === true,
                      dream: effectiveSettings?.["bots.auto_dream"] === true,
                      set: async (key: "bots.auto_reflect" | "bots.auto_dream", value: boolean) => {
                        await shellStore.patch({ [key]: value });
                      },
                    },
                  }
                : {})}
              {...(botMemoryApi
                ? {
                    memoryApi: botMemoryApi,
                    onOpenNote: openVaultNote,
                    onOpenUrl: viki.actions.openUrl,
                  }
                : {})}
              onOpenChat={(preview, bot) => {
                if (
                  selectedBotRef.current !== bot.bot_id ||
                  preview.workspace_id !== shellStore.getSnapshot().workspaces?.active_id ||
                  preview.session_id !== bot.chat_session_id ||
                  preview.profile_id !== bot.profile_id
                )
                  return;
                if (!leaveBotsAfterAdmission("chat")) return;
                handleProfileSession(preview.session_id, preview.identity ?? null);
                markBotSession(preview.session_id, bot.profile_id);
                openSession(preview.session_id, true);
              }}
              onOpenThread={(preview, bot, request) => {
                if (
                  selectedBotRef.current !== bot.bot_id ||
                  preview.workspace_id !== shellStore.getSnapshot().workspaces?.active_id ||
                  preview.profile_id !== bot.profile_id
                )
                  return false;
                if (!leaveBotsAfterAdmission("chat")) return false;
                handleProfileSession(preview.session_id, preview.identity ?? null);
                markBotSession(preview.session_id, bot.profile_id);
                openSession(preview.session_id, true);
                if (!request) return true;
                const refuseRequest = () => {
                  setSendRefusals((current) => ({
                    ...current,
                    [preview.session_id]: t("bots.memory.draftError"),
                  }));
                  return false;
                };
                return editors
                  .ensure(preview.session_id)
                  .then(() => {
                    const draft = editors.getSnapshot().editors[preview.session_id];
                    if (
                      draft?.status !== "saved" ||
                      draft.pendingCommand ||
                      draft.revision !== preview.draft.revision ||
                      draft.text !== preview.draft.text
                    )
                      return refuseRequest();
                    editors.edit(
                      preview.session_id,
                      `${draft.text}${draft.text ? "\n\n" : ""}${request}`,
                    );
                    return true;
                  })
                  .catch(refuseRequest);
              }}
              onOpenSession={(id) => {
                if (navigate({ view: "chat" })) openSession(id, true);
              }}
              {...(organization
                ? {
                    onUnarchive: async (id: string) =>
                      (await updateSessionMetadata(id, { archived: false })) !== null,
                  }
                : {})}
              {...(botRoutineProps ? { routines: botRoutineProps } : {})}
            />
          )}
        </>
      ) : (
        <>
          {renderBack(goBack)}
          <header className="page-head">
            <h1 className="page-title" ref={focusOnMount} tabIndex={-1}>
              Bots
            </h1>
          </header>
          <p>Bots require a ready app store and profile clients.</p>
          <button type="button" className="btn alt" onClick={() => navigate({ view: "chat" })}>
            Back to chat
          </button>
        </>
      );
    }
    if (view === "messaging" && messagingApi)
      return (
        <>
          {renderBack(goBack)}
          <MessagingView
            api={messagingApi}
            onOpenUrl={viki.actions.openUrl}
            {...(capabilitiesAvailable
              ? { onCapabilities: () => navigate({ view: "capabilities" }) }
              : {})}
          />
        </>
      );
    if (view === "decision" && decisionApi) {
      return (
        <>
          {renderBack(goBack)}
          <DecisionPage
            attention={liveNow.attention}
            rows={queueRows(needing, appSnapshot.sessions).map((row) => {
              const { asks } = row;
              return asks ? { ...row, onOpen: () => openChatAtRequest(asks.sessionId) } : row;
            })}
            covered={covered}
            launcher={launcherItems}
            notice={launcherNotice}
            cardsOf={(sessionId, onSend) => {
              const session = appSnapshot.sessions[sessionId];
              return session?.cards.map((card) => renderCard(card, sessionId, session, { onSend }));
            }}
            messageOf={(sessionId) => {
              const chat = chatViews[sessionId];
              return chat ? lastMessage(chat) : "";
            }}
            onOpenApprovals={() => showDecisions(true)}
            onOpenUrl={viki.actions.openUrl}
            nowMs={now}
            target={decisionTarget}
            settings={() => (
              <DecisionLoopPage
                api={decisionApi}
                values={shellSnapshot.settings?.effective ?? {}}
                writable={decisionWritable}
                patch={(changes) => shellStore.patch(changes)}
                onOpenUrl={viki.actions.openUrl}
                onOpenContext={() => openDecisionTab()}
                onOpenChat={(sessionId) => {
                  if (navigate({ view: "chat" })) openSession(sessionId, true);
                }}
                {...(decisionOpenRow ? { openRow: decisionOpenRow } : {})}
                reads={decisionPageReads}
                chatTitle={(id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions)}
                onOpenAction={openFromLauncher}
              />
            )}
          />
        </>
      );
    }
    if (view === "capabilities" && capabilitiesAvailable)
      return (
        <>
          {renderBack(goBack)}
          <CapabilitiesView
            headingRef={focusOnMount}
            chats={runningRows}
            preferredChatId={selectedIdState ?? undefined}
            {...(nativeAssetsApi ? { nativeApi: nativeAssetsApi } : {})}
            {...(inventoryApi ? { inventoryApi } : {})}
            canManageNative={Boolean(nativeAssetsApi && profileApi)}
            native={
              <>
                {nativeAssetsApi && profileApi ? (
                  <NativeAssets
                    initialKind="agent"
                    api={nativeAssetsApi}
                    profileApi={profileApi}
                    onCreated={(id) => {
                      setProfileFocus(id);
                      openProfiles();
                    }}
                  />
                ) : (
                  <p>Native subagent discovery is unavailable in this environment.</p>
                )}
                <section aria-label="Running work">
                  <h2>Running work</h2>
                  {renderRunningWork()}
                </section>
              </>
            }
          />
        </>
      );
    if (view === "context" && contextApi)
      return (
        <ContextView
          api={contextApi}
          chat={
            selectedId
              ? {
                  sessionId: selectedId,
                  title: headerTitle,
                  agent: selectedAgent,
                  percent: contextPercent ?? null,
                }
              : null
          }
          busy={runningComposer}
          refreshKey={replyLanded}
          onBack={goBack}
          renderBack={renderBack}
          {...(decisionApi
            ? {
                decision: (
                  <DecisionTab
                    api={decisionApi}
                    openChatId={selectedId}
                    enabled={effectiveSettings?.["decision.enabled"] === true}
                    {...(decisionRequestedCall ? { requestedCall: decisionRequestedCall } : {})}
                  />
                ),
                decisionRequest,
              }
            : {})}
        />
      );
    if (view === "agents" && profileApi)
      return (
        <AgentsView
          renderBack={renderBack}
          section={agentsSection}
          onSection={(next) => {
            if (next !== agentsSection && !confirmLeaveUnsaved()) return;
            setAgentsSection(next);
          }}
          onBack={goBack}
          {...(botsAvailable ? { onBots: () => navigate({ view: "bots" }) } : {})}
          profiles={renderBotProfiles()}
          running={renderRunningWork()}
          {...(nativeAssetsApi
            ? {
                onSkills: openSkills,
                native: (
                  <NativeAssets
                    api={nativeAssetsApi}
                    profileApi={profileApi}
                    onCreated={() => setAgentsSection("profiles")}
                  />
                ),
              }
            : {})}
          {...(inventoryApi
            ? { tools: <ToolsInventory api={inventoryApi} chats={runningRows} /> }
            : {})}
        />
      );
    if (view === "routines" && routinesApi && routinesStore)
      return (
        <RoutinesView
          renderBack={renderBack}
          api={routinesApi}
          snapshot={routinesSnapshot}
          sessions={appSnapshot.sessions}
          nowMs={now}
          selectedId={selectedRoutine}
          visit={routineVisit}
          onSelect={selectRoutineAfterLeave}
          onRefresh={routinesStore.refresh}
          onBack={goBackAfterRoutineLeave}
          profiles={profileApi}
          workspaces={shellSnapshot.workspaces?.workspaces ?? []}
          activeWorkspaceId={activeWorkspaceId ?? ""}
          controls={routineControls}
          onSettings={async (changes) => {
            await shellStore.patch(changes);
          }}
          onRequestPermission={async () => {
            await notifier.request();
          }}
          onOpenSession={(sessionId) => {
            if (navigate({ view: "chat" })) openSession(sessionId);
          }}
          onStop={(sessionId) => viki.actions.interrupt(sessionId)}
        />
      );
    if (view === "projects" && projectsStore && codeApi && rootsApi)
      return (
        <>
          {renderBack(goBack)}
          {projectsNote ? (
            <p className="projects-note" role={projectsNote.alert ? "alert" : "status"}>
              {projectsNote.text}
            </p>
          ) : null}
          {keptMessage ? (
            <p className="projects-note" role="status">
              {t("projects.created.unopened")}{" "}
              {tf("projects.created.draft", { message: keptMessage })}{" "}
              <button type="button" className="btn txt sm" onClick={() => setKeptMessage("")}>
                Dismiss
              </button>
            </p>
          ) : null}
          <ProjectsView
            store={projectsStore}
            folders={codeFolders}
            activity={chatActivity}
            activeWorkspaceId={activeWorkspaceId}
            selection={projectsSelection}
            onSelect={(selection) => {
              if (!mayLeaveWorktreePage(selection)) return;
              setProjectsNote(null);
              setProjectLanding(null);
              setProjectsSelection(selection);
            }}
            renderProject={(workspaceId, tools) => renderProjectPage(workspaceId, tools)}
            renderWorktree={(worktreeId, tools) => renderWorktreePage(worktreeId, tools)}
            {...(storageApi
              ? {
                  renderStorage: (tools: ProjectsPageTools) =>
                    renderStoragePanel(storageApi, tools),
                }
              : {})}
            onAction={projectAction}
            onRefreshFolders={() => void shellStore.rereadWorkspaces()}
            onAddProject={() => setAddingProject(true)}
            onCreated={(made, firstMessage) => void openCreatedWorktree(made, firstMessage)}
            onUnopened={keepFirstMessage}
            formOpen={newWorktreeOpen}
            startSession={(record, draft) => startRecordedRef.current(record, true, draft)}
          />
          <AddProjectDialog
            open={addingProject}
            projects={shellSnapshot.workspaces ? codeFolders : undefined}
            api={shellApi}
            state={commandFor("workspace.open", shellSnapshot, view)}
            onAdded={() => shellStore.afterMutation(["capabilities", "workspaces"])}
            onTrust={(workspaceId) => openProjectTrust(workspaceId)}
            onClose={() => setAddingProject(false)}
          />
          {cleanUp ? (
            <ConfirmDialog
              label={tf("projects.cleanup.title", { name: cleanUp.name })}
              body={cleanUpBody(mergeOf(projectGroups, cleanUp.worktreeId), cleanUp.branch ?? "")}
              confirmLabel={t("projects.cleanup.confirm")}
              destructive
              irreversible
              onConfirm={() => {
                setCleanUp(null);
                void runFinishWorktree(cleanUp.worktreeId);
              }}
              onCancel={() => setCleanUp(null)}
            />
          ) : null}
          {removing ? (
            <ConfirmDialog
              label={t("projects.more.remove")}
              confirmLabel={t("projects.remove.confirm_label")}
              body={
                removing.bot_copy
                  ? `${removeBody(mergeOf(projectGroups, removing.worktree_id), removing.branch)} ${t("worktrees.bot.remove_warning")}`
                  : removeBody(mergeOf(projectGroups, removing.worktree_id), removing.branch)
              }
              destructive
              irreversible
              onConfirm={() => void removeWorktree(removing)}
              onCancel={() => setRemoving(null)}
            />
          ) : null}
        </>
      );
    if (view === "vault" && vaultApi) {
      const active = shellSnapshot.workspaces;
      return active && !active.chat_only && !codeActive ? (
        <VaultBrowser
          renderBack={renderBack}
          key={`${active.active_id}:${noteRequest.mount}`}
          workspaceId={active.active_id}
          api={vaultBrowserApi ?? vaultApi}
          onOpenUrl={viki.actions.openUrl}
          onBack={goBack}
          initialFolder={vaultFolder}
          onNavigation={recordVaultNavigation}
          onNavigationReady={registerVaultNavigation}
          {...(vaultRestore?.workspaceId === active.active_id
            ? { initialNavigation: vaultRestore }
            : {})}
          {...(noteRequest.ref && noteRequest.vault === active.active_id
            ? { initialRef: noteRequest.ref }
            : {})}
          {...(noteRequest.draft && noteRequest.vault === active.active_id && writeScope
            ? { initialDraft: noteRequest.draft }
            : {})}
          {...(excerpts && !nextAgents.has(editorKey)
            ? {
                onAttachExcerpt: (part) =>
                  setEditorExcerpts(editorKey, (parts) => withExcerpt(parts, part)),
              }
            : {})}
          // A proposal takes no mutation lease and writes no vault, so a protected vault offers it
          // on every platform, unlike Save. `write` wins when a vault admits both.
          {...(decisions && activeVault?.policy === "protected" ? { proposalApi: decisions } : {})}
          onProposed={attention.refresh}
          {...(writeScope
            ? {
                write: {
                  api: vaultApi,
                  policyRevision: writeScope.policyRevision,
                  rootPhysicalId: writeScope.rootPhysicalId,
                  ...(vaultOpsApi ? { ops: vaultOpsApi } : {}),
                },
              }
            : strandedScope && vaultOpsApi
              ? { recoveryOnly: { api: vaultApi, ops: vaultOpsApi } }
              : {})}
          {...(vaultKnowledgeApi && memoryScope
            ? {
                memory: {
                  api: vaultKnowledgeApi,
                  policyRevision: memoryScope.policyRevision,
                  rootPhysicalId: memoryScope.rootPhysicalId,
                  protected: writeScope === null,
                },
              }
            : {})}
          {...(capturesApi ? { captures: capturesApi, onTriage: openTriage } : {})}
        />
      ) : (
        <section>
          {renderBack(goBack)}
          <header className="page-head">
            <h1 className="page-title" ref={focusOnMount} tabIndex={-1}>
              Vault
            </h1>
          </header>
          <p>
            {codeActive
              ? "The active folder is a project; it shows no notes."
              : "Open a vault in Settings to browse its notes."}
          </p>
        </section>
      );
    }
    if (view === "recovery")
      return (
        <>
          {renderBack(goBack)}
          <RecoveryView store={shellStore}>
            <ProvidersPage
              store={shellStore}
              snapshot={shellSnapshot}
              onOpenUrl={viki.actions.openUrl}
            />
            <DiagnosticsPage api={shellApi} snapshot={shellSnapshot} onNavigate={navigate} />
          </RecoveryView>
        </>
      );
    if (view === "onboarding") {
      // Unreachable without a shell client: `workspace.create`/`open` need a known-ready store,
      // which only a capabilities answer can report.
      if (shell === undefined) return null;
      return [
        nav.onboardingMode === "choose" ? renderBack(goBack) : null,
        <OnboardingView
          key="onboarding"
          store={shellStore}
          api={shell}
          mode={nav.onboardingMode}
          onMode={(mode) => applyNavigation({ ...currentNavigation.current, onboardingMode: mode })}
          onDone={() => navigate({ view: "chat" })}
          // Starter vault: fill its team's Bot seats once, only when both clients are live.
          {...(botsApi && profileApi
            ? {
                onVaultCreated: (created: CreateVaultResult) =>
                  fillStarterTeam(botsApi, profileApi, created),
              }
            : {})}
          onNavigate={navigate}
          onOpenUrl={viki.actions.openUrl}
          accountApis={enabledApis}
          renderInspection={(inspection, workspaceId) => (
            <PolicyPanel
              workspaceId={workspaceId}
              api={shellApi}
              inspection={inspection}
              {...(shellSnapshot.workspaces
                ? { workspaces: shellSnapshot.workspaces.workspaces }
                : {})}
              onChanged={() => void shellStore.afterMutation(["capabilities", "workspaces"])}
            />
          )}
        />,
      ];
    }
    if (view === "settings")
      return (
        <SettingsView
          models={accountModels}
          renderBack={renderBack}
          store={shellStore}
          page={nav.page}
          onPage={(page) => navigate({ page })}
          onNavigate={goBack}
          // Stale once `nav` has moved past the navigation that set it — see limitFocusNav.
          focusKey={nav === limitFocusNav.current ? limitFocusKey : null}
          onFocusKeyUsed={() => setLimitFocusKey(null)}
          signIn={signIn}
        >
          {settingsPage()}
        </SettingsView>
      );
    return (
      <DataView
        renderBack={renderBack}
        store={shellStore}
        api={shellApi}
        panel={nav.panel}
        visit={nav}
        onNavigate={goBack}
        onReset={(result, retried) => {
          const commands = result.results.commands;
          if (
            commands &&
            (commands.count > 0 || retried) &&
            (commands.status === "done" || commands.status === "partial")
          )
            botThreads.invalidate(result.scope_of);
          // Also with nothing left to remove: a first Reset whose answer was lost took the rows.
          if (result.results.drafts) editors.rereadStored();
        }}
        knowledgeApi={vaultKnowledgeApi}
        renderPathField={({ id, label, value, onChange, error, onSubmit }) => (
          <PathForm
            id={id}
            label={label}
            value={value}
            onChange={onChange}
            onEnter={onSubmit}
            browse
            {...(error === null ? {} : { error })}
          />
        )}
        renderConflict={(error) =>
          // The import panel holds the refused attempt; this panel is App's, so App is also what
          // closes it — by remembering the one error the user has already answered.
          error === dismissedConflict ? null : (
            <ReviewPanel
              error={error}
              changes={{}}
              onReload={() => {
                if (error.current === null) void shellStore.refreshSettings();
                else shellStore.adoptSettings(error.current);
                setDismissedConflict(error);
              }}
              onClose={() => setDismissedConflict(error)}
            />
          )
        }
      />
    );
  }

  const decisionItems = collectDecisions(
    appSnapshot.sessions,
    activeWorkspaceId,
    botNameOf,
    chatAgentOf,
  );
  const needs = needsYou({
    workspaceId: activeWorkspaceId,
    // Until the hook's effect drops them, a changed workspace still holds the old scope's items.
    proposals: attention.workspaceId === activeWorkspaceId ? attention.items : null,
    threads: botThreadSnapshot.threads,
  });
  function openNeededThread(threadId: string): void {
    if (!commandFor("bots.open", shellSnapshot, view).enabled) return;
    openThreadTab(threadId, sidebarModalOrigin());
  }
  function openNeededProposal(item: ProposalNeed): void {
    showDecisions(true);
    if (!isQuestionProposalItem(item) && !isChangeProposalItem(item) && !isActionProposalItem(item))
      setInspecting(item);
  }
  // The chats under Needs you, placed by the same rule as the whole list below: a failed chat
  // stays there while the user reads it.
  const listedChats = new Set(
    placeLiveNow(chatLiveRows, livePlaces.current, Date.now()).groups.flatMap(({ group, rows }) =>
      group === "needs" ? rows.flatMap((row) => row.sessionId ?? []) : [],
    ),
  );
  // Every live row in its group, and the one count of what needs the user. The places are kept
  // for the next render as the pin above is, so a row stays where it is until its group changes.
  const liveNow = placeLiveNow(
    [
      ...chatLiveRows,
      ...terminalRows,
      ...waitingRows({
        needs: needs.rows,
        cards: cardNeeds,
        routines: routinesSnapshot.items,
        sessions: appSnapshot.sessions,
        listed: listedChats,
        threadAt: (threadId) => {
          const thread = threadInVault(threadId);
          return thread ? threadActiveAt(thread) : null;
        },
        proposalLine,
        open: {
          thread: openNeededThread,
          proposal: openNeededProposal,
          card: (ref) => {
            if (navigate({ view: "kanban" }, undefined, sidebarModalOrigin()))
              setCardFocus((last) => ({ ref, serial: (last?.serial ?? 0) + 1 }));
          },
          routine: (routineId) => openRoutine(routineId, sidebarModalOrigin()),
        },
      }),
    ],
    livePlaces.current,
    Date.now(),
  );
  livePlaces.current = liveNow.places;
  // Handed-over chats stand under the chat that asked, in either list. The places above stay
  // those of every live row, so no row moves when one is taken out here or comes back.
  const handedOver = placeHandedOver({
    groups: liveNow.groups,
    rows: sidebarSessions,
    askers,
    isPinned: (id) => metadata.sessions.some((row) => row.session_id === id && row.pinned),
    isArchived: (id) => archivedIds.has(id),
    archive: Boolean(organization) && showArchived,
    onScreen: (id) => id === selectedId || onScreen.has(id),
  });
  const listGrouped =
    handedOver.rows.length === sidebarSessions.length ? allGrouped : grouping(handedOver.rows);
  const needing = liveNow.groups.find((entry) => entry.group === "needs")?.rows ?? [];
  // What the launcher's own items would only repeat on the Decision page.
  const covered: Covered = {
    chats: listedChats,
    cards: new Set(cardNeeds.map((card) => card.ref)),
    approvals: decisionItems.length > 0 || needs.rows.some((row) => row.kind === "proposal"),
  };

  /** Opening the inbox re-reads the section; closing it drops whatever dialog or line belonged to
   * the last visit, so a reopen starts from the server's answer, and re-reads the proposals the
   * rail shows. A late failure belongs to no visit: opening the inbox moves it onto the panel's
   * own line rather than dropping it. */
  function showDecisions(open: boolean): void {
    setDecisionsOpen(open);
    setInspecting(null);
    setInboxNote(open && lateFailure ? { text: lateFailure, kind: "alert" } : null);
    if (open) {
      setDrawer(null);
      setLateFailure(null);
      setDecisionsKey((key) => key + 1);
    } else attention.refresh();
  }

  /** A hand-off's draft, after the server has recorded the hand-off. The text goes into a NEW
   * editor and nothing is sent; false means this window had no editor left, so no draft exists
   * and the caller says so instead of announcing one. The Decision page, where Approvals opens,
   * gives way to the draft; one that Approvals' close sent finds the focus still in the page. */
  function openHandoffDraft(text: string, agent?: ChatAgent): boolean {
    if (!restoreText(text, [], agent)) return false;
    if (currentNavigation.current.view === "decision") {
      const inPage = document.activeElement?.closest(".dpage");
      if (navigate({ view: "chat" }) && inPage) messageBoxWish.current = newestPanes.current;
    }
    setInboxNote({ text: t("decisions.handoff.drafted"), kind: "status" });
    return true;
  }

  /** Closes the inspector of proposal `id` only: a slow answer can arrive after the owner has
   * moved on to another one. */
  function closeInspector(id: string): void {
    setInspecting((now) => (now?.id === id ? null : now));
  }

  /** Either inspector's hand-off, which the server has already recorded. Either way that inspector
   * closes, so the line below it — the announcement, or the cap refusal — is the one on screen. */
  function inspectorHandoff(id: string, text: string, agent?: ChatAgent): void {
    const drafted = openHandoffDraft(text, agent);
    closeInspector(id);
    if (drafted) {
      setDecisionsKey((key) => key + 1);
    } else setInboxNote({ text: t("decisions.editor_full"), kind: "alert" });
  }

  /** A native row's a or r, once its undo window ends or Approvals closes: the card as the store
   * holds it then, answered through the same durable route as the card's own Allow once and Deny.
   * Nothing is sent, and nothing said, when that card has gone. */
  async function decideNative(item: NativeDecision, allow: boolean): Promise<void> {
    const view = viki.store.getSnapshot().sessions[item.origin.session_id];
    const card = view?.cards.find((open) => open.nativeRequest?.request_id === item.revision);
    if (!view || card?.kind !== "permission" || !canAnswerFromSummary(card.data)) return;
    await answerPermission(card, view, allow);
  }

  // A recovery window has exactly one view and offers no navigation drawer or inbox.
  const utilityMenu = (
    <>
      <HelpMenu
        {...(shell !== undefined && !recovery
          ? {
              onSetupGuide: () => {
                if (navigate({ view: "onboarding", onboardingMode: "choose" }))
                  void shellStore.refreshCapabilities();
              },
            }
          : {})}
      />
      <AppMenu snapshot={shellSnapshot} view={view} onCommand={onCommand} />
    </>
  );
  // Only show a compact toolbar when a drawer needs an opener or there is no sidebar.
  const standalone = recovery || !layout.leftDocked;
  const topBar =
    standalone || (view === "chat" && !layout.rightDocked) ? (
      <TopBar
        appMenu={standalone ? utilityMenu : null}
        rails={
          !recovery
            ? {
                ...(layout.leftDocked
                  ? {}
                  : { left: { ...railToggle("left"), attention: liveNow.attention } }),
                ...(view !== "chat" || layout.rightDocked
                  ? {}
                  : { right: { ...railToggle("right"), attention: liveNow.attention } }),
              }
            : {}
        }
      />
    ) : null;

  const appReadiness =
    shell !== undefined &&
    (shellSnapshot.capabilities === null || shellSnapshot.capabilitiesStatus !== "ready") ? (
      <section
        className="readiness-banner"
        aria-label="App readiness"
        role={shellSnapshot.capabilitiesStatus === "error" ? "alert" : "status"}
      >
        <span>
          {shellSnapshot.capabilitiesStatus === "error"
            ? "App readiness could not be checked."
            : "Checking app readiness…"}
        </span>
        <button
          type="button"
          className="btn alt sm"
          disabled={shellSnapshot.capabilitiesStatus !== "error"}
          onClick={() => void shellStore.refreshCapabilities()}
        >
          Retry app readiness
        </button>
      </section>
    ) : null;

  const rightPanelShown = view === "chat" && (layout.rightDocked || drawer === "right");

  // A terminal has one launch folder, independent of the selected chat or its shared
  // projects. A missing or stale worktree must not resolve to the project's main checkout.
  const overview = rightRailPanel === "overview";
  const launchFolder = focusedTerminal
    ? terminalFolders.find((folder) => folder.workspace_id === focusedTerminal.workspace_id)
    : undefined;
  const terminalMain = focusedTerminal?.worktree_id === null ? launchFolder : undefined;
  const terminalTree =
    launchFolder?.kind === "code" && focusedTerminal?.worktree_id && !roots.worktreesStale
      ? roots.worktrees.find(
          (tree) =>
            tree.workspace_id === launchFolder.workspace_id &&
            tree.worktree_id === focusedTerminal.worktree_id &&
            tree.state === "ready",
        )
      : undefined;
  const linked = chatCheckouts(
    chatRoot || roots.rootsComplete ? chatTree : null,
    chatRoot,
    codeFolders,
    roots.worktrees,
  );
  const projectWorkRow = projectRowOf(linked[0]?.worktreeId ?? null);
  const vaultSlots = terminalFocused ? terminalMain?.kind === "vault" : !chatRoot?.worktree_id;
  const vaultWork =
    vaultSlots && (terminalFocused || !chatCodeFolder) && vaultSurfaces(shellSnapshot);
  const inspectShared =
    !terminalFocused &&
    overview &&
    vaultWork &&
    projectsOn &&
    !recovery &&
    railChatId &&
    !chatRoot &&
    roots.rootsComplete &&
    !botChatIds.has(railChatId) &&
    !selectedView?.info?.code_copy &&
    frontThreadTab === null &&
    activeVault?.kind === "vault" &&
    activeVault.workspace_id === activeWorkspaceId &&
    activeVault.root_available &&
    !shellSnapshot.workspaces?.chat_only;
  const workChoices =
    !overview && !terminalFocused
      ? linked
      : inspectShared
        ? sharedCheckouts(sharedWorkspaceIds, codeFolders, roots.worktrees, chatTree)
        : [];
  const [workSelection, setWorkSelection] = useState<{ scope: string; key: string } | null>(null);
  const workScope = JSON.stringify([overview, activeWorkspaceId, railChatId, chatTree?.worktreeId]);
  const selectedCheckout =
    workSelection?.scope === workScope
      ? workChoices.find((item) => item.key === workSelection.key)
      : undefined;
  const checkout =
    selectedCheckout ??
    workChoices.find((item) => item.worktreeId === chatTree?.worktreeId) ??
    workChoices[0];
  const focusedRow = terminalFocused
    ? projectRowOf(terminalTree?.worktree_id ?? null)
    : overview
      ? projectWorkRow
      : projectRowOf(checkout?.worktreeId ?? null);
  const hereRow =
    !terminalFocused && focusedRow && railChatId
      ? chatProjectRow(focusedRow, railChatId, chatActivity)
      : focusedRow;
  const workRow = overview ? (checkout ? projectRowOf(checkout.worktreeId) : focusedRow) : hereRow;
  const mainFolder = terminalFocused ? terminalMain : chatCodeFolder;
  const workMain =
    checkout?.worktreeId === null
      ? checkout.folder
      : mainFolder?.kind === "code"
        ? mainFolder
        : null;
  const treeProjectId = workRow?.workspaceId ?? workMain?.workspace_id ?? null;
  const treeGroup =
    treeProjectId === null
      ? undefined
      : projectGroups.find((group) => group.workspaceId === treeProjectId);
  const workFolder = codeFolders.find((folder) => folder.workspace_id === treeProjectId);
  const treeReadable = Boolean(
    workFolder && shareable(workFolder) && treeGroup?.trusted && !treeGroup.gone,
  );

  // Work and Overview read GitHub and git only while visible: tab selected, sidebar on
  // screen, window visible. `cue` is App's reply cue, so a landed reply (and a chat switch) reads.
  const docVisible = useDocumentVisible();
  // A docked sidebar collapsed from its separator is off screen too: Shell reports it.
  const [rightRailCollapsed, setRightRailCollapsed] = useState(false);
  const [leftRailCollapsed, setLeftRailCollapsed] = useState(false);
  const workShown =
    (rightRailPanel === "work" || overview) && rightPanelShown && docVisible && !rightRailCollapsed;
  // The Explorer reads under the same terms, for the Files tab (never a second notion of "shown").
  const filesShown =
    rightRailPanel === "files" && rightPanelShown && docVisible && !rightRailCollapsed;
  // Each chat's Explorer view and Changed only, kept for this window's life as `folds` are.
  const [explorerMemory, setExplorerMemory] = useState<
    ReadonlyMap<string, Partial<ExplorerChoice>>
  >(() => new Map());
  // The chat Home's status card, Outline and shell rows are built only while Home itself is on
  // screen, from the same pieces as `workShown`, so a streamed token costs nothing with Work
  // selected, the sidebar shut or collapsed, or the window hidden.
  const homeShown =
    rightRailPanel === "home" && rightPanelShown && docVisible && !rightRailCollapsed;
  const cue = `${railChatId ?? ""}:${replyLanded}`;
  const workSubject = terminalFocused ? `terminal:${shownTerminal}` : railChatId;
  const workCue = terminalFocused
    ? `${workSubject}:${focusedTerminal?.ended ? "ended" : focusedTerminal?.activity}`
    : cue;
  // The task header is visible even with the sidebar closed. Home and Work share
  // its read, and keep polling for any other open PR they show in the same project.
  const taskCopy = docVisible && chatOnScreen && !archiveOpen ? botTask?.copy : undefined;
  const taskProject = taskCopy?.workspace_id;
  usePullRefresh({
    active: Boolean(pullsApi && taskCopy),
    workspaceId: taskProject ?? "",
    worktreeId: taskCopy?.worktree_id ?? null,
    cue,
    read: taskProject ? projectsSnapshot.pulls?.get(taskProject) : undefined,
    ask: (workspaceId) => projectsStore?.prChanged(workspaceId),
  });
  const pullRefresh = usePullRefresh({
    active: workShown && treeReadable && workRow?.worktreeId != null,
    workspaceId: workRow?.workspaceId ?? "",
    worktreeId: workRow?.worktreeId ?? null,
    cue: workCue,
    read: workRow ? projectsSnapshot.pulls?.get(workRow.workspaceId) : undefined,
    ask: (workspaceId) => projectsStore?.prChanged(workspaceId),
  });
  // A worktree already reads the project batch. A main checkout needs the batch for
  // the tree only when the project actually has worktrees. Its own PR uses /pull.
  const treeAsksPulls =
    overview && workRow === null && treeReadable && treeGroup?.rows.some((row) => row.worktreeId);
  useTreeRefresh({
    active: workShown && treeReadable,
    projectId: treeProjectId,
    cue: workCue,
    nudge: (projectId) => projectsStore?.nudge([projectId]),
    ...(treeAsksPulls
      ? { askPulls: (projectId: string) => projectsStore?.prChanged(projectId) }
      : {}),
  });
  // The vault chat's Overview lists the notes this chat changed beside the vault's changed ones.
  // Read from the one digest scan (`selectedDigest`) that also decides `hasChatFiles`.
  const chatChangedPaths = useMemo(
    () =>
      selectedDigest?.changed.flatMap((entry) => (entry.path === null ? [] : [entry.path])) ?? [],
    [selectedDigest],
  );
  // A reply re-reads changed notes only while Overview is shown; the ref
  // keeps the first render, and a render with the same reply, from reading.
  const vaultWorkShown = overview && workShown && vaultWork && !terminalFocused;
  const railsReply = useRef(replyLanded);
  const vaultWorkShownRef = useRef(vaultWorkShown);
  vaultWorkShownRef.current = vaultWorkShown;
  useEffect(() => {
    if (railsReply.current === replyLanded) return;
    railsReply.current = replyLanded;
    if (vaultWorkShownRef.current) void restStore.refreshRails();
  }, [replyLanded, restStore]);

  const statusBar =
    view === "chat" ? (
      <StatusBar
        // No git chip in a recovery window, for the same reason as the notice above: `railsStatus`
        // is stuck at "error" from a read that could only 404, and observeGit reports that as
        // "unknown", so the chip would say "Git · status unknown" about a window with no vault
        // that never asked.
        git={
          <GitChip
            {...(git && !recovery && vaultSurfaces(shellSnapshot) ? { vault: git } : {})}
            {...(lastCommit ? { lastCommit } : {})}
            {...(workspaceName ? { vaultName: workspaceName } : {})}
          />
        }
        {...(notice !== undefined ? { notice } : {})}
        planLimit={
          showAccountStatus ? (
            CHAT_CAPABILITIES[composerAgent].planUsage &&
            composerApi &&
            composerAccount.status?.state === "ready" &&
            !composerAccount.status.login_pending &&
            !composerAccount.busy &&
            !composerAccount.error ? (
              <PlanLimitMeter
                agent={composerAgent}
                api={composerApi}
                refreshKey={`${selectedId ?? ""}:${replyLanded}`}
              />
            ) : undefined
          ) : accountApis?.claude && normalMode && (selectedId !== null || !severalAccounts) ? (
            // With several accounts each has its own plan, and a chat not started yet can still
            // choose one, so there is none to show. A chat on another account starts empty.
            <PlanLimitMeter
              agent="claude"
              key={severalAccounts ? selectedId : null}
              api={accountApis.claude}
              sessionId={selectedId}
              botId={botHere ? botHere.botId : null}
              refreshKey={replyLanded}
            />
          ) : undefined
        }
      />
    ) : null;

  // Ctrl+P is taken only in the chat view with no thread in front and a folder to search (the
  // Files tab's own); anywhere else the key stays the browser's or the terminal's.
  const fileFinderAvailable =
    chatViewShown && frontThreadTab === null && Boolean(codeApi) && chatFilesFolder !== null;
  // Closed for good once a notice or a tab took the user away, or it would open again by itself.
  if (fileFinderOpen && !fileFinderAvailable) setFileFinderOpen(false);
  fileFinderRef.current = () => {
    if (!fileFinderAvailable) return false;
    setFileFinderOpen(true);
    return true;
  };
  const fileFinder =
    fileFinderOpen && codeApi && chatFilesFolder ? (
      <FilePalette
        api={codeApi}
        workspaceId={chatFilesFolder.workspace_id}
        folderName={chatFilesFolder.name}
        trusted={chatFilesFolder.policy === "ordinary"}
        onPick={(ref) => openFolderCode(chatFilesFolder, ref, false)}
        onClose={() => setFileFinderOpen(false)}
      />
    ) : null;

  // Ctrl+K opens the palette from every view, so it is built once and rendered beside whichever
  // shell is on screen — it is `position: fixed`, outside `.shell`, and belongs to neither.
  const palette = paletteOpen ? (
    <SearchPalette
      open
      search={async (q, id) =>
        withHandedOver(
          await rest.search(q, id),
          q,
          sidebarSessions.flatMap(({ session_id }) =>
            askers.has(session_id) ? { session_id, title: lookups.titleOf(session_id) } : [],
          ),
        )
      }
      onOpen={(sessionId) => {
        if (navigate({ view: "chat" }, undefined, paletteOrigin())) openSession(sessionId);
      }}
      onClose={() => setPaletteOpen(false)}
      nowMs={now}
      archived={(sessionId) => archivedIds.has(sessionId)}
      chats={liveNow.groups.flatMap(({ group, rows }) =>
        rows.flatMap((row) =>
          row.sessionId === undefined || row.sessionId === chatOnScreen
            ? []
            : [{ ...row, id: row.sessionId, group }],
        ),
      )}
      askerOf={askerOf}
      agentsOf={(id) => {
        const parts = chats.partsOf(id);
        const newest = parts?.at(-1);
        return newest ? rowAgents(newest.provider, parts) : [];
      }}
      titleOf={(id, title) =>
        askers.has(id) ? sessionLabel(id, restSnapshot.sessions, metadata.sessions, title) : title
      }
      {...(terminalEntries
        ? {
            terminals: terminalsSnapshot.rows.map((row) => ({
              id: row.terminal_id,
              title: row.title,
              program: row.label,
              agent: row.agent,
              caption: terminalWhere(row),
            })),
            onOpenTerminal: (terminalId: string) => openTerminalInChat(terminalId, paletteOrigin()),
          }
        : {})}
    />
  ) : null;

  // Beside the palette for the same reason. Only a tool permission is answered in the panel,
  // through the card column's own renderer; plans and questions lead back to their conversation.
  const inbox =
    decisionsOpen && !recovery ? (
      <DecisionInbox
        items={decisionItems}
        sessionLabel={(id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions)}
        workspaceName={workspaceName}
        renderAnswer={(item) => {
          // Only a native card has an answer to render; a retro row or a vault proposal is
          // answered in its own inspector, below.
          if (item.kind !== "permission" && item.kind !== "question") return null;
          const origin = appSnapshot.sessions[item.origin.session_id];
          return item.inline && origin
            ? renderCard(item.card, item.origin.session_id, origin)
            : null;
        }}
        onOpenConversation={(item, origin) => {
          const now = shellStore.getSnapshot();
          const workspaceId = now.capabilities?.workspace.active?.id ?? null;
          const current = collectDecisions(viki.store.getSnapshot().sessions, workspaceId).find(
            (row) => row.id === item.id && row.revision === item.revision && row.card === item.card,
          );
          const leaf = vaultSnapshot();
          if (
            !decisionsOpen ||
            now.recovery ||
            !origin.isConnected ||
            !origin.matches('.decision-inbox[role="dialog"][aria-modal="true"]') ||
            currentVaultReader.current !== (vaultBrowserApi ?? vaultApi) ||
            !current ||
            current.origin.session_id !== item.origin.session_id ||
            current.origin.workspace_id !== item.origin.workspace_id ||
            (vaultNavigation.current &&
              (!leaf ||
                !now.workspaces ||
                now.workspaces.chat_only ||
                now.workspaces.active_id !== workspaceId ||
                leaf.workspaceId !== workspaceId ||
                !now.workspaces.workspaces.some((row) => row.workspace_id === workspaceId)))
          )
            return;
          if (!editors.capacityAvailable(current.origin.session_id)) {
            setInboxNote({ text: t("decisions.editor_full"), kind: "alert" });
            return;
          }
          if (navigate({ view: "chat" }, selectedRoutineRef.current, origin)) {
            openSession(item.origin.session_id);
            showDecisions(false);
          }
        }}
        onClose={() => showDecisions(false)}
        restoreFocus={focusedMessageBox}
        onDecide={decideNative}
        line={approvalLine}
        // The queue's own failure line, for a decision that failed once this panel had closed.
        onLateFailure={(label, text) => {
          const line = `Could not finish “${label}”. ${text}`;
          setLateFailure((current) => (current ? `${current} ${line}` : line));
        }}
      >
        {inboxNote ? (
          <p className="decisions-notice jp" role={inboxNote.kind}>
            {inboxNote.text}
          </p>
        ) : null}
        {decisions ? (
          <DecisionSection
            api={decisions}
            refreshKey={decisionsKey}
            onInspect={setInspecting}
            activeWorkspaceId={activeWorkspaceId}
            // Runs once the row's undo window ends, or Approvals closes, against the workspace
            // active then: a proposal of a vault this window has since left is refused. Once it
            // has run, the proposals behind the rail are read again too: one flushed at close can
            // land after the read the close itself started (`refresh` outlives the panel).
            onAct={(row, action, note) =>
              createApprovalExecutor({
                api: decisions,
                ...(skillProposals ? { skills: skillProposals } : {}),
                ...(decisionApi ? { questions: decisionApi } : {}),
                activeWorkspaceId:
                  shellStore.getSnapshot().capabilities?.workspace.active?.id ?? null,
                openDraft: openHandoffDraft,
                changed: () => {
                  setDecisionsKey((key) => key + 1);
                  attention.refresh();
                },
              })(row, action, note)
            }
          />
        ) : null}
        {rails && vaultSurfaces(shellSnapshot) && rails.counts.inbox > 0 ? (
          <CaptureInboxRow count={rails.counts.inbox} onOpen={openTriage} />
        ) : null}
        {/* The inspectors sit INSIDE this panel deliberately. useModalFocus inerts a dialog's
            SIBLINGS at every ancestor and re-inerts whatever React mounts later, so a dialog
            mounted beside this panel would be inerted by this panel's own observer. Inside it,
            each one inerts the panel's content and nothing inerts it. Each backdrop is
            position: fixed, so none of them is drawn within the panel's box. */}
        {decisions && inspecting?.kind === "vault_proposal" ? (
          <ProposalInspector
            api={decisions}
            item={inspecting}
            workspaceName={workspaceName}
            activeWorkspaceId={activeWorkspaceId}
            onClose={() => closeInspector(inspecting.id)}
            onChanged={() => setDecisionsKey((key) => key + 1)}
            onHandoff={(text) => inspectorHandoff(inspecting.id, text)}
            onOpenEditor={(detail, origin) => {
              const now = shellStore.getSnapshot();
              const workspace = now.workspaces;
              const leaf = vaultSnapshot();
              if (
                now.recovery ||
                !decisionsOpen ||
                !origin.isConnected ||
                inspecting?.kind !== "vault_proposal" ||
                inspecting.id !== detail.id ||
                inspecting.ref !== detail.ref ||
                !workspace ||
                workspace.chat_only ||
                workspace.active_id !== detail.origin.workspace_id ||
                now.capabilities?.workspace.active?.id !== detail.origin.workspace_id ||
                !workspace.workspaces.some(
                  (row) => row.workspace_id === detail.origin.workspace_id,
                ) ||
                (leaf && leaf.workspaceId !== detail.origin.workspace_id)
              )
                return;
              if (openVaultNote(detail.ref, origin)) showDecisions(false);
            }}
          />
        ) : null}
        {decisions && skillProposals && inspecting?.kind === "skill_proposal" ? (
          <SkillProposalInspector
            api={skillProposals}
            item={inspecting}
            activeWorkspaceId={activeWorkspaceId}
            sessionLabel={(id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions)}
            onClose={() => closeInspector(inspecting.id)}
            onChanged={() => setDecisionsKey((key) => key + 1)}
            onHandoff={(text, agent) => inspectorHandoff(inspecting.id, text, agent)}
            onOpenChat={(sessionId, origin) => {
              if (!editors.capacityAvailable(sessionId)) {
                setInboxNote({ text: t("decisions.editor_full"), kind: "alert" });
                return;
              }
              if (navigate({ view: "chat" }, selectedRoutineRef.current, origin)) {
                openSession(sessionId);
                showDecisions(false);
              }
            }}
          />
        ) : null}
        {decisions && decisionApi && inspecting?.kind === "question_proposal" ? (
          <QuestionProposalInspector
            api={decisionApi}
            item={inspecting}
            activeWorkspaceId={activeWorkspaceId}
            onClose={() => setInspecting(null)}
            onChanged={() => setDecisionsKey((key) => key + 1)}
          />
        ) : null}
      </DecisionInbox>
    ) : null;

  // A queued decision that failed after Approvals closed (lateFailure), on the window's notice
  // strip in every view, since the panel that would have shown it is gone.
  const lateFailureNotice = lateFailure ? (
    <div className="readiness-banner">
      <span role="alert">{lateFailure}</span>
      <button type="button" className="btn alt sm" onClick={() => setLateFailure(null)}>
        Dismiss
      </button>
    </div>
  ) : null;
  // On every page too. An action hides its part only once its page or draft opened.
  const updateNotice = (
    <VaultUpdateNotice
      files={vaultUpdates.files}
      bots={vaultUpdates.bots}
      onReviewFiles={() => {
        if (navigate({ view: "settings", page: "persona" })) vaultUpdates.hide("files");
      }}
      onReviewInChat={(plan) => {
        if (navigate({ view: "chat" }) && restoreText(starterReview(plan)))
          vaultUpdates.hide("files");
      }}
      onReviewBots={() => {
        if (navigate({ view: "settings", page: "bots" })) vaultUpdates.hide("bots");
      }}
      onDismiss={vaultUpdates.dismiss}
    />
  );
  // A terminal can be started from any page, so its refusal shows on each too.
  const terminalRefusedNotice = terminalRefused ? (
    <div className="readiness-banner">
      <span role="alert">{terminalRefused}</span>
      <button type="button" className="btn alt sm" onClick={() => setTerminalRefused(null)}>
        Dismiss
      </button>
    </div>
  ) : null;
  // The left sidebar shows this note; as a closed drawer or folded away it is not in sight.
  const sessionActionNotice =
    sessionActionNote && (layout.leftDocked ? leftRailCollapsed : drawer !== "left") ? (
      <div className="readiness-banner">
        <span role="alert">{sessionActionNote}</span>
        <button type="button" className="btn alt sm" onClick={() => setSessionActionNote("")}>
          Dismiss
        </button>
      </div>
    ) : null;
  // Beside the inbox: the user's filing pass over 00-inbox/, opened by the tile instead of the
  // Vault browser whenever VIKI can triage captures. Vault-only, like the tile itself.
  const captureTriage =
    triageOpen && capturesApi && activeWorkspaceId && !recovery && vaultSurfaces(shellSnapshot) ? (
      <CaptureTriage
        api={capturesApi}
        workspaceId={activeWorkspaceId}
        choices={triageChoices}
        onChoices={setTriageChoices}
        onFile={(text, origin) =>
          navigate({ view: "chat" }, undefined, origin) && restoreText(text)
        }
        onOpenChat={(sessionId, origin) => {
          if (navigate({ view: "chat" }, undefined, origin)) {
            openSession(sessionId);
            setTriageOpen(false);
          }
        }}
        onOpenNote={(ref, origin) => {
          if (openVaultNote(ref, origin)) setTriageOpen(false);
        }}
        {...(view !== "vault"
          ? {
              onBrowse: () => {
                setTriageOpen(false);
                openVault("00-inbox");
              },
            }
          : {})}
        onClose={() => setTriageOpen(false)}
      />
    ) : null;

  // Beside the palette and the inbox: Conversation (chat-only) is the sole opener, but the
  // review itself is rendered here, outside `.shell` — like the palette, so it stacks above the
  // shell whatever the layout. Both the chat and non-chat returns below place it in the same
  // fragment slot, so switching between them keeps it mounted rather than losing it.
  const retryReview = retryTurn ? (
    <RetryReview
      turn={retryTurn.turn}
      editorEmpty={editorEmpty}
      incomplete={retryTurn.incomplete}
      onFill={(text, attachments) => {
        editors.edit(editorKey, sentWords(text));
        if (attachments.length) editors.attach(editorKey, attachments);
        setRetryTurn(null);
      }}
      onClose={() => setRetryTurn(null)}
    />
  ) : null;
  const renameDialog = renameSession ? (
    <SessionRenameDialog
      key={renameSession.session_id}
      session={renameSession}
      pending={metadata.pending.has(renameSession.session_id)}
      errorCode={metadata.error}
      onSave={(title) => metadata.update(renameSession.session_id, { title })}
      onReload={() => void metadata.reload()}
      onClose={() => setRenameSessionId(null)}
      restoreFocus={() => {
        const row = [...document.querySelectorAll<HTMLElement>(".sess")].find(
          (element) => element.dataset.sessionId === renameSession.session_id,
        );
        return (
          row?.querySelector<HTMLElement>(".sess-menu") ??
          document.querySelector<HTMLElement>('[aria-label="Sessions and agents"]') ??
          focusedMessageBox()
        );
      }}
    />
  ) : null;
  // A shared thread's rename and removal, from its tab's menu. The rename reuses the session
  // dialog on a thread-shaped row, saving through the thread store, and shows the dialog's own
  // failure line when the store refuses; the removal asks with the catalog's own text.
  const renamingRow = threadInVault(renamingThread ?? undefined);
  const threadDialogs = (
    <>
      {renamingRow ? (
        <SessionRenameDialog
          key={renamingRow.id}
          heading={t("bots.thread.renameTab")}
          fieldLabel={t("bots.thread.renameField")}
          failedText={t("bots.thread.renameFailed")}
          requireName
          session={{
            session_id: renamingRow.id,
            revision: renamingRow.revision ?? 0,
            title: renamingRow.title,
            pinned: false,
            archived: false,
          }}
          pending={false}
          errorCode={null}
          onSave={async (title) =>
            (await botThreads.rename(renamingRow.id, title))
              ? {
                  session_id: renamingRow.id,
                  revision: 0,
                  title,
                  pinned: false,
                  archived: false,
                }
              : null
          }
          onReload={() => botThreads.reload()}
          onClose={() => setRenamingThread(null)}
          restoreFocus={() => {
            const tab = threadTabOf(newestPanes.current, renamingRow.id);
            return tab === undefined ? null : document.getElementById(`session-tab-${tab}`);
          }}
        />
      ) : null}
      {removingThread ? (
        <div className="session-rename-backdrop">
          <ConfirmDialog
            className="bot-thread-remove-dialog"
            label={tf("bots.thread.removeTitle", { title: removingThread.title })}
            body={`${tf("bots.thread.removeTitle", { title: removingThread.title })}\n${t("bots.thread.removeHelp")}${removingThread.hasDraft ? `\n${t("bots.thread.removeDraft")}` : ""}`}
            confirmLabel={t("bots.thread.remove")}
            destructive
            busy={removeBusy}
            error={removeError}
            onCancel={() => {
              if (!removeBusy) setRemovingThread(null);
            }}
            onConfirm={() => {
              if (removeBusy) return;
              setRemoveError(null);
              setRemoveBusy(true);
              const { id, title } = removingThread;
              const tab = threadTabOf(newestPanes.current, id);
              void botThreads.remove(id).then((removed) => {
                setRemoveBusy(false);
                if (!removed) {
                  // Refused or failed: the thread stays, so the dialog stays with the reason. A run
                  // that started after the dialog opened makes the store refuse at once.
                  setRemoveError(
                    botThreads.getSnapshot().busy
                      ? t("bots.thread.removeBlocked")
                      : t("bots.thread.saveError"),
                  );
                  return;
                }
                setRemovingThread(null);
                setSessionActionNote(tf("bots.thread.removed", { title }));
                if (tab !== undefined) closeSideTab(tab);
              });
            }}
          />
        </div>
      ) : null}
    </>
  );

  // Mounted after `{retryReview}` in both returns below, the same shared-node pattern as
  // `retryReview` above. `onAsk` opens the chat and drops the excerpt in as an
  // unsent draft; a recovery window has no composer for it to land in, so it is omitted
  // there rather than offering "Ask VIKI" with nowhere to put the answer.
  const helpCenter = (
    <HelpCenter
      onOpenUrl={viki.actions.openUrl}
      // Calls `navigate` directly rather than `onCommand("diagnostics.open")`, which cannot
      // forward the Help dialog as `modalOrigin` — without it `canLeave` sees the dialog still
      // open and refuses to leave the Vault (same reasoning as `onAsk` below).
      onOpenDiagnostics={(origin?: HTMLElement) =>
        navigate(
          { view: recovery ? "recovery" : "settings", page: "diagnostics" },
          undefined,
          origin,
        )
      }
      {...(recovery
        ? {}
        : {
            onAsk: (text: string, origin?: HTMLElement) => {
              // Leave first: a draft made before a refused leave would be left behind. The Help
              // dialog is still open and `[aria-modal="true"]` here, so it must be passed as
              // `modalOrigin`: otherwise the Vault's own `canLeave` refuses this navigation.
              if (!navigate({ view: "chat" }, undefined, origin)) return null;
              return restoreText(text);
            },
          })}
    />
  );

  // VIKI's launcher and its panel, mounted after `{helpCenter}` in both returns below, so moving
  // between views keeps them: only with a Decision client, in a normal-mode window (never
  // recovery) whose token still works.
  const vaultLeaf = vaultSnapshot();
  // The open chat to check for a "make this a skill" hint, for presence's own page facts: a
  // vault workspace's own chat view, the same gate SkillTurnActions' own mount uses, and not
  // once the user has dismissed this session's hint (Not now) — pageFacts' `skillFacts` also
  // reports none without a view, so dismissal is carried by nulling it here, not by `off` below.
  // The second-look trigger takes the same chat view without that dismissal (`lookPageView`).
  const lookPageView =
    view === "chat" &&
    selectedId !== null &&
    selectedView &&
    shellSnapshot.capabilities?.workspace.active?.kind === "vault"
      ? selectedView
      : null;
  const skillPageView = selectedId !== null && !skillHintsOff.has(selectedId) ? lookPageView : null;
  const decisionLauncher =
    launcherShown && decisionApi ? (
      <DecisionLauncher
        key={`decision-${launcherThread.scope}`}
        api={decisionApi}
        windowId={decisionWindowId}
        chat={view === "chat" ? selectedId : null}
        chatTitle={view === "chat" && selectedId ? presenceChatTitle : null}
        note={vaultLeaf?.ref ? { workspaceId: vaultLeaf.workspaceId, ref: vaultLeaf.ref } : null}
        page={pageFacts({
          sessions: appSnapshot.sessions,
          reviewed: reviewedRuns,
          git: gitObservation,
          railsStatus: restSnapshot.railsStatus,
          routines: routinesSnapshot,
          routinesEnabled: routinesStore !== null,
          skill: {
            view: skillPageView,
            rows: restSnapshot.sessions,
            off: effectiveSettings?.["decision.watch.improve"] === false,
          },
          look: { view: lookPageView, rows: restSnapshot.sessions },
        })}
        open={launcherOpen}
        onOpen={openLauncherPanel}
        onClose={closeLauncherPanel}
        onVoice={toggleLauncherVoice}
        onPanelEscape={endLauncherVoice}
        savedPosition={effectiveSettings?.["layout.launcher"]}
        savedPanelSize={effectiveSettings?.["layout.launcher_panel"]}
        writable={decisionWritable}
        patch={(changes) => shellStore.patch(changes)}
        onNavigate={openFromLauncher}
        onDraft={placeLauncherDraft}
        onDraftSkill={draftSuggestedSkill}
        onWorkSettled={() => setDecisionPageReads((reads) => reads + 1)}
        onDraftChat={draftInChat}
        onOpenDecision={(row) => openDecision(row, launcherPanelOrigin())}
        items={launcherItems}
        onStarted={setVikiStarted}
        onNotice={setLauncherNotice}
        renderChat={renderLauncherChat}
      />
    ) : null;

  // The Bots section's shared threads: this vault's, newest first, the front one
  // selected. Both returns draw the section through `leftRail`.
  const threadRows: ThreadRow[] = threadDisplayOrder(
    botThreadSnapshot.threads,
    teamVaultId ?? null,
  ).map((thread) => ({
    id: thread.id,
    title: thread.title,
    state: threadStateOf(thread, appSnapshot.sessions),
    modified: threadActiveAt(thread),
    // In front only while the chat is on screen and this thread's tab is the focused pane's.
    selected: thread.id === railThreadId,
  }));
  // Why New shared thread is refused now (the store refuses on the same grounds).
  const newThreadBlocked =
    typeof teamVaultId !== "string"
      ? t("bots.thread.noVault")
      : botThreadSnapshot.loading
        ? t("bots.thread.loading")
        : botThreadSnapshot.error
          ? t(botThreadSnapshot.error)
          : botThreadSnapshot.threads.length >= 20
            ? t("bots.thread.capacity")
            : railBots.bots === null
              ? t(railBots.read === "failed" ? "bots.thread.loadError" : "bots.thread.loadingBots")
              : undefined;
  /** A thread of the default members, Chief and Verifier, opened as a tab (the Bots have no chat for
   * it yet: each is made when its first turn is sent). */
  function newThread(modalOrigin?: HTMLElement): void {
    if (typeof teamVaultId !== "string") return;
    const members = threadMembers(railBots.bots ?? [], teamVaultId).filter(
      (member) => member.key === "chief" || member.key === "verifier",
    );
    const id = botThreads.create(members);
    if (id !== null) openThreadTab(id, modalOrigin);
  }

  // What a chat's row can do, the same in the dated list and in Live now.
  const sessionMenu = {
    canFork,
    onFork: (sessionId: string) => {
      if (view === "chat" || navigate({ view: "chat" }, undefined, sidebarModalOrigin()))
        armFork(sessionId);
    },
    onCloseSession: requestClose,
  };
  const sessionActions = organization
    ? {
        archive: {
          isArchived: (sessionId: string) => archivedIds.has(sessionId),
          onToggle: (sessionId: string) =>
            void updateSessionMetadata(sessionId, { archived: !archivedIds.has(sessionId) }),
          pending: metadataPending,
        },
        organization: {
          isPinned: (sessionId: string) =>
            metadata.sessions.some((row) => row.session_id === sessionId && row.pinned),
          unreadOf: (sessionId: string) =>
            metadata.sessions.some((row) => row.session_id === sessionId && row.unread),
          colorOf,
          pending: metadataPending,
          onUnread: (sessionId: string) => {
            if (explicitVisit.current?.id === sessionId) explicitVisit.current = null;
            void metadata.update(sessionId, {
              unread: !metadata.sessions.some((row) => row.session_id === sessionId && row.unread),
            });
          },
          onColor: (sessionId: string, color: SessionColor | null) =>
            void metadata.update(sessionId, { color }),
          ...(sessionWindowsApi && !recovery && !staleWindow
            ? {
                onNewWindow: (sessionId: string) => void openSessionWindow(sessionId),
                newWindowPending: windowPending,
                newWindowErrorOf: (sessionId: string) => windowErrors.get(sessionId) ?? null,
              }
            : {}),
          ...(archives && assets && !recovery ? { onExport: revealSessionExport } : {}),
          ...(terminalEntries && rootsApi
            ? {
                onOpenTerminal: (sessionId: string) => openSessionTerminal(sessionId),
                canOpenTerminal: (sessionId: string) => terminalRoot(sessionId) !== null,
              }
            : {}),
          ...(projectsOn && !recovery && !staleWindow
            ? {
                // A chat in a project starts another in the same root: its worktree, or
                // the main checkout. An Also in chat's root is its first project's tree.
                newChatHere: (sessionId: string) => {
                  const root = roots.roots.get(sessionId);
                  if (!root || !codeFolders.some((row) => row.workspace_id === root.workspace_id))
                    return null;
                  // A removed, missing or not yet ready tree offers nothing: the server
                  // refuses a start there.
                  if (
                    root.worktree_id !== null &&
                    roots.worktrees.find((row) => row.worktree_id === root.worktree_id)?.state !==
                      "ready"
                  )
                    return null;
                  const place = {
                    workspace_id: root.workspace_id,
                    worktree_id: root.worktree_id,
                  };
                  return {
                    label: t(
                      place.worktree_id === null
                        ? "shell.new_chat_here.main"
                        : "shell.new_chat_here.worktree",
                    ),
                    onSelect: () => {
                      setDrawer(null);
                      setSessionActionNote("");
                      void startSessionInRef.current(place).then((code) => {
                        if (code !== null) setSessionActionNote(refusalText(code));
                      });
                    },
                  };
                },
              }
            : {}),
          onRename: (sessionId: string) => {
            setDrawer(null);
            setRenameSessionId(sessionId);
          },
          onPin: (sessionId: string) =>
            void metadata.update(sessionId, {
              pinned: !metadata.sessions.some((row) => row.session_id === sessionId && row.pinned),
            }),
        },
      }
    : null;
  const handedRow = (askerId: string, id: string): LiveNowRow => {
    const { onClose, ...row } = chatRow(
      liveNowSessions.find((session) => session.sessionId === id) ?? {
        sessionId: id,
        kind: "chat",
        state: "ready",
        title: lookups.titleOf(id),
        caption: "",
        line: "",
        stoppable: false,
      },
    );
    const { state, ...at } = handedFacts(
      handoverRecords.get(askerId)?.findLast((entry) => entry.sessionId === id),
      appSnapshot.sessions[id],
      sidebarSessions.find((listed) => listed.session_id === id)?.modified,
    );
    return {
      ...row,
      ...at,
      caption: tf("handover.by_chat", { chat: lookups.titleOf(askerId) }),
      ...(onClose && heldIds.has(id) ? { onClose } : {}),
      handed: { askerId, state, unread: lookups.unreadOf(id) },
    };
  };
  /** A chat's whole ⋯ menu; null in a window that does not organize its chats. */
  const chatMenu = (row: LiveNowRow): ReactNode => {
    const { sessionId, kind, onStop, onClose } = row;
    if (sessionId === undefined || !sessionActions) return null;
    // Handed-over work says itself when it ends. A mark set while it stood alone can still go.
    const wait = row.handed ? testWaitOf(sessionId) : liveTestWait(row);
    const testWait = row.handed && !wait?.marked ? undefined : wait;
    return (
      <SessionMenu
        sessionId={sessionId}
        {...sessionActions}
        {...(testWait ? { testWait } : {})}
        {...(onStop ? { onStop } : {})}
        {...(onClose ? { onClose } : {})}
        {...(kind === "chat" && onClose && canFork(sessionId)
          ? { onFork: () => sessionMenu.onFork(sessionId) }
          : {})}
      />
    );
  };
  /** What stands under a chat's row in either list: the chats it handed work to. */
  const handedOverOf = (askerId: string): ReactNode => {
    const ids = handedOver.under.get(askerId);
    if (!ids) return null;
    const key = `handed:${chats.keyOf(askerId)}`;
    const open = foldOpen(folds, key, false);
    return (
      <HandedOver
        askerId={askerId}
        asker={lookups.titleOf(askerId)}
        rows={ids.map((id) => handedRow(askerId, id))}
        open={open || ids.some((id) => onScreen.has(id))}
        nowMs={now}
        onToggle={() => setFolds((previous) => new Map(previous).set(key, !open))}
        menu={chatMenu}
      />
    );
  };
  const leftRail = (
    <LeftRail
      utilities={standalone ? null : utilityMenu}
      {...(!recovery
        ? {
            currentView: view,
            // The icon row's order: where work is read and steered first, then what is set up
            // once. The Bots section holds the Bots and their shared threads, so there is no Bots
            // or Bot threads icon; the Agents icon stays hidden while the team is in the rail.
            destinations: [
              "chat",
              ...(botsInRail ? ["kanban" as const] : []),
              ...(projectsOn ? ["projects" as const] : []),
              ...(vaultApi ? ["vault" as const] : []),
              ...(decisionApi ? ["decision" as const] : []),
              ...(routinesApi ? ["routines" as const] : []),
              ...(capabilitiesAvailable ? ["capabilities" as const] : []),
              ...(messagingApi ? ["messaging" as const] : []),
              ...(profileApi && !botsInRail ? ["agents" as const] : []),
            ] satisfies RailDestination[],
            ...(botsInRail && !botsAvailable ? { waiting: ["kanban" as const] } : {}),
            onNavigate: (destination: RailDestination, modalOrigin?: HTMLElement) => {
              if (destination === "vault") openVault("", modalOrigin);
              else if (destination === "bots" || destination === "kanban") {
                if (commandFor("bots.open", shellSnapshot, view).enabled)
                  navigate({ view: destination }, undefined, modalOrigin);
              } else navigate({ view: destination }, undefined, modalOrigin);
            },
            onNewConversation: handleNewSession,
            ...(newMenu ? { newMenu } : {}),
            newSession: {
              disabled: newChatBlocked,
              ...(newChatBlocked && view === "chat" ? { describedBy: "readiness-reason" } : {}),
            },
            live: (
              <LiveNow
                groups={handedOver.groups}
                nowMs={now}
                chatMenu={chatMenu}
                under={handedOverOf}
              />
            ),
            ...(railBotsOn
              ? {
                  bots: (
                    <BotsSection
                      tree={tree}
                      taskLabelOf={taskLabelOf}
                      worktrees={railCardWorktrees}
                      providerOf={chatAgentOf}
                      read={teamVaultId === null ? "no_vault" : railBots.read}
                      nowMs={now}
                      onFold={toggleFold}
                      // Each passes on the modal its control sits in (the rail as a drawer), as
                      // `onNavigate` above does: the Vault refuses to be left under an open modal
                      // that the navigation does not name.
                      onOpenBot={openBotMainChat}
                      onOpenChat={(id, modalOrigin) => {
                        if (navigate({ view: "chat" }, undefined, modalOrigin))
                          openSession(id, true);
                      }}
                      onShowBot={(bot, modalOrigin) => {
                        showBot(bot.bot_id, modalOrigin);
                      }}
                      onNewBot={(modalOrigin) => {
                        createSeq.current += 1;
                        setCreateRequest(createSeq.current);
                        if (!showBot(null, modalOrigin)) setCreateRequest(0);
                      }}
                      onManage={(modalOrigin) => {
                        showBot(null, modalOrigin);
                      }}
                      onRetry={railBots.retry}
                      threads={threadRows}
                      onOpenThread={(threadId, modalOrigin) => {
                        openThreadTab(threadId, modalOrigin);
                      }}
                      onNewThread={newThread}
                      {...(newThreadBlocked !== undefined ? { newThreadBlocked } : {})}
                    />
                  ),
                  chatsFold: {
                    open: foldOpen(folds, CHATS_FOLD, true),
                    onToggle: () => toggleFold(CHATS_FOLD),
                  },
                }
              : {}),
            workspace: {
              label: shellSnapshot.capabilities?.workspace.active?.name ?? "Vault",
              ...(shellSnapshot.capabilities?.workspace.active
                ? {
                    detail: `${
                      shellSnapshot.capabilities.workspace.active.policy === "existing_readonly"
                        ? "read-only"
                        : shellSnapshot.capabilities.workspace.active.policy
                    } ${
                      shellSnapshot.capabilities.workspace.active.kind === "code"
                        ? "project"
                        : "vault"
                    }`,
                  }
                : {}),
            },
            ...(shell
              ? {
                  onWorkspace: (modalOrigin?: HTMLElement) =>
                    navigate({ view: "settings", page: "workspaces" }, undefined, modalOrigin),
                }
              : {}),
          }
        : {})}
      onSearch={() => {
        setDrawer(null);
        setPaletteOpen(true);
      }}
    >
      {organization ? (
        <div className="session-organization">
          <ArchiveBar
            showArchived={showArchived}
            archivedCount={archivedCount}
            onToggle={() => setShowArchived((value) => !value)}
          />
          {metadata.error ? (
            <p role="status">
              {metadata.error === "conflict"
                ? t("shell.sessions.conflict")
                : "Session settings could not be loaded or saved."}{" "}
              <button type="button" className="btn txt sm" onClick={() => void metadata.reload()}>
                Reload
              </button>
            </p>
          ) : null}
          <MissingSessions
            records={missingListed}
            onUnpin={handleMissingUnpin}
            onRemove={(sessionId) => void handleMissingRemove(sessionId)}
            onOpen={openSidebarSession}
            pending={new Set([...metadata.pending, ...removingIds])}
            drafts={missingDrafts}
          />
        </div>
      ) : null}
      <SessionList
        groups={listGrouped.groups}
        other={listGrouped.other}
        listing={listingNote({ ...restSnapshot, sessions: sidebarSessions })}
        selectedId={selectedId}
        liveIds={heldIds}
        nowMs={now}
        {...(folderOf ? { folderOf } : {})}
        startedByViki={(sessionId) => vikiStartedIds.has(sessionId)}
        onOpen={openSidebarSession}
        dragRows={Boolean(organization)}
        rowContext={rowContext}
        testWaitOf={testWaitOf}
        menu={sessionMenu}
        under={handedOverOf}
        {...(sessionActions ?? {})}
      />
      {sessionActionNote ? (
        <p className="rail-status-note" role="status">
          {sessionActionNote}{" "}
          <button type="button" className="btn txt sm" onClick={() => setSessionActionNote("")}>
            Dismiss
          </button>
        </p>
      ) : null}
      {terminalStarting ? (
        <p className="rail-status-note" role="status">
          {terminalStarting}
        </p>
      ) : null}
    </LeftRail>
  );

  const routineRailProps = {
    sessions: appSnapshot.sessions,
    nowMs: now,
    onOpen: openRoutine,
    ...(routinesApi
      ? {
          onRunNow: async (item: RoutineItem) => {
            await routinesApi.run(item.routine_id, crypto.randomUUID(), item.current_revision);
            routinesStore?.refresh();
          },
        }
      : {}),
  };
  const botRoutineItems = botHere
    ? routinesSnapshot.items.filter((item) => botHere.bot.routine_ids.includes(item.routine_id))
    : [];
  const botRoutineRefreshKey = JSON.stringify(
    botRoutineItems.map((item) => [
      item.routine_id,
      item.current_revision,
      item.state_revision,
      openRuns(item),
      item.last_attempt,
    ]),
  );
  // The usage line names the next run only while the scheduler runs and is not paused. Keyed by
  // the joined stamps (ISO text has no "|"), so a streamed token hands Home the same array.
  const botNextRunKey =
    routinesSnapshot.scheduler?.state === "running" && !routinesSnapshot.scheduler.paused
      ? botRoutineItems
          .flatMap((item) => (item.state === "enabled" && item.next_run ? [item.next_run] : []))
          .join("|")
      : "";
  const botNextRuns = useMemo(
    () => (botNextRunKey === "" ? [] : botNextRunKey.split("|")),
    [botNextRunKey],
  );
  // Home's project reads. The hook behind them takes these through a ref, so what matters is that
  // they follow the clients, not the render.
  const botHomeProjects = useMemo(
    () =>
      projectsStore && rootsApi
        ? {
            refreshRoots: () => {
              void refreshRoots(rootsApi).catch(() => {});
            },
            nudge: (projectIds: readonly string[]) => projectsStore.nudge(projectIds),
            ...(pullsApi
              ? { taskCopy, askPulls: (projectId: string) => projectsStore.prChanged(projectId) }
              : {}),
          }
        : null,
    [projectsStore, rootsApi, pullsApi, taskCopy],
  );
  // A Bot's chat (main or task thread) with no thread tab in front has the Bot's Home; a thread
  // keeps its Participants and a plain chat keeps Up next.
  const botHomeShown = Boolean(botsApi && botHere && selectedId && railThreadId === null);
  // The chat's own rows already say it is a Bot's (`rowBotOwner`, `botNodeOf`) while `botHere`
  // waits for the Bots reads: Home then shows one loading line, not a plain chat's sections that
  // the Bot's Home would replace a moment later. `botGaveUp` ends it when the reads end without
  // a Bot.
  const botPending = Boolean(
    botsApi &&
      botsAvailable &&
      nav.view === "chat" &&
      selectedId &&
      railThreadId === null &&
      !botHere &&
      botGaveUp !== selectedId &&
      (rowBotOwner(selectedId) || botNodeOf(selectedId)),
  );
  // Home's cards come from the active vault only, as the Kanban view's own condition.
  const homeVault = vaultApi && activeVault?.kind === "vault" && !codeActive ? activeVault : null;
  // Keyed by its text: the rows are new objects each render, and the badge recounts per new map.
  const copiesKey = JSON.stringify(
    homeVault
      ? projectGroups
          .flatMap((group) => group.rows)
          .filter(
            (row) =>
              row.card?.vault_id === homeVault.workspace_id &&
              row.facts.card === true &&
              row.worktreeId !== null,
          )
          .map((row) => [row.card?.ref ?? "", copyFacts(row)] as const)
          .reverse() // The first row wins, as in `cardCopyRow`.
      : [],
  );
  const autoProjects = useMemo(
    () =>
      railBots.projects &&
      autoSlugs(
        railBots.projects.map((p) => [p.slug, p.workspace_id] as const),
        autoIds,
      ),
    [railBots.projects, autoIds],
  );
  const cardCopies = useMemo(
    () => new Map(JSON.parse(copiesKey) as [string, CardCopyFacts][]),
    [copiesKey],
  );
  // The Files tab's "Written by" section follows Home's Bot test and its vault test: the server
  // answers 409 for a Bot outside the open vault, so that Bot gets no section and no read.
  const writtenFor =
    botHomeShown &&
    botHere &&
    hasBotFiles(botsApi) &&
    botHere.bot.workspace_id === (homeVault?.workspace_id ?? activeWorkspaceId ?? "")
      ? { bot: botHere, api: botsApi }
      : null;

  // The Files tab's Explorer. Its four views' data are memoised on their real inputs: a streamed
  // token renders App again, and an object that is new each render would re-render the Explorer's
  // memoised bodies and their rows on every token.
  const explorerChatId = railThreadId === null ? selectedId : null;
  const chatReadPaths = useMemo(
    () => selectedDigest?.read.flatMap((entry) => (entry.path === null ? [] : [entry.path])) ?? [],
    [selectedDigest],
  );
  // The digest is rebuilt on every token; the marks follow the paths themselves.
  const changedPathsKey = chatChangedPaths.join("\n");
  const readPathsKey = chatReadPaths.join("\n");
  const marks = useMemo(
    () =>
      chatMarks(
        changedPathsKey === "" ? [] : changedPathsKey.split("\n"),
        readPathsKey === "" ? [] : readPathsKey.split("\n"),
      ),
    [changedPathsKey, readPathsKey],
  );
  // Marks stand only where the view's root is the chat's own root.
  const codeMarks = chatCodeFolder ? marks : null;
  const vaultMarks = selectedInVault ? marks : null;

  const wtId = chatCodeFolder === null ? (chatTree?.worktreeId ?? null) : null;
  const wtWorkspaceId = chatTree?.workspaceId ?? "";
  const wtName =
    projectWorkRow?.name ??
    roots.worktrees.find((row) => row.worktree_id === wtId)?.name ??
    roots.worktrees.find((row) => row.worktree_id === wtId)?.branch ??
    "";
  // The code views need a code client: the Explorer is never handed a placeholder to call.
  const chatFolderId =
    explorerChatId !== null && codeApi ? (chatFilesFolder?.workspace_id ?? null) : null;
  const chatFolderName = chatFilesFolder?.name ?? "";
  const chatFolderTrusted = chatFilesFolder?.policy === "ordinary";
  const chatFolderAvailable = chatFilesFolder?.root_available === true;
  const chatViewData = useMemo(
    () =>
      chatFolderId === null
        ? null
        : {
            workspaceId: chatFolderId,
            name: chatFolderName,
            trusted: chatFolderTrusted,
            available: chatFolderAvailable,
            marks: codeMarks,
            worktree:
              wtId === null ? null : { workspaceId: wtWorkspaceId, worktreeId: wtId, name: wtName },
          },
    [
      chatFolderId,
      chatFolderName,
      chatFolderTrusted,
      chatFolderAvailable,
      codeMarks,
      wtId,
      wtWorkspaceId,
      wtName,
    ],
  );

  const projectFolder = explorerChatId === null || !codeApi ? null : chatFilesFolder;
  const projectGroup = projectFolder
    ? projectGroups.find((group) => group.workspaceId === projectFolder.workspace_id)
    : undefined;
  const projectBase = useKeyed<ProjectViewData | null>(
    projectFolder && projectGroup
      ? JSON.stringify([
          projectFolder.workspace_id,
          projectGroup.name,
          projectGroup.trusted,
          projectGroup.protection !== undefined,
          projectGroup.gone,
          projectFolder.root_available,
          projectGroup.main?.branch ?? null,
          projectGroup.main?.changes ?? null,
          projectGroup.main?.truncated ?? null,
          wtId,
          projectGroup.rows.map((row) => [row.worktreeId, row.name, row.stage]),
        ])
      : "",
    () =>
      projectFolder && projectGroup
        ? {
            workspaceId: projectFolder.workspace_id,
            name: projectGroup.name,
            trusted: projectGroup.trusted,
            guarded: projectGroup.protection !== undefined,
            available: projectFolder.root_available && !projectGroup.gone,
            marks: null,
            main: projectGroup.main
              ? {
                  branch: projectGroup.main.branch,
                  changes: projectGroup.main.changes,
                  truncated: projectGroup.main.truncated,
                }
              : null,
            worktrees: projectGroup.rows.flatMap((row): WorktreeLine[] =>
              row.kind === "worktree" && row.worktreeId !== null
                ? [
                    {
                      workspaceId: row.workspaceId,
                      worktreeId: row.worktreeId,
                      name: row.name,
                      note: stageLabel(row.stage),
                      here: row.worktreeId === wtId,
                    },
                  ]
                : [],
            ),
          }
        : null,
  );
  const projectMarks =
    projectBase !== null && chatCodeFolder?.workspace_id === projectBase.workspaceId
      ? codeMarks
      : null;
  const projectViewData = useMemo(
    () => (projectBase === null ? null : { ...projectBase, marks: projectMarks }),
    [projectBase, projectMarks],
  );

  // Vault: the open vault's notes, lettered from the one rails read.
  const railsChanges = rails?.changes;
  const vaultChangeRows = useMemo(() => vaultRows(railsChanges, []), [railsChanges]);
  const vaultLetterMap = useMemo(
    () => vaultLetters(vaultChangeRows?.rows ?? []),
    [vaultChangeRows],
  );
  const vaultChangesNow = vaultChangeState(rails, restSnapshot.railsStatus, vaultChangeRows);
  const openVaultView =
    vaultApi && !recovery && activeVault?.kind === "vault" && activeVault.root_available
      ? activeVault
      : null;
  const vaultViewId = openVaultView?.workspace_id ?? null;
  const vaultViewName = openVaultView?.name ?? "";
  const vaultViewData = useMemo(
    () =>
      vaultApi && vaultViewId !== null
        ? {
            workspaceId: vaultViewId,
            name: vaultViewName,
            api: vaultApi,
            letters: vaultLetterMap,
            changes: vaultChangesNow,
            marks: vaultMarks,
          }
        : null,
    [vaultApi, vaultViewId, vaultViewName, vaultLetterMap, vaultChangesNow, vaultMarks],
  );

  // Bot: the Bot of a chat in the open vault (`writtenFor`'s test, without its files route).
  const botViewHere =
    botHomeShown &&
    botHere &&
    botHere.bot.workspace_id === (homeVault?.workspace_id ?? activeWorkspaceId ?? "")
      ? botHere
      : null;
  const botViewId = botViewHere?.botId ?? null;
  const botViewName = botViewHere ? botName(botViewHere.bot) : "";
  const botMemoryKept: "vault" | "app" = activeVault?.policy === "ordinary" ? "vault" : "app";
  const botMemoryVaultId = activeVault?.workspace_id ?? null;
  const botMemory = useMemo(
    () =>
      botMemoryApi && botMemoryVaultId !== null && botViewId !== null
        ? {
            api: botMemoryApi,
            workspaceId: botMemoryVaultId,
            botId: botViewId,
            kept: botMemoryKept,
          }
        : null,
    [botMemoryApi, botMemoryVaultId, botViewId, botMemoryKept],
  );
  const heldLines = heldWorktrees(roots.worktrees, botViewId).map(
    (wt): WorktreeLine => ({
      workspaceId: wt.workspace_id,
      worktreeId: wt.worktree_id,
      name: wt.name ?? wt.branch,
      note: (() => {
        const held = projectRowOf(wt.worktree_id);
        return held ? stageLabel(held.stage) : "";
      })(),
      here: false,
    }),
  );
  const botWorktrees = useKeyed(JSON.stringify(heldLines), () => heldLines);
  const botData = useMemo(
    () =>
      botViewId === null
        ? null
        : {
            name: botViewName,
            memory: botMemory,
            skills: nativeAssetsApi ?? null,
            letters: botMemoryKept === "vault" ? vaultLetterMap : NO_LETTERS,
            changes: botMemoryKept === "vault" ? vaultChangesNow : ("listed" as const),
            marks: botMemoryKept === "vault" ? vaultMarks : null,
            worktrees: botWorktrees,
          },
    [
      botViewId,
      botViewName,
      botMemory,
      nativeAssetsApi,
      botMemoryKept,
      vaultLetterMap,
      vaultChangesNow,
      vaultMarks,
      botWorktrees,
    ],
  );

  const hasChatView = chatViewData !== null;
  const hasProjectView = projectViewData !== null;
  const hasVaultView = vaultViewData !== null && explorerChatId !== null;
  const hasBotView = botData !== null && explorerChatId !== null;
  const explorerInput = useMemo(
    (): ViewInput => ({
      chat: hasChatView,
      project: hasProjectView,
      vault: hasVaultView,
      bot: hasBotView,
    }),
    [hasChatView, hasProjectView, hasVaultView, hasBotView],
  );
  const explorerViewStates = useMemo(() => explorerViews(explorerInput), [explorerInput]);
  const explorerChoiceNow = explorerChatId
    ? explorerChoice(explorerMemory, explorerChatId, explorerInput)
    : null;

  // Renderless and rendered beside `{palette}` in both returns, not in a sidebar slot some views
  // drop, so a view switch does not restart its read. Its key is prefixed, as its siblings' are:
  // two siblings with one key remount each other in a loop.
  const kanbanCount =
    botsAvailable && vaultApi && homeVault ? (
      <KanbanNeedsCount
        copies={cardCopies}
        autoProjects={autoProjects}
        key={`needs-count:${homeVault.workspace_id}`}
        api={vaultApi}
        workspaceId={homeVault.workspace_id}
        bots={railBots.bots ?? []}
        asking={askingSessions}
        awaitingStart={awaitingStart.get(homeVault.workspace_id)}
        changes={appSnapshot.kanban?.[homeVault.workspace_id] ?? 0}
        online={online}
        heal={healFor(homeVault.workspace_id)}
        onNeeds={(cards) => setCardNeeds(cards ?? [])}
        onTitles={setCardTitles}
      />
    ) : null;
  async function requestDesktopNotices(): Promise<void> {
    if (noticeInFlight.current) return;
    noticeInFlight.current = true;
    setNoticePending(true);
    setNoticeError(null);
    try {
      let permission: Awaited<ReturnType<typeof notifier.request>>;
      try {
        permission = await notifier.request();
      } catch {
        setNoticeError("shell.needs_you.notice_request_failed");
        return;
      }
      if (permission !== "granted") {
        setNoticeError(`routines.controls.permission_${permission}`);
        return;
      }
      try {
        await shellStore.patch({ "notifications.enabled": true });
      } catch {
        setNoticeError("routines.controls.save_failed");
      }
    } finally {
      noticeInFlight.current = false;
      setNoticePending(false);
    }
  }
  const pinnedNeeds = (
    <NeedsYou
      total={liveNow.attention}
      urgent={needing.some((row) => row.kind !== "thread" && row.kind !== "proposal")}
      {...(decisionApi && !recovery ? { onDecide: () => openDecision() } : {})}
      footer={
        liveNow.attention > 0 && !routineControls.notificationsEnabled && !noticeDismissed ? (
          <>
            <p>{tf("shell.needs_you.notice_footer", {})}</p>
            <button
              type="button"
              className="btn alt sm"
              disabled={noticePending}
              onClick={() => void requestDesktopNotices()}
            >
              {tf("shell.needs_you.notice_on", {})}
            </button>
            <button type="button" className="btn txt sm" onClick={() => setNoticeDismissed(true)}>
              {tf("shell.needs_you.notice_later", {})}
            </button>
            {noticeError ? <p role="alert">{t(noticeError)}</p> : null}
          </>
        ) : null
      }
    />
  );
  // A provider handoff keeps the source's inventory on screen, but its skills don't
  // belong in the destination's draft. Recheck the target and read fresh text on click.
  function skillDraft(id: string) {
    const entry = editors.getSnapshot().editors[id];
    if (
      !chatViewShown ||
      archiveOpen ||
      handoffBlocked ||
      CHAT_CAPABILITIES[selectedAgent].skills !== "text" ||
      (selectedId
        ? !selectedView?.synced || selectedView.closed
        : railChatId !== id || !mintedRef.current.has(id)) ||
      nextAgents.has(id) ||
      // The initial empty chat has an editor ID before it has a tab.
      (drawnPanes && focusedGroup(panes.layout).active !== selectedTab) ||
      !composerTargetMatches(id, selectedId) ||
      sendingKeys.current.has(id) ||
      archivingNow.current.has(id) ||
      (entry?.status !== "saved" && entry?.status !== "saving") ||
      composerBlockedReason(entry)
    )
      return null;
    return entry;
  }
  function insertSkill(id: string, mention: string): boolean {
    const entry = skillDraft(id);
    if (!entry) return false;
    const separator = entry.text && !/\s$/.test(entry.text) ? " " : "";
    // A skill mention starts the prompt. A request to read a vault file stays in prose.
    const text = mention.startsWith("/")
      ? `${mention} ${entry.text}`
      : `${entry.text}${separator}${mention} `;
    if (!draftFits(text)) {
      setRefusalNote("Shorten this message to leave room for the skill.");
      return false;
    }
    editors.edit(id, text);
    if (drawer === "right") setDrawer(null);
    focusedMessageBox()?.focus();
    return true;
  }
  // The Connectors tab's Bot: the one whose MCP switches gate the chat in front (`gateBot`).
  const frontBotId = gateBot && gateBot.sessionId === selectedId ? gateBot.botId : null;
  // A relative .claude path only makes sense at this vault's root. Wait for complete
  // project coverage and matching launch and registration data before offering it.
  const vaultSkillKey = JSON.stringify([activeWorkspaceEpoch, railChatId]);
  const vaultSkills =
    nativeAssetsApi &&
    railChatId &&
    agentReady(selectedAgent) &&
    !staleWindow &&
    !handoffActive &&
    !handoffAgent &&
    !frontBotId &&
    !botHere &&
    !botPending &&
    !botChatIds.has(railChatId) &&
    frontThreadTab === null &&
    !selectedView?.info?.code_copy &&
    roots.rootsComplete &&
    !chatRoot &&
    !draftProjects.choices.has(railChatId) &&
    shellSnapshot.capabilitiesStatus === "ready" &&
    shellSnapshot.workspacesStatus === "ready" &&
    shellSnapshot.capabilities?.workspace.active?.kind === "vault" &&
    !shellSnapshot.capabilities.workspace.chat_only &&
    !shellSnapshot.capabilities.workspace.shared_scratch &&
    !shellSnapshot.workspaces?.chat_only &&
    activeVault?.kind === "vault" &&
    activeVault.workspace_id === activeWorkspaceId &&
    activeVault.persistent &&
    activeVault.root_available &&
    activeVault.bootstrap !== "pending" &&
    skillDraft(railChatId) ? (
      <VaultSkillReferences
        key={vaultSkillKey}
        agent={selectedAgent}
        api={nativeAssetsApi}
        workspaceId={activeVault.workspace_id}
        insert={(request) => {
          const current = shellStore.getSnapshot();
          if (
            activeWorkspaceGeneration.current === activeWorkspaceEpoch &&
            current.workspaces === shellSnapshot.workspaces &&
            current.capabilities === shellSnapshot.capabilities
          )
            insertSkill(railChatId, request);
        }}
      />
    ) : null;
  // A Decision suggestion is scoped to the chat in view. Cancel its lookup even on a
  // temporary change of target so reopening the panel cannot revive a stale suggestion.
  const skillLookup = useRef<AbortController | null>(null);
  const skillTarget = vaultSkills && launcherPanelOpen ? vaultSkillKey : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancel on a change of target.
  useLayoutEffect(() => () => skillLookup.current?.abort(), [skillTarget]);
  async function draftSuggestedSkill(action: ItemAction): Promise<boolean> {
    const id = action.session_id;
    if (
      !id ||
      id !== selectedId ||
      !selectedView?.synced ||
      selectedView.closed ||
      !action.text?.startsWith("/") ||
      handoffAgent ||
      handoffActive ||
      chatRoot ||
      !roots.rootsComplete ||
      !composerTargetMatches(id, id)
    )
      return false;
    if (CHAT_CAPABILITIES[chatAgentOf(id)].skills === "commands") {
      // The command goes in a box the user can see. The next render has it in front.
      if (chatCovered) select(id);
      return appendToDraft(action.text, id);
    }
    if (!skillTarget || !nativeAssetsApi || !activeWorkspaceId) return false;
    skillLookup.current?.abort();
    const controller = new AbortController();
    skillLookup.current = controller;
    const catalog = await readVaultSkills(
      nativeAssetsApi,
      activeWorkspaceId,
      controller.signal,
    ).catch(() => null);
    const skill = catalog?.skills.find(({ name }) => action.text === `/${name}`);
    return !!skill && !controller.signal.aborted && insertSkill(id, skill.request);
  }
  const frontBotProfileId = frontBotId
    ? (railBots.bots?.find((row) => row.bot_id === frontBotId)?.profile_id ??
      (botHere?.botId === frontBotId ? botHere.bot.profile_id : null))
    : null;
  // With a thread's own tab focused the sidebar is about the thread (`railThreadId`): Home holds
  // its participants, and Connectors and Files say a thread has none of a chat's rows. Options
  // come from the Bots list the rail already holds; until it loads, the thread's own members.
  const railThread = threadInVault(railThreadId ?? undefined);
  const participantOptions =
    railThread && typeof teamVaultId === "string" && railBots.bots
      ? threadOptions(railThread, threadMembers(railBots.bots, teamVaultId))
      : (railThread?.members ?? []);
  // The Work tab's code slot: `workRow` (above the status bar) is the chat's worktree with
  // its stage, main button and branch; else the project whose main checkout the chat works in.
  // The folder itself is in Files.
  const workAction = workRow?.action ?? null;
  // The base reads as the tree's base does (`branchTree`'s baseName: the main checkout's branch, else
  // the base without its remote); the oid's digits only until the project's git is read.
  const workBase = workRow
    ? (treeGroup?.main?.branch ??
      (treeGroup?.base
        ? baseBranch({ name: treeGroup.base, remote: treeGroup.baseRemote ?? null, oid: null })
        : roots.worktrees
            .find((row) => row.worktree_id === workRow.worktreeId)
            ?.base_oid.slice(0, 12)))
    : undefined;
  const workArrows = workRow?.facts.git ? arrowWords(workRow.facts.git) : "";
  // The card's reason line reads the worktree's pull request: its number, its failed-check count
  // and its review decision, never GitHub's own text.
  const workPullRow = workRow?.worktreeId
    ? projectsSnapshot.pulls?.get(workRow.workspaceId)?.byWorktree.get(workRow.worktreeId)
    : undefined;
  const workPullJson = workPullRow && "pull" in workPullRow ? workPullRow.pull : null;
  const workPullWhy = workPullJson
    ? {
        state: workPullJson.state,
        number: workPullJson.number,
        failed: pullSummary(workPullJson).failed,
        decision: workPullJson.review_decision,
      }
    : null;
  const workReason = workRow ? workWhy(workRow.facts, workRow.stage, workPullWhy) : null;
  const workSummary = workRow ? (
    <section className="rail-worktree" aria-label={workRow.name}>
      <div className="rail-worktree-head">
        <button
          type="button"
          className="btn txt sm"
          onClick={() =>
            workRow.worktreeId &&
            openProjectsPage({
              kind: "worktree",
              workspaceId: workRow.workspaceId,
              worktreeId: workRow.worktreeId,
            })
          }
        >
          {workRow.name}
        </button>
        <StageMark stage={workRow.stage} />
      </div>
      {workRow.branch && workBase ? (
        <p className="rail-worktree-branch">
          {tf("projects.line.from", { branch: workRow.branch, base: workBase })}
          {workArrows ? (
            <>
              {" · "}
              <span className="work-arrows">{workArrows}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {workReason !== null ? <p className="rail-worktree-branch">{workReason}</p> : null}
      {workAction?.kind === "waiting_checks" || workAction?.kind === "waiting_review" ? (
        // GitHub is the one to act: words, as the tree's row shows them, not a button.
        <p className="rail-worktree-branch">{actionLabel(workAction)}</p>
      ) : workAction && actionLabel(workAction) !== "" ? (
        <button
          type="button"
          className="btn alt sm"
          onClick={() => {
            // Clean up and Remove from list answer on the worktree's page, where their words show.
            if (
              (workAction.kind === "clean_up" || workAction.kind === "remove_from_list") &&
              workRow.worktreeId
            )
              openProjectsPage({
                kind: "worktree",
                workspaceId: workRow.workspaceId,
                worktreeId: workRow.worktreeId,
              });
            else if (
              !overview &&
              !terminalFocused &&
              (workAction.kind === "open_chat" ||
                workAction.kind === "answer_in_chat" ||
                workAction.kind === "commit_in_chat")
            ) {
              // A shared checkout can have other running chats. Keep this action in the current one.
              if (drawer === "right") setDrawer(null);
              if (railChatId && aboutTitle !== null) showChat(railChatId);
              else focusedMessageBox()?.focus();
            } else projectAction(workAction, { workspaceId: workRow.workspaceId, row: workRow });
          }}
        >
          {actionLabel(workAction)}
        </button>
      ) : null}
    </section>
  ) : workMain ? (
    <p className="rail-main-checkout">
      {tf("projects.work.main_checkout", { project: workMain.name })}
    </p>
  ) : null;
  const workCode = workSummary && (
    <>
      {checkout && workChoices.length > 1 && (
        <WorkCheckoutPicker
          choices={workChoices}
          value={checkout.key}
          onChange={(key) => setWorkSelection({ scope: workScope, key })}
        />
      )}
      {workSummary}
    </>
  );
  const setFold = (key: string, open: boolean): void =>
    setFolds((previous) => new Map(previous).set(key, open));
  const workWorktreeId = workRow?.worktreeId ?? null;
  // Main and worktree reads are scoped to the checkout on screen. Remount on a
  // registration change even if the workspace id has not changed.
  const workRegistration = codeFolderKey(workFolder ?? null);
  const workPull =
    pullsApi && treeReadable && workRow && workWorktreeId ? (
      <WorkPullRequest
        read={projectsSnapshot.pulls?.get(workRow.workspaceId)}
        worktreeId={workWorktreeId}
        nowMs={now}
        onOpenUrl={viki.actions.openUrl}
        onRetry={pullRefresh.retry}
      />
    ) : pullsApi && treeReadable && workMain ? (
      <MainCheckoutPull
        key={`pull:${workRegistration}:${workSubject}`}
        api={pullsApi}
        workspaceId={workMain.workspace_id}
        shown={workShown}
        cue={workCue}
        nowMs={now}
        onOpenUrl={viki.actions.openUrl}
      />
    ) : null;
  const workBranch =
    reviewApi && treeReadable && treeProjectId ? (
      <WorkBranch
        key={`changes:${workRegistration}:${workWorktreeId}:${workSubject}`}
        api={reviewApi}
        workspaceId={treeProjectId}
        worktreeId={workWorktreeId}
        shown={workShown}
        reloadKey={workCue}
        folds={folds}
        onFold={setFold}
        nowMs={now}
        onOpenChanges={(path) => {
          if (workWorktreeId)
            openProjectsPage({
              kind: "worktree",
              workspaceId: treeProjectId,
              worktreeId: workWorktreeId,
            });
          else openFolderCode(workMain, path, true);
        }}
      />
    ) : null;
  // The project-wide tree is available only in Overview.
  // Keyed by project so "Show N more" starts shut when the chat in front moves to another one.
  // Built only while the tab is the selected one and the sidebar is on screen: `workShown` would
  // unmount the section (and its look) for a hidden window or a collapsed sidebar. The fold state is
  // App's (`folds`), so it survives the section's absence.
  const workTree =
    treeGroup && overview && rightPanelShown ? (
      <BranchTree
        key={treeGroup.workspaceId}
        project={treeGroup.name}
        terminal={terminalFocused}
        tree={branchTree({
          group: treeGroup,
          worktrees: roots.worktrees,
          pulls: projectsSnapshot.pulls?.get(treeGroup.workspaceId),
          hereId: hereRow?.worktreeId ?? null,
          healthFailed: projectsSnapshot.health?.get(treeGroup.workspaceId)?.status === "failed",
          bots: railBots.bots ?? [],
          chatsIn: chatsInWorktreeRef.current,
        })}
        open={foldOpen(folds, TREE_FOLD, true)}
        onToggle={() => setFold(TREE_FOLD, !foldOpen(folds, TREE_FOLD, true))}
        onOpenChat={openChatFromProjects}
        onOpenPage={(worktreeId) =>
          openProjectsPage({ kind: "worktree", workspaceId: treeGroup.workspaceId, worktreeId })
        }
        onRetry={() => projectsStore?.gitChanged(treeGroup.workspaceId)}
      />
    ) : null;
  // The vault chat's Overview slots. `notes` is set only when the section would draw, so a vault whose
  // changed list is missing keeps the "N uncommitted" line the tab falls back to.
  const vaultChanges =
    overview && vaultWork && rails && gitObservation.state === "known" ? rails.changes : undefined;
  // Only Git knows whether a file this chat edited is new or has since been deleted.
  const vaultActivity = useMemo(() => {
    const rows = vaultRows(vaultChanges, terminalFocused ? [] : chatChangedPaths)?.rows ?? [];
    return {
      listed: rows.length,
      added: rows
        .filter(
          (row) =>
            row.mine &&
            (row.change === "added" || row.change === "untracked") &&
            /\.md$/i.test(row.path),
        )
        .map((row) => row.path),
      deleted: new Set(rows.filter((row) => row.change === "deleted").map((row) => row.path)),
    };
  }, [vaultChanges, terminalFocused, chatChangedPaths]);
  const vaultNotes =
    vaultChanges !== undefined && (gitObservation.dirty ?? 0) > 0 && vaultActivity.listed > 0 ? (
      <VaultChanges
        changes={vaultChanges}
        dirty={gitObservation.dirty}
        git={gitObservation}
        mine={terminalFocused ? [] : chatChangedPaths}
        nowMs={now}
        onOpenNote={(path) => {
          openVaultNote(path);
        }}
        onOpenFolder={(folder) => openVault(folder)}
        open={foldOpen(folds, NOTES_FOLD, true)}
        onToggle={() => setFold(NOTES_FOLD, !foldOpen(folds, NOTES_FOLD, true))}
      />
    ) : null;
  const sharedRows =
    overview && vaultWork && !terminalFocused
      ? sharedWorkspaceIds.flatMap((id) => {
          if (!codeFolders.some((folder) => folder.workspace_id === id && shareable(folder)))
            return [];
          const group = projectGroups.find((row) => row.workspaceId === id);
          const worktrees = group?.rows.filter((row) => row.kind === "worktree") ?? [];
          return group
            ? [
                {
                  workspaceId: id,
                  name: group.name,
                  main: group.main ?? null,
                  worktrees: worktrees.length,
                  needYou: worktrees.filter((row) => row.stage === "needs_you").length,
                },
              ]
            : [];
        })
      : [];
  // Keep chat-specific panels labelled even when the terminal covers the chat.
  const terminalPanel = terminalFocused && (rightRailPanel === "work" || overview);
  const aboutTitle = terminalPanel
    ? focusedTerminal
      ? `${focusedTerminal.label} · ${terminalWhere(focusedTerminal)}`
      : null
    : frontThreadTab === null &&
        selectedId !== null &&
        focusedTab !== null &&
        (fileOf(panes.layout.files, focusedTab) ||
          (isTerminalTab(focusedTab) && tabDrawn(focusedTab)))
      ? sessionLabel(selectedId, restSnapshot.sessions, metadata.sessions)
      : null;
  const plainHome =
    homeShown &&
    railThreadId === null &&
    !botHomeShown &&
    !botPending &&
    selectedView !== undefined;
  const botRail = railThreadId !== null || botHomeShown || botPending;
  const workBot =
    railThreadId === null && botViewHere
      ? (railBotRows?.find(
          (bot) => bot.bot_id === botViewHere.botId && bot.workspace_id === teamVaultId,
        ) ?? botViewHere.bot)
      : null;
  const rightRail = (
    <RightRail pinned={pinnedNeeds} about={aboutTitle}>
      <RailTabs
        id={codeRailId}
        selected={rightRailPanel}
        onSelect={selectRightRail}
        {...(hereRow?.stage === "needs_you" ? { marks: { work: <NeedsMark /> } } : {})}
        home={
          <HomeTab
            activity={
              railThreadId !== null ? (
                railThread ? (
                  <ThreadParticipants
                    thread={railThread}
                    options={participantOptions}
                    canStart={typeof teamVaultId === "string"}
                    stateOf={(option) => {
                      // A Bot that is not a member of this thread has no state in it.
                      const member = railThread.members.find((row) => row.key === option.key);
                      if (!member) return null;
                      const held = member.sessionId
                        ? appSnapshot.sessions[member.sessionId]
                        : undefined;
                      return (held && !held.closed ? chatState(held, lookups) : null) ?? "ready";
                    }}
                    onToggle={(threadId, option) => botThreads.toggle(threadId, option)}
                    onOpenChat={(id) => {
                      if (navigate({ view: "chat" })) openSession(id, true);
                    }}
                  />
                ) : null
              ) : botHere && botHomeShown && rightRailPanel === "home" ? (
                // RailTabs keeps every panel mounted, so the selected-panel test is what stops
                // Home's read while Work, Connectors or Files is in front.
                <BotHome
                  key={botHere.botId}
                  bot={botHere.bot}
                  role={botHere.role ?? ""}
                  status={botStatus(botHere.bot, teamLive, teamVaultId ?? null)}
                  {...(homeVault && vaultApi ? { api: vaultApi } : {})}
                  workspaceId={homeVault?.workspace_id ?? activeWorkspaceId ?? ""}
                  {...(botsApi ? { botsApi } : {})}
                  changes={appSnapshot.kanban?.[homeVault?.workspace_id ?? ""] ?? 0}
                  online={online}
                  heal={homeVault ? healFor(homeVault.workspace_id) : null}
                  awaitingStart={homeVault ? awaitingStart.get(homeVault.workspace_id) : undefined}
                  refreshKey={botRoutineRefreshKey}
                  write={writeScope && vaultApi ? { api: vaultApi, ...writeScope } : null}
                  autoIds={autoIds}
                  autoVault={vaultAutoOn(shellSnapshot, homeVault?.workspace_id)}
                  onWake={wakeBot}
                  onResume={resumeCard}
                  {...(homeVault
                    ? { cardCopy: (ref: string) => shownCardCopy(homeVault.workspace_id, ref) }
                    : {})}
                  asking={askingSessions}
                  {...(cardLineApi && homeVault
                    ? {
                        onStartCard: (card: KanbanCard, botId: string, wake?: true) =>
                          startCardLine(homeVault.workspace_id, card, botId, undefined, wake),
                        onReleaseCard: (card: KanbanCard) =>
                          releaseCard(homeVault.workspace_id, card),
                      }
                    : {})}
                  {...(botActivityMemory ? { memory: botActivityMemory } : {})}
                  usage={Boolean(botUsageApi)}
                  // Home's own reads run only while it is on screen (`homeShown`: Home selected,
                  // sidebar open and not collapsed, window visible). The clients are App's own
                  // objects, never rebuilt here: Home's reads restart when one changes identity.
                  shown={homeShown}
                  cue={cue}
                  {...(projectsOn && botHomeProjects
                    ? {
                        work: {
                          groups: projectGroups,
                          pulls: projectsSnapshot.pulls,
                          health: projectsSnapshot.health,
                          ...botHomeProjects,
                          onOpenWorktree: (workspaceId: string, worktreeId: string) =>
                            openProjectsPage({ kind: "worktree", workspaceId, worktreeId }),
                        },
                      }
                    : {})}
                  {...(composerApi && normalMode && !hasOwnAccount(composerAgent)
                    ? { accountApi: composerApi }
                    : {})}
                  {...(botLearningApi ? { learningApi: botLearningApi } : {})}
                  nextRuns={botNextRuns}
                  labelOf={(id) =>
                    restSnapshot.sessions.some((row) => row.session_id === id) ||
                    metadata.sessions.some((item) => item.session_id === id)
                      ? sessionLabel(id, restSnapshot.sessions, metadata.sessions)
                      : null
                  }
                  folds={folds}
                  onFold={setFold}
                  {...(routinesStore && botRoutineItems.length > 0
                    ? {
                        routines: (
                          <RoutinesRail
                            title={t("bots.activity.routines")}
                            snapshot={{ ...routinesSnapshot, items: botRoutineItems }}
                            {...routineRailProps}
                            onShowAll={() => showBot(botHere.botId)}
                          />
                        ),
                      }
                    : {})}
                  onOpenSeat={(seat) => {
                    if (showBot(null)) setSeatRequest(seat);
                  }}
                  onShowBot={(section, origin) => {
                    if (showBot(botHere.botId, origin) && section === "usage")
                      setBotsSection("usage");
                  }}
                  // Both go through `navigate` and `openSession`, the guarded path Kanban's Open
                  // chat uses, never a chat sink directly.
                  onOpenChat={(id) => {
                    if (navigate({ view: "chat" })) openSession(id, true);
                  }}
                  onOpenSession={(id) => {
                    if (navigate({ view: "chat" })) openSession(id, true);
                  }}
                  onOpenNote={openVaultNote}
                  onOpenKanban={() => {
                    if (commandFor("bots.open", shellSnapshot, view).enabled)
                      navigate({ view: "kanban" });
                  }}
                />
              ) : botPending ? (
                <p className="rail-empty" role="status">
                  {t("bots.home.loading")}
                </p>
              ) : null
            }
            {...(plainHome && wholeView
              ? {
                  chat: (
                    <ChatHome
                      view={wholeView}
                      work={selectedId ? lookups.workOf?.(selectedId) : undefined}
                      runsOn={selectedId ? chatRunsOn(selectedId).runsOn : null}
                      nowMs={now}
                      outlineOpen={foldOpen(folds, OUTLINE_FOLD, true)}
                      onToggleOutline={() =>
                        setFold(OUTLINE_FOLD, !foldOpen(folds, OUTLINE_FOLD, true))
                      }
                      onJump={(turnId) => {
                        setDrawer(null);
                        if (chatCovered && selectedId) select(selectedId);
                        setTurnJump({ turnId, request: Date.now() });
                      }}
                    />
                  ),
                }
              : {})}
            agents={
              botRail ? null : (
                <section
                  className="rail-agents"
                  ref={agentsList}
                  tabIndex={-1}
                  aria-label={`${identity.assistantName} and subagents`}
                >
                  <div className="rail-agents-head">
                    <span className="lbl">{`${identity.assistantName} and subagents`}</span>
                    {agentsCount ? <span className="rail-agents-count">{agentsCount}</span> : null}
                  </div>
                  <AgentRuns
                    sessions={appSnapshot.sessions}
                    selectedId={selectedId}
                    labelOf={(id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions)}
                    nowMs={now}
                    reviewed={reviewedRuns}
                    onReviewed={markReviewed}
                    onJump={jumpToRun}
                    {...(plainHome ? { shells: shellRows(appSnapshot.sessions) } : {})}
                    api={subagentsApi}
                    runs={runsApi}
                    stops={stops}
                    requests={requests}
                    onDecide={decideRequest}
                    handedOver={
                      handovers
                        ? {
                            chats: chats.each,
                            records: handoverRecords,
                            titleOf: (id, card) =>
                              sessionLabel(id, restSnapshot.sessions, metadata.sessions, card),
                            onOpen: openHandover,
                            onStop: handovers.stop,
                          }
                        : undefined
                    }
                  />
                  <details className="agents-library">
                    <summary className="lbl">
                      {`Library · ${agents.length} subagent${agents.length === 1 ? "" : "s"}`}
                    </summary>
                    <AgentsSection
                      agents={agents}
                      running={running}
                      vikiOnline={online}
                      nowMs={now}
                    />
                  </details>
                </section>
              )
            }
            betweenChats={
              betweenChatsApi && !recovery && !botRail ? (
                <BetweenChats
                  api={betweenChatsApi}
                  labelOf={(id) => sessionLabel(id, restSnapshot.sessions, metadata.sessions)}
                  onOpen={(id) => {
                    if (navigate({ view: "chat" })) openSession(id, true);
                  }}
                  nowMs={now}
                />
              ) : null
            }
            upNext={
              botRail ? null : (
                <UpNextSection
                  routines={
                    routinesStore ? (
                      <RoutinesRail
                        snapshot={routinesSnapshot}
                        {...routineRailProps}
                        onShowAll={() => navigate({ view: "routines" })}
                      />
                    ) : null
                  }
                />
              )
            }
          />
        }
        work={
          botRail && !terminalFocused && !overview ? (
            workShown && teamVaultId && (railThread || workBot?.workspace_id === teamVaultId) ? (
              <BotWork
                key={teamVaultId}
                workspaceId={teamVaultId}
                bot={workBot}
                bots={railBotRows ?? []}
                thread={railThread ?? null}
                sessionId={railThread ? null : selectedId}
                status={
                  railThread
                    ? railThread.phase
                    : workBot
                      ? botStatus(workBot, teamLive, teamVaultId).text
                      : ""
                }
                titleOf={lookups.titleOf}
                worktrees={railCardWorktrees}
                projects={
                  botHomeProjects ? { ...botHomeProjects, pulls: projectsSnapshot.pulls } : null
                }
                usage={botUsageApi}
                cue={
                  railThread
                    ? `${railThread.id}:${railThread.messages.length}:${railThread.phase}`
                    : cue
                }
                changes={appSnapshot.kanban?.[teamVaultId] ?? 0}
                openChat={(id) => {
                  if (workBot && id === workBot.chat_session_id) openBotMainChat(workBot);
                  else if (navigate({ view: "chat" })) openSession(id, true);
                }}
                openWorktree={(workspaceId, worktreeId) =>
                  openProjectsPage({ kind: "worktree", workspaceId, worktreeId })
                }
              />
            ) : workShown ? (
              <p className="rail-empty">
                {botPending ? "Loading Bot work…" : "Bot work unavailable."}
              </p>
            ) : null
          ) : overview ? null : workCode ? (
            <WorkTab code={workCode} pull={workPull} branch={workBranch} />
          ) : (
            <p className="rail-empty">
              {terminalFocused
                ? !focusedTerminal
                  ? t("terminals.starting")
                  : terminalMain?.kind === "vault"
                    ? "This terminal started in the vault. Open Overview for vault changes."
                    : "This terminal’s checkout is unavailable."
                : railChatId && draftProjects.choices.has(railChatId)
                  ? "Your first message starts this chat in a new worktree."
                  : chatTree || chatRoot
                    ? "This chat’s checkout is unavailable."
                    : rootsApi && !roots.rootsComplete
                      ? "This chat’s worktree could not be confirmed."
                      : "No worktree is linked to this chat."}
            </p>
          )
        }
        overview={
          <WorkTab
            {...(rails && vaultSurfaces(shellSnapshot) && vaultSlots
              ? {
                  tiles: (
                    <VaultWork
                      name={workspaceName}
                      git={gitObservation}
                      nowMs={now}
                      counts={
                        restSnapshot.railsStatus === "error" ||
                        rails.counts_state === "error" ||
                        rails.counts_state === "unknown"
                          ? null
                          : rails.counts
                      }
                      additions={vaultActivity.added}
                      deleted={vaultActivity.deleted}
                      digest={vaultWorkShown && selectedInVault ? selectedDigest : null}
                      {...(vaultApi && !recovery && shellSnapshot.workspaces?.chat_only === false
                        ? {
                            onOpenNote: openVaultNote,
                            onOpen: (folder: string) =>
                              folder === "00-inbox" && capturesApi
                                ? openTriage()
                                : openVault(folder),
                          }
                        : {})}
                    />
                  ),
                }
              : {})}
            {...(vaultSurfaces(shellSnapshot) && vaultSlots && gitObservation.dirty !== null
              ? { uncommitted: gitObservation.dirty }
              : {})}
            {...(vaultNotes ? { notes: vaultNotes } : {})}
            {...(sharedRows.length > 0
              ? {
                  shared: (
                    <SharedProjects
                      rows={sharedRows}
                      onOpen={(workspaceId) => openProjectsPage({ kind: "project", workspaceId })}
                      open={foldOpen(folds, SHARED_FOLD, true)}
                      onToggle={() => setFold(SHARED_FOLD, !foldOpen(folds, SHARED_FOLD, true))}
                    />
                  ),
                }
              : {})}
            {...(overview && workCode ? { code: workCode } : {})}
            {...(overview && workPull ? { pull: workPull } : {})}
            {...(overview && workBranch ? { branch: workBranch } : {})}
            {...(workTree ? { tree: workTree } : {})}
          />
        }
        connectors={
          isAgentBot(selectedId) && railThreadId === null ? (
            <p className="settings-note">
              MCP servers are off for this {agentLabel(selectedAgent)} Bot chat.
            </p>
          ) : (
            <ConnectorsTab
              key={CHAT_CAPABILITIES[composerAgent].modeRestarts ? selectedView?.mode : undefined}
              {...(railThreadId === null ? { agent: composerAgent } : {})}
              onInsertSkill={selectedId && skillDraft(selectedId) ? insertSkill : undefined}
              vaultSkills={vaultSkills}
              manage={
                mcpTrigger && railThreadId === null ? (
                  <button
                    type="button"
                    className="btn txt sm"
                    onClick={() => {
                      if (!mcpTrigger.isConnected) return;
                      if (!layout.rightDocked) setDrawer(null);
                      mcpTrigger.focus();
                      mcpTrigger.click();
                    }}
                  >
                    MCP settings
                  </button>
                ) : null
              }
              active={rightRailPanel === "connectors"}
              subject={railSubject(
                handoffAgent ? null : selectedId,
                botHere?.botId ?? null,
                railThreadId,
              )}
              inventoryApi={inventoryApi}
              refreshKey={JSON.stringify([liveTurn, mcpRevision])}
              {...(railThreadId !== null ? { thread: true } : {})}
              {...(frontBotId && railThreadId === null
                ? {
                    bot: {
                      off: readBotMcpOff(botMcpOffMap, frontBotId),
                      ...(botsAvailable && !recovery && frontBotProfileId
                        ? { onOpenSettings: () => openBotSettings(frontBotProfileId) }
                        : {}),
                    },
                  }
                : {})}
              skills={
                nativeAssetsApi ? (
                  <>
                    <SkillsSummary
                      api={nativeAssetsApi}
                      active={rightRailPanel === "connectors"}
                      contextKey={activeWorkspaceId ?? "none"}
                      {...(profileApi && !recovery ? { onOpen: openSkills } : {})}
                      {...(railThreadId === null
                        ? {
                            activity: (
                              <SkillActivity
                                view={
                                  !handoffAgent && nav.view === "chat" ? selectedView : undefined
                                }
                              />
                            ),
                          }
                        : {})}
                    />
                    {!profileApi ? <p>Profile client is not connected.</p> : null}
                  </>
                ) : (
                  <RailSection title="Skills" className="skills-summary">
                    <p>Skills catalog unavailable.</p>
                    {railThreadId === null ? (
                      <SkillActivity
                        view={!handoffAgent && nav.view === "chat" ? selectedView : undefined}
                      />
                    ) : null}
                  </RailSection>
                )
              }
            />
          )
        }
        files={
          <FilesTab
            {...(railThreadId !== null
              ? { thread: true }
              : wholeView && (contextPercent !== undefined || hasChatFiles)
                ? {
                    sources: (
                      <ChatSources
                        view={wholeView}
                        {...(chatCodeFolder ? { onOpenCode: openChatCode } : {})}
                      />
                    ),
                  }
                : {})}
            {...(explorerChatId && explorerChoiceNow && codeRailVisited
              ? {
                  explorer: (
                    <Explorer
                      key={explorerChatId}
                      shown={filesShown}
                      cue={cue}
                      views={explorerViewStates}
                      choice={explorerChoiceNow}
                      onChoice={(patch) =>
                        setExplorerMemory((memory) => rememberChoice(memory, explorerChatId, patch))
                      }
                      chat={chatViewData}
                      project={projectViewData}
                      vault={explorerInput.vault ? vaultViewData : null}
                      bot={explorerInput.bot ? botData : null}
                      codeApi={codeApi ?? NO_CODE_API}
                      current={explorerCurrent()}
                      hint={layout.rightDocked}
                      onOpen={(target, intent) =>
                        openFile(target, intent, { withDiff: target.diff })
                      }
                      onOpenWorktree={(workspaceId, worktreeId) =>
                        openProjectsPage({ kind: "worktree", workspaceId, worktreeId })
                      }
                      {...(projectsOn
                        ? {
                            onOpenProject: (workspaceId: string) =>
                              openProjectsPage({ kind: "project", workspaceId }),
                          }
                        : {})}
                      onOpenSkills={openSkills}
                      onOpenMemory={(ref) => {
                        if (botMemoryVaultId !== null && botViewId !== null)
                          setMemoryReader({ workspaceId: botMemoryVaultId, botId: botViewId, ref });
                      }}
                      onVaultRead={() => void restStore.refreshRails()}
                    />
                  ),
                }
              : {})}
            {...(writtenFor
              ? {
                  written: (
                    <BotWrittenFiles
                      active={rightRailPanel === "files"}
                      botId={writtenFor.bot.botId}
                      botName={botName(writtenFor.bot.bot)}
                      botWorkspaceId={writtenFor.bot.bot.workspace_id}
                      botsApi={writtenFor.api}
                      chatId={selectedId}
                      refreshKey={replyLanded}
                      nowMs={now}
                      // The guarded path Home's Open chat uses, never a chat sink directly.
                      onOpenSession={(id) => {
                        if (navigate({ view: "chat" })) openSession(id, true);
                      }}
                    />
                  ),
                }
              : {})}
          />
        }
      />
    </RightRail>
  );

  // The settings-backed Bot look: confirmed hues/icons plus the shared serialized writer.
  const botHueControls = useMemo<BotHueControls>(() => {
    const hues = parseBotHues(effectiveSettings?.[BOT_HUES_KEY]);
    const icons = parseBotIcons(effectiveSettings?.[BOT_ICONS_KEY]);
    if (!shellApi) return { hues, icons };
    return {
      hues,
      icons,
      set: botLookQueue.set,
    };
  }, [effectiveSettings, shellApi, botLookQueue]);
  // ADR-050's OS folder picker: every PathForm that opts into Browse… shares one status read.
  // Both of App's returns go through this, so their roots stay the same element type and moving
  // between the chat and another view keeps the shell mounted. Also where every reader of a
  // Bot's hue (BotAvatar/BotIcon/BotHueField) gets BotHuesContext.
  const withFolderPicker = (node: ReactElement): ReactElement => {
    const withHues = (
      <BotHuesContext.Provider value={botHueControls}>{node}</BotHuesContext.Provider>
    );
    return shellApi ? (
      <VaultSwitchBlocked.Provider value={blockUnload}>
        <FolderPickerProvider api={shellApi}>{withHues}</FolderPickerProvider>
      </VaultSwitchBlocked.Provider>
    ) : (
      withHues
    );
  };

  const arrivalStatus = (
    <div className="sr-only" role="status" aria-live="polite">
      {cardArrival.text ? <span key={cardArrival.serial}>{cardArrival.text}</span> : null}
    </div>
  );

  // The window-side Verifier launcher, rendering nothing, in both returns below so a
  // view change keeps it: mounted only while the active vault is ordinary or protected
  // (`lineScope`), the window is online and a Bot holds that vault's `verifier` seat; Proactive
  // VIKI's Off and Pause do not stop it (a second start path beside Start Bots' work, which
  // the Decision page states); reviews set while it is unmounted are checked by its first read
  // once it mounts again.
  // This vault's Bots work on their own: on unless `bots.manual_vaults` lists the vault, and off
  // while the vault, the settings or the list can't say (`vaultAutoOn`).
  const autoVault = vaultAutoOn(shellSnapshot, activeVault?.workspace_id);
  // The store reads pull requests only on Projects start or refresh and after a window pull request
  // action, so a switched-on project's card copy could stay unread, and its card unpublished, for
  // good: while one is unread, ask for that project's pull requests, once a minute at most.
  useEffect(() => {
    if (!lineScope || autoIds.size === 0 || !projectsStore) return;
    for (const group of projectGroups) {
      if (!autoIds.has(group.workspaceId)) continue;
      const unread = group.rows.some(
        (row) =>
          row.card?.vault_id === lineScope.workspaceId &&
          row.facts.card === true &&
          row.worktreeId !== null &&
          (row.facts.pr === undefined || row.facts.pr.read === "unread"),
      );
      const last = copyPullsAsked.current.get(group.workspaceId);
      if (!unread || (last !== undefined && Date.now() - last < 60_000)) continue;
      copyPullsAsked.current.set(group.workspaceId, Date.now());
      projectsStore.prChanged(group.workspaceId);
    }
  });
  const cardCheckRunner =
    lineScope &&
    vaultApi &&
    activeVault?.kind === "vault" &&
    !codeActive &&
    botsApi &&
    botsAvailable &&
    profileLaunchApi &&
    online &&
    verifierVaults.has(lineScope.workspaceId) ? (
      <CardCheckRunner
        key={`check-${lineScope.workspaceId}`}
        api={vaultApi}
        workspaceId={lineScope.workspaceId}
        botsApi={botsApi}
        changes={appSnapshot.kanban?.[lineScope.workspaceId] ?? 0}
        online={online}
        launch={launchCardCheck}
        awaitingStart={awaitingStart.get(lineScope.workspaceId)}
        {...(cardLineApi && autoIds.size > 0
          ? { publish: { autoIds, copyOf: cardCopyOf, launch: launchCardPublish } }
          : {})}
      />
    ) : null;

  // The window-side card starter, mounted like the Verifier launcher without the seat, and
  // only while some project, or this vault, is switched to Bots work on their own.
  const cardStartRunner =
    (autoIds.size > 0 || autoVault) &&
    lineScope &&
    vaultApi &&
    activeVault?.kind === "vault" &&
    !codeActive &&
    botsApi &&
    botsAvailable &&
    profileLaunchApi &&
    cardLineApi &&
    online ? (
      <CardStartRunner
        key={`start-${lineScope.workspaceId}`}
        api={vaultApi}
        workspaceId={lineScope.workspaceId}
        botsApi={botsApi}
        changes={appSnapshot.kanban?.[lineScope.workspaceId] ?? 0}
        online={online}
        autoIds={autoIds}
        autoVault={autoVault}
        launch={launchCardStart}
        // Kanban runs the same dry run while it is open, and the server answers one at a time.
        onCheckStarts={view === "kanban" ? undefined : checkFirstStarts}
        awaitingStart={awaitingStart.get(lineScope.workspaceId)}
      />
    ) : null;

  // The window-side card healer, beside the starter on the same condition: a stopped card's one
  // retry, then its delivery to the Ops Bot; it hands its heal view to Kanban, the badge and Home.
  const cardHealRunner =
    (autoIds.size > 0 || autoVault) &&
    lineScope &&
    vaultApi &&
    activeVault?.kind === "vault" &&
    !codeActive &&
    botsApi &&
    botsAvailable &&
    profileLaunchApi &&
    cardLineApi &&
    online ? (
      <CardHealRunner
        key={`heal-${lineScope.workspaceId}`}
        api={vaultApi}
        workspaceId={lineScope.workspaceId}
        botsApi={botsApi}
        changes={appSnapshot.kanban?.[lineScope.workspaceId] ?? 0}
        online={online}
        autoIds={autoIds}
        autoVault={autoVault}
        retry={launchCardRetry}
        ops={launchCardOps}
        awaitingStart={awaitingStart.get(lineScope.workspaceId)}
        onHeal={setHeal}
      />
    ) : null;

  // The tab strip takes the header's title row while the selected chat is one of its tabs, and
  // whenever panes sit side by side (one pane shows only when the layout does not fit); the
  // selected tab's label then carries the title, or a terminal, thread or file tab active in the
  // one chat pane shown, which is then the strip's selected tab. Otherwise it stays in the banner.
  const shownGroup = focusedGroup(panes.layout);
  const shownActive = shownGroup.active;
  const shownSideTab =
    shownActive !== null &&
    (isThreadTab(shownActive) ||
      (isTerminalTab(shownActive) && tabDrawn(shownActive)) ||
      (fileOf(panes.layout.files, shownActive) && kindOf(shownGroup) === "chat"))
      ? shownActive
      : null;

  const [launchLayout, setLaunchLayout] = useState<number>();
  useEffect(() => {
    if (!onLaunchChange || lastLaunchMessage.current === null) return;
    function publish(message: string | null) {
      if (message === lastLaunchMessage.current) return;
      lastLaunchMessage.current = message;
      onLaunchChange?.(message);
      if (message === null) document.documentElement.dataset.appReady = "true";
    }

    const { status } = appSnapshot;
    if (
      recovery ||
      status === "unauthorized" ||
      status === "incompatible" ||
      status === "closed" ||
      shellSnapshot.capabilitiesStatus === "error" ||
      shellSnapshot.settingsStatus === "error" ||
      shellSnapshot.workspacesStatus === "error"
    )
      return publish(null);
    if (shell && shellSnapshot.capabilitiesStatus !== "ready")
      return publish("Opening VIKI Agent…");
    if (
      view === "onboarding" ||
      launchHandoff.kind === "invalid" ||
      restSnapshot.sessionsStatus === "error" ||
      restSnapshot.railsStatus === "error" ||
      metadata.error ||
      selectedView?.openRefused
    )
      return publish(null);
    if (shell && !panesSettings) return publish("Loading settings…");
    if (shell && shellSnapshot.workspacesStatus !== "ready") return publish("Opening folders…");
    if (status !== "open" || !appSnapshot.live) return publish("Connecting…");
    if (!sessionsSettled || !archiveMetadataReady || restSnapshot.railsStatus === "loading")
      return publish("Loading chats…");

    // Settings can adopt a layout in one effect, then metadata admits its chats in
    // another. Inspect the commit after those effects, even when either read was last.
    if (launchLayout !== panes.restored) {
      setLaunchLayout(panes.restored);
      return;
    }
    if (
      chatViewShown &&
      selectedIdState === null &&
      (rememberedRestorePending ||
        (!botRestoreDone && botRestoreAttempted.current?.aborted === false))
    )
      return publish("Restoring your chat…");
    const keys = visibleMultiPanes ? visibleEditorKeys.split(",").filter(Boolean) : [editorKey];
    if (
      chatViewShown &&
      (keys.some((key) => {
        const chat = appSnapshot.sessions[key];
        return (
          chat?.openRefused ||
          chat?.closed ||
          chat?.historyError ||
          editorSnapshot.editors[key]?.status === "unavailable"
        );
      }) ||
        (selectedAccount &&
          (selectedAccount.error ||
            (selectedAccount.status && selectedAccount.status.state !== "ready"))))
    )
      return publish(null);
    if (
      (railBotsOn && typeof teamVaultId === "string" && railBots.read === "loading") ||
      (routinesStore &&
        (routinesSnapshot.status === "idle" || routinesSnapshot.status === "loading")) ||
      (rootsApi && !roots.loaded && !rootsFailed)
    )
      return publish("Loading sidebar…");
    if (!chatViewShown) return publish(null);
    if (
      terminals &&
      !terminalsListed &&
      drawnGroups.some((group) => group.active && isTerminalTab(group.active))
    )
      return publish("Restoring terminals…");
    if (!visibleMultiPanes && shownSideTab !== null) return publish(null);

    for (const key of keys) {
      const chat = appSnapshot.sessions[key];
      if (chat && (!chat.synced || chat.historyCursor === undefined))
        return publish("Restoring your chat…");
      const draft = editorSnapshot.editors[key];
      if (editors.capacityAvailable(key) && (!draft || draft.status === "loading"))
        return publish("Restoring your chat…");
    }
    if (
      selectedAccount &&
      accountApi(selectedAgent) &&
      !selectedAccount.status &&
      !selectedAccount.error
    )
      return publish(tf("chat.agent.account.checking", { agent: agentLabel(selectedAgent) }));
    publish(null);
  });

  if (view !== "chat")
    return withFolderPicker(
      <IdentityContext.Provider value={identity}>
        <Shell
          layout={layout}
          onPaneModeChange={setPaneModeVisible}
          topBar={topBar}
          statusBar={statusBar}
          onLeftCollapsedChange={setLeftRailCollapsed}
          railWidths={railWidths}
          onRailWidthCommit={commitRailWidth}
          {...(!recovery
            ? {
                viewSidebar: leftRail,
                rails: { drawer, onClose: () => setDrawer(null) },
              }
            : {})}
          view={
            <>
              {appReadiness}
              {railSaveNotice}
              {lateFailureNotice}
              {updateNotice}
              {terminalRefusedNotice}
              {sessionActionNotice}
              {renderView()}
            </>
          }
          // The chat slots exist for the chat; this branch renders none of them, and passing
          // null rather than loosening their types keeps the chat's own contract required.
          leftRail={null}
          header={null}
          messages={null}
          composer={null}
          // Projects shows no right sidebar: its pages carry their own facts.
          rightRail={null}
        />
        {palette}
        {fileFinder}
        {kanbanCount}
        {inbox}
        {arrivalStatus}
        {captureTriage}
        {retryReview}
        {renameDialog}
        {threadDialogs}
        {helpCenter}
        {decisionLauncher}
        {cardCheckRunner}
        {cardStartRunner}
        {cardHealRunner}
      </IdentityContext.Provider>,
    );

  // Every drawn tab in tree order, whether or not this window holds its chat: a tab whose chat it
  // does not hold opens existing-only when chosen.
  const tabs = paneGroups(panes.layout)
    .flatMap((group) => group.tabs)
    .filter(tabDrawn)
    .map(tabRow);
  /** The folder text after a tab's title: a chat's (`folderOf`), or a terminal's "folder ·
   * branch" (`terminalWhere`) once the list names it. A thread tab has none. */
  function tabFolderOf(id: string): string | null {
    if (isThreadTab(id)) return null;
    if (!isTerminalTab(id)) return folderOf?.(id) ?? null;
    const row = terminalRowOf(id);
    return row ? terminalWhere(row) : null;
  }
  // A split the frame cannot fit is drawn as one plain chat, from Shell's own `messages` and
  // `composer` rather than a pane's slots: a file tab in front of the chat there takes those two.
  const shownFileTab =
    drawnPanes &&
    multiPanes &&
    !visibleMultiPanes &&
    shownSideTab !== null &&
    fileOf(panes.layout.files, shownSideTab)
      ? shownSideTab
      : null;
  const tabsAsTitle =
    Boolean(organization) &&
    tabs.length > 0 &&
    !archiveOpen &&
    (shownSideTab !== null ||
      (selectedTab !== null && tabs.some((tab) => tab.session_id === selectedTab)));
  const stripInHeader = tabsAsTitle || visibleMultiPanes;
  const sessionTabs = (
    <TabStrip
      files={panes.layout.files}
      preview={panes.layout.preview}
      sessions={tabs}
      selectedId={shownSideTab ?? selectedTab}
      onSelect={showChat}
      onClose={closeChatTab}
      onKeep={keepFileTab}
      pinned={pinnedTabs}
      onPin={(id, pinned) => updatePanes((l) => pinTab(l, id, pinned))}
      onMove={moveChatTab}
      menuFor={tabMenu}
      closable={closableTabs}
      nowMs={now}
      folderOf={tabFolderOf}
      {...(stripInHeader ? { asTitle: true } : {})}
    />
  );
  /** Where chat `id` works, for its header's place chip: a Bot's copy, else the project its root
   * names (the worktree, or the main checkout; an Also in chat's first project), else the newest
   * worktree a vault chat made itself (`workTreeOf`), else a vault chat's shared projects
   * (`additional_folders`, which a stored root's extras also fill). */
  function chatPlace(id: string | null): ChatPlace | null {
    if (id === null) return null;
    const info = appSnapshot.sessions[id]?.info;
    if (info?.code_copy) return { kind: "bot", project: info.code_copy.folder };
    const root = roots.roots.get(id);
    const tree = workTreeOf(
      id,
      roots,
      Boolean(rootsApi),
      shellSnapshot.workspaces?.workspaces ?? [],
      activeWorkspaceId,
      id === chatOnScreen ? inheritedWork : undefined,
    );
    const projectId = tree?.workspaceId ?? root?.workspace_id;
    const project =
      projectId === undefined
        ? undefined
        : codeFolders.find((row) => row.workspace_id === projectId);
    if (project) {
      if (tree === null) return { kind: "main", project: project.name };
      const worktree = roots.worktrees.find((row) => row.worktree_id === tree.worktreeId);
      const row = projectRowOf(tree.worktreeId);
      // A tree Projects no longer lists (removed, or not read yet) has no place to show.
      if (!worktree || !row) return null;
      const place = { workspaceId: tree.workspaceId, worktreeId: worktree.worktree_id };
      return {
        kind: "worktree",
        project: project.name,
        name: row.name,
        stage: row.stage,
        branch: worktree.branch,
        base: worktree.base_oid.slice(0, 12),
        path: worktree.path,
        onShow: () => openProjectsPage({ kind: "worktree", ...place }),
        onOpenTerminal: () => {
          if (terminalEntries) void startTerminal("shell", place);
          else openProjectsPage({ kind: "worktree", ...place });
        },
      };
    }
    const count = info?.additional_folders?.length ?? 0;
    return count > 0 ? { kind: "vault", count, onManage: () => openProjectsPage(null) } : null;
  }
  // The search button: the panel sits above the pane tree, not per pane, so the one-pane
  // header and the focused pane's header pass it to headerTrail below; the archive header gets
  // its own HeaderTrail.
  const toolsToggle: ToolsToggle | undefined = !recovery
    ? {
        open: toolsOpen,
        historyOnly: !archives || !assets,
        panelId: toolsPanelId,
        onToggle: () => setToolsOpen((open) => !open),
        buttonRef: toolsButton,
      }
    : undefined;
  /** The agent and mode of a chat's next message, or of a new chat's first. `draft`: no session
   * holds the mode yet. */
  function nextMode(id: string | null, draftKey: string) {
    const handoff = id === null ? undefined : nextAgents.get(id);
    const key = handoff?.key ?? id ?? draftKey;
    const modeId = handoff?.back ? key : id;
    const trailView = modeId === null ? undefined : appSnapshot.sessions[modeId];
    const agent = handoff?.agent ?? (id === null ? agentDrafts.agent(key) : chatAgentOf(id));
    const draft =
      handoff?.back === false || (id === null && mintedRef.current.has(key) && agentReady(agent));
    const mode = draft ? agentDrafts.shownMode(key, agent) : (trailView?.mode ?? "");
    return { key, modeId, trailView, agent, draft, mode };
  }
  /** What another agent's name in the message box means for the next message. */
  function switchNote(source: SessionView, draftKey: string): string {
    const { agent, mode } = nextMode(source.sessionId, draftKey);
    const words = { agent: agentLabel(agent), mode: modeName(mode, agent) };
    const goes = tf(mode ? "chat.agent.next_mode" : "chat.agent.next", words);
    if (!source.backgroundShells?.length) return goes;
    const from = agentLabel(chatAgentOf(source.sessionId));
    return `${goes} ${tf("chat.agent.commands_end", { agent: from })}`;
  }
  /** Keep each pane's controls mounted as it gains focus. */
  function headerTrail(id: string | null, draftKey: string, tools?: ToolsToggle): ReactNode {
    const binding = id === null ? undefined : bindings.get(id);
    const { key, modeId, trailView, agent, draft, mode } = nextMode(id, draftKey);
    const { profiles, modeRestarts } = CHAT_CAPABILITIES[agent];
    const place = chatPlace(id ?? draftKey);
    const offline =
      appSnapshot.status !== "open" || (id !== null && (!trailView?.synced || trailView.closed));
    const running = trailView?.turns.at(-1)?.status === "running";
    return (
      <HeaderTrail
        running={id === null ? 0 : (runningBySession.get(id) ?? 0)}
        onShowRuns={showRuns}
        mode={mode}
        agent={agent}
        bot={!draft && isAgentBot(id)}
        worker={!draft && trailView?.worker === true}
        readOnly={id !== null && (handovers?.reads(id) ?? false)}
        confirmCurrentMode={firstModes.current.has(key)}
        modeLocked={
          // The session a chat goes back to may not be there yet, and a choice would be lost.
          !draft && modeId !== id && offline
            ? "loading"
            : (!draft && profiles && binding !== undefined && binding !== "unbound") ||
              (!draft && modeRestarts && (offline || running || modePending.has(key))) ||
              (id !== null && switching.has(id))
        }
        onMode={(mode) => {
          if (draft) {
            if (sendingKeys.current.has(id ?? key)) return;
            agentDrafts.mode(key, agent, mode);
            setSendRefusals((current) => ({ ...current, [id ?? key]: null }));
          } else if (modeId !== null && (modeRestarts || firstModes.current.has(modeId))) {
            void changeChatPermission(modeId, mode);
          } else if (modeId !== null) {
            if (trailView?.synced && !trailView.closed)
              modePicks.start(modeId, () => confirmMode(viki, modeId, mode));
            else void viki.actions.setMode(modeId, mode);
          }
        }}
        {...(tools ? { tools } : {})}
      >
        <ChatPlaceChip place={place} />
      </HeaderTrail>
    );
  }
  const headerActions = headerTrail(selectedId, newEditorId, toolsToggle);
  const chatMessages = (
    <IdentityContext.Provider value={archiveOpen || staleWindow ? identity : chatIdentity}>
      {archiveOpen ? (
        <ArchivePreview archive={archiveOpen} onOpenUrl={viki.actions.openUrl} />
      ) : (
        renderMessagesFor(selectedId, selectedView)
      )}
    </IdentityContext.Provider>
  );
  /** File tab `tab`'s preview request through its folder's current registration, kept until that
   * registration (`codeFolderKey`) or the code client changes, so its pane reads the file again
   * only then. Null until the folder listing holds its folder, so the pane reads nothing; a folder
   * gone since keeps the last request, which the preview then does not admit. */
  function paneRequest(tab: string): CodeOpenRequest | null {
    const file = fileOf(panes.layout.files, tab);
    if (!file || !fileApi) return null;
    const kept = fileRequests.current.get(tab);
    const same =
      kept?.folder.workspace_id === file.workspaceId && kept.path === file.ref ? kept : undefined;
    const folder = codeFolders.find((row) => row.workspace_id === file.workspaceId);
    if (!folder) return same ?? null;
    const folderKey = codeFolderKey(folder);
    if (same?.api === fileApi && same.folderKey === folderKey) return same;
    const request = {
      api: fileApi,
      folder: { ...folder },
      folderKey,
      path: file.ref,
      withDiff: same?.withDiff ?? false,
    };
    fileRequests.current.set(tab, request);
    return request;
  }
  /** The file the Explorer marks: the code file `sidebarFileRequest` names, else a note tab of the
   * open vault in front of the focused pane. */
  function explorerCurrent(): { workspaceId: string; ref: string } | null {
    const front = sidebarFileRequest();
    if (front) return { workspaceId: front.folder.workspace_id, ref: front.path };
    // A note of the open vault is a file tab no code request reads (`fileView` draws it), so the
    // same "in front of the focused pane" rule is applied to it here.
    const tab = drawnPanes ? focusedGroup(panes.layout).active : null;
    const note = tab === null ? undefined : fileOf(panes.layout.files, tab);
    return vaultApi && note && note.workspaceId === vaultViewId
      ? { workspaceId: note.workspaceId, ref: note.ref }
      : null;
  }
  /** The open code file the sidebar marks: the middle preview's file, else the file tab in front of
   * the focused pane, as a request with the sidebar's own client (only a request read through
   * `codeApi` counts). */
  function sidebarFileRequest(): CodeOpenRequest | null {
    if (codeRequest) return codeRequest;
    const tab = drawnPanes && codeApi ? focusedGroup(panes.layout).active : null;
    const request = tab === null ? null : paneRequest(tab);
    return request && codeApi ? { ...request, api: codeApi } : null;
  }
  function paneLabelOf(owner: string): string {
    const index = paneGroups(panes.layout).findIndex((group) => group.tabs.includes(owner));
    return index < 0 ? "another pane" : `Pane ${index + 1}`;
  }
  /** A refused Edit's Show editor: the pane holding the file's editor takes the focus, and its
   * tab the keyboard. */
  function showEditor(owner: string): void {
    if (!fileOf(newestPanes.current.files, owner)) return;
    updatePanes((l) => openTab(l, owner));
    document.getElementById(`session-tab-${owner}`)?.focus();
  }
  /** File tab `tab`'s view of its file, read through `request` (`paneRequest`): a preview tab
   * says so and offers Keep open (`keepFileTab`). "Loading file…" until the folder listing holds
   * its folder. */
  function fileView(tab: string, request: CodeOpenRequest | null): ReactNode {
    // A note of the open vault: no code folder lists it, so it is drawn before the request is asked.
    const file = fileOf(panes.layout.files, tab);
    if (vaultApi && file?.workspaceId === vaultViewId)
      return (
        <VaultNoteTab
          key={tab}
          api={vaultApi}
          workspaceId={file.workspaceId}
          ref={file.ref}
          onOpenUrl={viki.actions.openUrl}
          onOpenNote={(ref) => openFile({ workspaceId: file.workspaceId, ref }, "preview")}
          onEdit={(ref) => openVaultNote(ref)}
          reread={noteRereads.current.get(tab) ?? 0}
          {...(panes.layout.preview.includes(tab) ? { onKeep: () => keepFileTab(tab) } : {})}
        />
      );
    if (!request) return <p role="status">Loading file…</p>;
    return (
      <CodePreview
        key={tab}
        api={request.api}
        folders={codeFolders}
        activeId={codeActive ? activeWorkspaceId : null}
        request={request}
        onQuote={(quote) => quotePane(tab, quote, request)}
        onClose={() => closeChatTab(tab)}
        fontSize={codeFontPx}
        lineWrap={effectiveSettings?.["workbench.line_wrap"] === true}
        {...(codeRecovery ? { recovery: codeRecovery } : {})}
        viewId={tab}
        ownerLabel={paneLabelOf}
        onShowEditor={showEditor}
        inPane
        autoFocus={freshFileTab.current === tab}
        {...(panes.layout.preview.includes(tab) ? { onKeep: () => keepFileTab(tab) } : {})}
      />
    );
  }
  function filePaneSlots(group: PaneGroup, label: string): ReturnType<ShellPanes["pane"]> {
    const tab = group.active;
    return {
      label,
      header: (
        <TabStrip
          files={panes.layout.files}
          preview={panes.layout.preview}
          sessions={group.tabs.map(tabRow)}
          selectedId={group.id === panes.layout.focused ? tab : null}
          onSelect={showChat}
          onClose={closeChatTab}
          onKeep={keepFileTab}
          pinned={pinnedTabs}
          onPin={(id, pinned) => updatePanes((l) => pinTab(l, id, pinned))}
          onMove={(id, before) => placeTab(group.id, id, "center", before ?? undefined)}
          menuFor={tabMenu}
          closable={closableTabs}
          nowMs={now}
          paneLabel={label}
          activeId={tab}
        />
      ),
      messages: tab === null ? null : fileView(tab, paneRequest(tab)),
      onActivate: () => activatePane(group.id),
    };
  }
  /** Chat pane `group` while its active tab is a file tab, as `terminalPaneSlots` draws a
   * terminal: the strip in the header, the file's view (`fileView`) in place of the messages and
   * no message box. */
  function fileTabSlots(
    group: PaneGroup,
    label: string,
    focused: boolean,
  ): ReturnType<ShellPanes["pane"]> {
    const tab = group.active ?? "";
    return {
      label,
      header: (
        <>
          <TabStrip
            files={panes.layout.files}
            preview={panes.layout.preview}
            sessions={group.tabs.filter(tabDrawn).map(tabRow)}
            selectedId={group.id === panes.layout.focused ? tab : null}
            onSelect={showChat}
            onClose={closeChatTab}
            onKeep={keepFileTab}
            pinned={pinnedTabs}
            onPin={(id, pinned) => updatePanes((l) => pinTab(l, id, pinned))}
            onMove={(id, before) => placeTab(group.id, id, "center", before ?? undefined)}
            menuFor={tabMenu}
            closable={closableTabs}
            nowMs={now}
            folderOf={tabFolderOf}
            asTitle
            paneLabel={label}
            activeId={tab}
          />
          {focused && toolsToggle ? <HeaderTrail tools={toolsToggle} /> : null}
        </>
      ),
      messages: null,
      body: fileView(tab, paneRequest(tab)),
      composer: null,
      onActivate: () => activatePane(group.id),
    };
  }
  /** Chat pane `group` while its active tab is a terminal: its strip stays in the header, with
   * that tab selected while the pane has the focus (as a file pane's is), and the terminal takes
   * the body with no message box. Until the first list the body stays empty, since the tab may
   * name a terminal that is gone. The search button stays in the focused chat pane's header. */
  function terminalPaneSlots(
    group: PaneGroup,
    label: string,
    focused: boolean,
  ): ReturnType<ShellPanes["pane"]> {
    const tab = group.active ?? "";
    const screens = terminalScreensRef.current;
    const terminalId = terminalOf(panes.layout, tab);
    return {
      label,
      header: (
        <>
          <TabStrip
            files={panes.layout.files}
            preview={panes.layout.preview}
            sessions={group.tabs.filter(tabDrawn).map(tabRow)}
            selectedId={group.id === panes.layout.focused && tabDrawn(tab) ? tab : null}
            onSelect={showChat}
            onClose={closeChatTab}
            onKeep={keepFileTab}
            pinned={pinnedTabs}
            onPin={(id, pinned) => updatePanes((l) => pinTab(l, id, pinned))}
            onMove={(id, before) => placeTab(group.id, id, "center", before ?? undefined)}
            menuFor={tabMenu}
            closable={closableTabs}
            nowMs={now}
            folderOf={tabFolderOf}
            asTitle
            paneLabel={label}
            activeId={tab}
          />
          {focused && toolsToggle ? <HeaderTrail tools={toolsToggle} /> : null}
        </>
      ),
      messages: null,
      body:
        tabDrawn(tab) && screens ? (
          <TerminalPane
            tabId={tab}
            row={terminalRowOf(tab)}
            screens={screens}
            autoFocus={freshTerminalTab.current === tab}
            onStartAgain={() => startAgain(tab)}
            onClose={() => {
              if (terminalId !== undefined) endTerminal(terminalId);
              closeSideTab(tab);
            }}
          />
        ) : (
          <div className="terminal-pane-empty" data-terminal-tab={tab} />
        ),
      composer: null,
      onActivate: () => activatePane(group.id),
    };
  }
  /** Chat pane `group` while its active tab is a shared thread's, as `terminalPaneSlots` draws a
   * terminal's: the strip in the header and the thread in place of the messages and the message
   * box. The thread's own box shows only in the front thread's pane; nothing here names a chat. */
  function threadPaneSlots(
    group: PaneGroup,
    label: string,
    focused: boolean,
  ): ReturnType<ShellPanes["pane"]> {
    const tab = group.active ?? "";
    const threadId = threadOf(panes.layout, tab);
    return {
      label,
      header: (
        <>
          <TabStrip
            files={panes.layout.files}
            preview={panes.layout.preview}
            sessions={group.tabs.filter(tabDrawn).map(tabRow)}
            selectedId={group.id === panes.layout.focused ? tab : null}
            onSelect={showChat}
            onClose={closeChatTab}
            onKeep={keepFileTab}
            pinned={pinnedTabs}
            onPin={(id, pinned) => updatePanes((l) => pinTab(l, id, pinned))}
            onMove={(id, before) => placeTab(group.id, id, "center", before ?? undefined)}
            menuFor={tabMenu}
            closable={closableTabs}
            nowMs={now}
            folderOf={tabFolderOf}
            asTitle
            paneLabel={label}
            activeId={tab}
          />
          {focused && toolsToggle ? <HeaderTrail tools={toolsToggle} /> : null}
        </>
      ),
      messages: null,
      // A body is always drawn, or the pane would get a chat's message box.
      body:
        threadId === undefined ? (
          <div data-thread-tab={tab} />
        ) : (
          <BotThreadPane
            key={threadId}
            threadId={threadId}
            front={tab === frontThreadTab}
            onCloseTab={() => closeSideTab(tab)}
            {...threadSurface()}
          />
        ),
      composer: null,
      onActivate: () => activatePane(group.id),
    };
  }
  /** How many more task threads `bot` can start right now: null while `bots.max_tasks` is
   * unreadable, else its room (`taskRoom`) less the Bot's own running sessions and its routines'
   * open runs. Used by the task-split offer in `renderComposer` below; `wakeBusy` reuses it too. */
  function botTaskRoom(bot: BotRow): number | null {
    const max = effectiveSettings?.["bots.max_tasks"];
    if (typeof max !== "number") return null;
    const running = [...botSessions]
      .filter(
        ([sessionId, profileId]) =>
          profileId === bot.profile_id &&
          appSnapshot.sessions[sessionId]?.turns.at(-1)?.status === "running",
      )
      .map(([sessionId]) => sessionId);
    const runs = routinesSnapshot.items
      .filter((item) => bot.routine_ids.includes(item.routine_id))
      .flatMap((item) => openRuns(item).map((run) => run.session_id));
    return taskRoom(max, running, runs);
  }
  // Setup belongs to this pane's working folder, including unsent project drafts.
  // Never suggest the vault for a missing worktree or an unresolved project.
  function mcpFolder(key: string): string | null {
    const root = roots.roots.get(key);
    if (root?.worktree_id) {
      return (
        roots.worktrees.find(
          (row) =>
            row.worktree_id === root.worktree_id &&
            row.workspace_id === root.workspace_id &&
            row.state === "ready",
        )?.path ?? null
      );
    }
    if (!root && (draftProjects.choices.has(key) || (rootsApi && !roots.rootsComplete)))
      return null;
    return (
      shellSnapshot.workspaces?.workspaces.find(
        (w) => w.workspace_id === (root?.workspace_id ?? activeWorkspaceId) && w.root_available,
      )?.root ?? null
    );
  }

  function renderComposer(
    id: string | null,
    key: string,
    paneView: SessionView | undefined,
    focused: boolean,
    region: string,
  ): ReactNode {
    const modelReviewRequired = paneView?.openRefused === "model_review_required";
    if (
      staleWindow ||
      archiveOpen ||
      handoffBlocked ||
      (paneView?.openRefused && !modelReviewRequired)
    )
      return null;
    if (!editors.capacityAvailable(key)) return <p role="alert">{t("decisions.editor_full")}</p>;
    const selectedId = id;
    const selectedView = paneView;
    const editorKey = key;
    const editor = editorSnapshot.editors[key];
    const forkArmed = id === forkArmedFrom && key === forkEditorId;
    const switchDraft = id && !forkArmed ? nextAgents.get(id) : undefined;
    const switchingTo = switchDraft?.agent;
    const preferenceKey = switchDraft?.key ?? key;
    // Back to an agent of this chat: the box shows what that agent's own session runs on.
    const boxId = switchDraft?.back ? switchDraft.key : switchingTo ? null : id;
    const boxView = boxId === id ? selectedView : boxId ? appSnapshot.sessions[boxId] : undefined;
    const agent = switchingTo ?? (id ? chatAgentOf(id) : agentDrafts.agent(editorKey));
    const capabilities = CHAT_CAPABILITIES[agent];
    const ownAccount = hasOwnAccount(agent);
    // The same bound/unbound/unknown read `headerTrail`'s `modeLocked` uses, and the value
    // SessionMediaComposer's own model-chip gating reads below. A profile chat steers like any
    // chat whose Claude Code version has recorded steer evidence; elsewhere the server answers
    // `turn_running` and the box keeps the draft with its note, so `steer` below no longer reads
    // `binding`.
    const agentBot = !switchingTo && isAgentBot(id);
    const binding = bindings.has(editorKey)
      ? bindings.get(editorKey)
      : mintedRef.current.has(editorKey)
        ? "unbound"
        : undefined;
    const headerTitle = id
      ? sessionLabel(id, restSnapshot.sessions, metadata.sessions)
      : "Untitled session";
    const runningComposer = selectedView?.turns.at(-1)?.status === "running";
    const composerActivity = activityFor(selectedView, agent);
    const lastPrompt = selectedView ? lastUserText(selectedView) : "";
    // Until Send opens the destination, the selected session still belongs to the source.
    const commands =
      !switchingTo && capabilities.skills === "commands" && selectedView?.info
        ? menuCommands(selectedView.info.commands)
        : [];
    const project = !id && !roots.roots.has(key) ? draftProjects.choices.get(key) : undefined;
    const picking = accountPicking(shellStore, shellSnapshot);
    const skillSource =
      !switchingTo &&
      inventoryApi?.skills &&
      capabilities.skillsBeforeStart &&
      (capabilities.skills === "text" || !selectedView?.info?.commands.length) &&
      (!project ||
        (project.status === "chosen" && draftProjectMatches(codeFolders, project.folder)))
        ? {
            load: inventoryApi.skills,
            sessionId: id ?? key,
            agent,
            projectId: project?.folder.workspace_id,
          }
        : undefined;
    const hasHistoryTurn = selectedView?.turns.some((turn) => turn.history) ?? false;
    const resumedHere = selectedView?.turns.some((turn) => !turn.history) ?? false;
    const excerptParts = excerptsByEditor[key] ?? [];
    const hasImages = Boolean(editor?.attachments.length);
    const continuationBlocked = selectedView
      ? switchBlocked(selectedView, switchPlace(selectedView))
      : undefined;
    const switchBlockedReason = switchingTo
      ? modePending.has(key)
        ? t("chat.agent.mode_pending")
        : hasImages || excerptParts.length || editor?.text.startsWith("/")
          ? t("chat.agent.text_only")
          : continuationBlocked
      : undefined;
    const blocked = sendBlocked(agent, preferenceKey, hasImages);
    const choices = accountChoices(
      boxView,
      !boxId && ownAccount ? agentDrafts.pick(preferenceKey, agent) : undefined,
      ownAccount ? (accounts[agent].status?.models ?? []) : [],
    );
    const draftAgentChoice = id === null && mintedRef.current.has(editorKey) && !forkArmed;
    const showAgentControl =
      (choosesAgent || (draftAgentChoice && ownAccount)) &&
      !agentBot &&
      (binding === "unbound" || (id !== null && !CHAT_CAPABILITIES[chatAgentOf(id)].profiles)) &&
      !forkArmed &&
      (draftAgentChoice || (id !== null && selectedView?.synced && !selectedView.closed));
    const handOver =
      capabilities.appTools &&
      offersHandOver({
        settings: shellSnapshot.settings,
        fork: forkArmed,
        switching: Boolean(switchingTo),
        ordinary: capabilities.profiles ? binding === "unbound" : !agentBot,
        taken: Boolean(
          id &&
            (botChatIds.has(id) ||
              routineOfSession.has(id) ||
              (selectedView && wasHanded(selectedView))),
        ),
      })
        ? {
            own: agent,
            agents: handOverAgents(agent, handOverReasons),
            onMenu: setMentioning,
          }
        : undefined;
    const paneRefusal = sendRefusals[key] ?? null;
    const owner = `${region}:${key}`;
    // Shell can mount its new slot before its measured-mode report reaches App.
    const captureFocused = focused && composerOwner === owner && !archivingNow.current.has(key);
    const paneHandsFree = {
      ...handsFree,
      ...(!captureFocused
        ? { state: HANDS_FREE_OFF, bridge: { active: false, listening: false, dispatch: () => {} } }
        : {}),
      toggle: () => {
        if (
          !archivingNow.current.has(key) &&
          currentComposerTarget.current.owner === owner &&
          composerTargetMatches(key, id)
        )
          handsFree.toggle();
      },
    };
    // The task-split offer only ever targets the pane actually showing this Bot's bound chat
    // (its own sessionId, not whichever chat is globally selected), and only while its profile is
    // still around to launch threads from. Bundling the Bot and the launch API together here,
    // rather than reading `botHere`/`profileLaunchApi` again inside the onStart closure below,
    // keeps both narrowed past their own nullability without a cast.
    const maxTasksSetting = effectiveSettings?.["bots.max_tasks"];
    const botMaxTasks = typeof maxTasksSetting === "number" ? maxTasksSetting : null;
    const botTaskTarget =
      focused &&
      profileLaunchApi &&
      botHere &&
      botHere.sessionId === id &&
      botHere.bot.profile &&
      !botHere.bot.profile.archived
        ? { bot: botHere.bot, launch: profileLaunchApi }
        : null;
    const splitRunning = splitting.has(editorKey);
    return (
      <IdentityContext.Provider value={focused ? chatIdentity : id ? identityFor(id) : identity}>
        {hasHistoryTurn ? <HistoryNote resumed={resumedHere} /> : null}
        {draftAgentChoice && projectsOn && rootsApi?.startTask && !roots.roots.has(key) && (
          <DraftProject
            choice={draftProjects.choices.get(key)}
            projects={codeFolders}
            current={workspaceName ?? "Current folder"}
            onChange={(folder) => {
              if (
                sendingKeys.current.has(key) ||
                draftProjects.choices.get(key)?.status === "unknown"
              )
                return;
              draftProjects.choose(key, folder);
              setSendRefusals((current) => ({ ...current, [key]: null }));
            }}
          />
        )}
        {(capabilities.profiles || agentBot) &&
        !switchingTo &&
        focused &&
        profileLaunchApi &&
        selectedId &&
        !forkArmed ? (
          <ProfileSessionReview
            api={profileLaunchApi}
            sessionId={selectedId}
            {...(profileReviewRefreshKey !== undefined
              ? { refreshKey: profileReviewRefreshKey }
              : {})}
            onProfileSession={handleProfileSession}
            onUnboundSession={handleUnboundSession}
          />
        ) : null}
        {forkArmed ? (
          <div className="fork-note jp">
            Your next message starts a fork of "{headerTitle}".{" "}
            <button
              type="button"
              className="btn txt sm"
              disabled={sendingFork === key}
              onClick={() => id && cancelFork(id, key)}
            >
              Cancel
            </button>
          </div>
        ) : null}
        {focused && selectedIdState && !selectedId && forkArmedFrom !== selectedIdState ? (
          <div className="closed-editor jp">
            This conversation is closed.
            <button
              type="button"
              className="btn txt sm"
              onClick={() =>
                restoreText(editor?.text ?? "", editor?.attachments, agent, undefined, excerptParts)
              }
            >
              Open in a new message box
            </button>
          </div>
        ) : null}
        {/* Nearest the box, because that is where the words it is talking about are. */}
        {paneRefusal ? (
          <div className="composer-refusal jp" role="alert">
            {paneRefusal}
          </div>
        ) : null}
        {modelReviewRequired && (
          <div className="composer-refusal jp" role="alert">
            <p>{t("llm.model_review_required")}</p>
            <button
              type="button"
              className="btn alt sm"
              onClick={() => {
                setSendRefusals((current) => ({ ...current, [key]: null }));
                prestarts.current.get(key)?.refresh();
                startChat(agent, key, key);
              }}
            >
              {t("llm.reopen")}
            </button>
          </div>
        )}
        {focused ? <HandsFreeNotice key="voice-notice" handsFree={paneHandsFree} /> : null}
        {focused ? <HandsFreeStrip key="voice-strip" handsFree={paneHandsFree} /> : null}
        {hasOwnAccount(agent) && accounts[agent].status?.state !== "ready" && (
          <div className="history-note">
            <AccountMessage agent={agent} account={accounts[agent]} />
            <AccountControls agent={agent} account={accounts[agent]} />
            <button
              type="button"
              className="btn txt sm"
              onClick={() => navigate({ view: "settings", page: "providers" })}
            >
              {t("settings.tab.providers")}
            </button>
          </div>
        )}
        {!capabilities.images && hasImages && (
          <div className="history-note" role="status">
            {tf("chat.agent.send.text_only", { agent: agentLabel(agent) })}
            <button
              type="button"
              className="btn txt sm"
              onClick={() => editors.attach(editorKey, [])}
            >
              {t("chat.agent.send.remove_media")}
            </button>
          </div>
        )}
        {botTaskTarget ? (
          <BotTaskSplit
            text={editor?.text ?? ""}
            name={botName(botTaskTarget.bot)}
            max={botMaxTasks}
            room={botTaskRoom(botTaskTarget.bot) ?? 0}
            disabled={Boolean(
              splitRunning ||
                editor?.submitting ||
                editor?.pendingCommand ||
                editor?.attachments.length ||
                excerptParts.length,
            )}
            onStart={async (messages, signal) => {
              // The draft this split was read from. Only that text changes once the chain ends,
              // so text typed meanwhile stays (editors.ts `submit`'s rule for programmatic sends).
              const text = editor?.text ?? "";
              setSplitting((keys) => new Set(keys).add(editorKey));
              const result = await startTaskThreads(
                taskThreadDeps(botTaskTarget.launch),
                botTaskTarget.bot,
                messages,
                signal,
              );
              if (editors.getSnapshot().editors[editorKey]?.text === text) {
                if (result.failed === null) editors.edit(editorKey, "");
                else if (result.started.length > 0) {
                  // Only the items not started stay: a second Send cannot start a thread twice.
                  const rest = remainingTasks(text, result.started.length);
                  if (rest !== null) editors.edit(editorKey, rest);
                }
              }
              setSplitting((keys) => {
                const next = new Set(keys);
                next.delete(editorKey);
                return next;
              });
              return result;
            }}
            onOpen={(sessionId) => openSession(sessionId, true)}
          />
        ) : null}
        {switchingTo && selectedView && !switching.has(editorKey) && (
          <div className="agent-switch-note" role="status">
            {switchBlockedReason ?? switchNote(selectedView, editorKey)}
          </div>
        )}
        <SessionMediaComposer
          sessionId={boxId}
          preferenceKey={preferenceKey}
          sessionView={boxView}
          binding={switchingTo ? "unbound" : agentBot ? null : binding}
          newChat={Boolean(switchingTo) || mintedRef.current.has(editorKey)}
          prefsApi={sessionPrefsApi}
          modelCatalog={prestartModels}
          refreshKey={shellSnapshot.settings?.revision ?? null}
          actions={viki.actions}
          prestarts={prestarts}
          picks={picks}
          accounts={extraAccounts(shellSnapshot.capabilities)}
          offersAccount={
            picking !== null &&
            offersPick(
              picking,
              `workspace:${project?.folder.workspace_id ?? roots.roots.get(key)?.workspace_id ?? activeWorkspaceId}`,
            )
          }
          api={assets}
          destinationAgent={agent}
          textOnly={!capabilities.images || Boolean(switchingTo)}
          {...(switchingTo
            ? { placeholder: tf("chat.agent.message", { assistant: identity.assistantName }) }
            : capabilities.skills === "text"
              ? {
                  placeholder: tf("chat.agent.message_skills", {
                    assistant: identity.assistantName,
                  }),
                }
              : {})}
          {...(showAgentControl
            ? {
                agentControl: (
                  <AgentChip
                    agent={agent}
                    agents={CHAT_AGENTS.filter((other) => other === agent || agentReady(other))}
                    draft={draftAgentChoice}
                    carriesContext={Boolean(selectedView)}
                    disabled={Boolean(
                      editor?.submitting || editor?.pendingCommand || switching.has(editorKey),
                    )}
                    {...(!switchingTo && continuationBlocked ? { continuationBlocked } : {})}
                    onChoose={(agent) => {
                      if (id === null) chooseDraftAgent(editorKey, agent);
                      else continueWithAgent(id, agent);
                    }}
                  />
                ),
              }
            : {})}
          {...(ownAccount
            ? {
                choices: {
                  ...choices,
                  models: [
                    ...(boxId === null || !choices.model
                      ? [{ value: "", label: t("chat.agent.model_default"), description: "" }]
                      : []),
                    ...choices.models,
                  ],
                  onDraftModel: (value: string) => {
                    if (sendingKeys.current.has(editorKey)) return;
                    const option = codexModelOption(choices.models, value);
                    agentDrafts.model(
                      preferenceKey,
                      agent,
                      value || null,
                      option?.reasoning_efforts ?? [],
                    );
                  },
                  onDraftEffort: (value: string) => {
                    if (sendingKeys.current.has(editorKey)) return;
                    agentDrafts.effort(preferenceKey, agent, value);
                  },
                },
              }
            : {})}
          focused={captureFocused}
          dictationAllowed={!archivingNow.current.has(editorKey) && !launcherPanelOpen}
          handsFree={paneHandsFree.bridge}
          {...(dictationApi
            ? {
                voiceControl: (primary: boolean) => (
                  <VoiceControl
                    handsFree={paneHandsFree}
                    primary={primary}
                    settings={effectiveSettings ?? {}}
                    patch={(c) => shellStore.patch(c)}
                    openSettings={() => navigate({ view: "settings", page: "chat" })}
                  />
                ),
              }
            : {})}
          attachments={editor?.attachments ?? []}
          onAttachments={(attachments) => editors.attach(editorKey, attachments)}
          onLeftBehind={(note) => setSendRefusals((current) => ({ ...current, [editorKey]: note }))}
          destinationLabel={(connections) => {
            if (switchingTo) return agentLabel(switchingTo);
            const short = t(`chat.agent.short.${agent}`);
            return !capabilities.connectedModels
              ? [
                  agentLabel(agent),
                  choices.models.find((item) => item.value === choices.model)?.label ??
                    choices.model,
                  selectedId ? headerTitle : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : selectedId
                ? `${short}${selectedView?.info?.model ? ` · ${modelLabel(selectedView.info.model, null, connections, t("profiles.model.connected"))}` : ""} · "${headerTitle}"`
                : `${short} · New conversation`;
          }}
          blockedReason={
            switchBlockedReason ??
            blocked ??
            composerBlockedReason(editor) ??
            (splitRunning || switching.has(editorKey) ? "Sending…" : undefined)
          }
          key={editorKey}
          running={runningComposer}
          steer={Boolean(selectedId) && !forkArmed && !switchingTo}
          activity={composerActivity}
          quietWhenIdle={!selectedView && binding === "unbound"}
          editorKey={editorKey}
          value={editor?.text ?? ""}
          onEdit={(text, start, end) => editors.edit(editorKey, text, start, end)}
          selection={{ start: editor?.selectionStart ?? 0, end: editor?.selectionEnd ?? 0 }}
          onSelection={(start, end) => editors.setSelection(editorKey, start, end)}
          submitDisabled={Boolean(
            modelReviewRequired ||
              switchBlockedReason ||
              blocked ||
              splitRunning ||
              editor?.submitting ||
              editor?.pendingCommand ||
              editor?.conflictRevision != null,
          )}
          sendingText={outgoing.messages[editorKey]?.text}
          onSend={(text) => handleSend(text, editorKey, selectedId)}
          {...(!switchingTo && capabilities.images && vaultKnowledgeApi && writeScope
            ? { keepInVault: { api: vaultKnowledgeApi, ...writeScope } }
            : {})}
          onStop={() => {
            if (selectedId) viki.actions.interrupt(selectedId);
          }}
          {...(focused && selectionShown ? { onExitSelection: exitSelection } : {})}
          lastPrompt={lastPrompt}
          commands={commands}
          skillSource={skillSource}
          handOver={handOver}
          {...(excerpts && activeWorkspaceId
            ? {
                excerpts: excerptParts,
                excerptAgent: switchingTo ? null : agent,
                onExcerptsChange: (parts) => setEditorExcerpts(editorKey, parts),
                excerptApi: excerpts,
                excerptWorkspaceId: activeWorkspaceId,
              }
            : {})}
          {...(inventoryApi && !agentBot
            ? {
                mcpControl: (
                  <McpServersButton
                    key={JSON.stringify([agent, editorKey])}
                    agent={agent}
                    {...(focused ? { triggerRef: setMcpTrigger } : {})}
                    inventoryApi={inventoryApi}
                    api={mcpServersApi}
                    sessionId={boxId}
                    running={!switchingTo && runningComposer}
                    onChanged={() => setMcpRevision((n) => n + 1)}
                  />
                ),
                mcpStart: {
                  path: mcpFolder(id ?? editorKey),
                  chatOnly: shellSnapshot.capabilities?.workspace.chat_only === true,
                },
              }
            : {})}
          {...(!switchingTo && selectedId && selectedView && selectedView.contextPercent !== null
            ? {
                contextControl: (
                  <ContextMeter
                    key={selectedId}
                    percent={selectedView.contextPercent}
                    sessionId={selectedId}
                    provider={agent}
                    {...(contextApi
                      ? { api: contextApi, onOpenPage: () => navigate({ view: "context" }) }
                      : {})}
                  />
                ),
              }
            : {})}
        />
        {editor &&
        (editor.dispatchRefusal ||
          editor.status === "conflict" ||
          editor.status === "unavailable" ||
          (editor.pendingCommand && !delivered.has(editor.pendingCommand.command_id)) ||
          editor.conflictRevision != null ||
          editor.acceptedUncleared ||
          (editor.lastReceipt?.state === "unknown" &&
            editor.lastReceipt.reason !== "native_unconfirmed" &&
            !delivered.has(editor.lastReceipt.command_id)) ||
          editor.lastReceipt?.state === "not_dispatched") ? (
          <div className="draft-status jp" role="status">
            {editor.dispatchRefusal
              ? dispatchRefusalCopy(editor.dispatchRefusal)
              : editor.status === "conflict"
                ? "This message changed in another window."
                : editor.status === "unavailable"
                  ? editor.error === "attachment_unavailable"
                    ? "Attachment unavailable. Remove or replace it."
                    : editor.error === "capacity"
                      ? t("shell.drafts_full")
                      : "Could not save this message. Your text is still here."
                  : null}
            {editor?.status === "unavailable" &&
            !editor.pendingCommand &&
            editor.conflictRevision === null ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => void editors.flush(editorKey)}
              >
                Retry save
              </button>
            ) : null}
            {editor?.pendingCommand ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => void editors.recoverPending(editorKey)}
              >
                Check send result
              </button>
            ) : null}
            {editor?.pendingCommand && !editor.submitting && !editor.lastReceipt ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => void editors.retryPending(editorKey)}
              >
                Recheck the same send's receipt
              </button>
            ) : null}
            {editor?.conflictRevision != null ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => void editors.reviewConflict(editorKey)}
              >
                Review the saved draft
              </button>
            ) : null}
            {editor?.lastReceipt ? <p>{commandState(editor.lastReceipt)}</p> : null}
            {editor?.acceptedUncleared ? (
              <>
                <p>
                  Check the send history, then tidy up the message box. The text also remains in the
                  send history.
                </p>
                <button
                  type="button"
                  className="btn txt sm"
                  onClick={() => editors.releaseAccepted(editorKey)}
                >
                  Checked the record · Continue editing
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {editor?.conflictDraft ? (
          <div className="draft-conflict jp">
            <p>Saved draft</p>
            <pre>{editor.conflictDraft.text || "(empty draft)"}</pre>
            <button
              type="button"
              className="btn alt sm"
              onClick={() => void editors.keepLocal(editorKey)}
            >
              Save what you typed
            </button>
            <button
              type="button"
              className="btn txt sm"
              onClick={() => {
                restoreText(
                  editor.conflictDraft?.text ?? "",
                  editor.conflictDraft?.attachments,
                  agent,
                  undefined,
                  editor.conflictDraft?.parts,
                );
              }}
            >
              Open the saved text in another message box
            </button>
          </div>
        ) : null}
      </IdentityContext.Provider>
    );
  }

  /** A chat pane keeps its own header, messages and composer; focus chooses shared rails. */
  function paneSlots(groupId: string): ReturnType<ShellPanes["pane"]> {
    const all = paneGroups(panes.layout);
    const index = all.findIndex((group) => group.id === groupId);
    const label = `Pane ${index + 1}`;
    const group = all[index];
    if (group && kindOf(group) === "file") return filePaneSlots(group, label);
    const focused = groupId === (panes.layout.focusedChat ?? panes.layout.focused);
    const activeTab = all[index]?.active ?? null;
    const draft = activeTab !== null && panes.layout.drafts?.[activeTab] ? activeTab : null;
    const id = draft ? null : activeTab;
    if (group && id !== null && fileOf(panes.layout.files, id))
      return fileTabSlots(group, label, focused);
    if (group && id !== null && isTerminalTab(id)) return terminalPaneSlots(group, label, focused);
    if (group && id !== null && isThreadTab(id)) return threadPaneSlots(group, label, focused);
    const paneView = id === null ? undefined : appSnapshot.sessions[id];
    const key =
      id === forkArmedFrom && forkEditorId ? forkEditorId : (activeTab ?? emptyPaneEditor(groupId));
    const paneComposer =
      id === null || paneView || (focused && key === editorKey)
        ? renderComposer(
            focused ? selectedId : id,
            key,
            focused ? selectedView : paneView,
            focused,
            multiPanes ? `pane:${groupId}` : "single",
          )
        : null;
    let messages: ReactNode;
    if (focused) messages = chatMessages;
    else if (id === null) messages = <EmptyState tabId={draft} />;
    else if (paneView)
      messages = (
        <IdentityContext.Provider value={identityFor(id)}>
          {renderMessagesFor(id, paneView)}
        </IdentityContext.Provider>
      );
    else
      messages = (
        <p role="status" className="history-note">
          This chat isn't open in this window.{" "}
          <button type="button" className="btn txt sm" onClick={() => openSession(id, true)}>
            Open
          </button>
        </p>
      );
    return {
      label,
      header: (
        <IdentityContext.Provider
          value={focused ? chatIdentity : id === null ? identity : identityFor(id)}
        >
          <ConversationHeader
            title={
              id === null
                ? "Untitled session"
                : sessionLabel(id, restSnapshot.sessions, metadata.sessions)
            }
            profileChips={!(focused && botChat?.sessionId === id)}
            {...(folderOf && id !== null ? { folder: folderOf(id) } : {})}
            tabs={
              <TabStrip
                files={panes.layout.files}
                preview={panes.layout.preview}
                sessions={(all[index]?.tabs ?? []).filter(tabDrawn).map(tabRow)}
                selectedId={selectedTab}
                onSelect={showChat}
                onClose={closeChatTab}
                onKeep={keepFileTab}
                pinned={pinnedTabs}
                onPin={(tab, pinned) => updatePanes((l) => pinTab(l, tab, pinned))}
                onMove={(tab, before) => placeTab(groupId, tab, "center", before ?? undefined)}
                menuFor={tabMenu}
                closable={closableTabs}
                nowMs={now}
                folderOf={tabFolderOf}
                asTitle
                paneLabel={label}
                activeId={activeTab}
              />
            }
          />
          {/* A refused or unopened chat without a composer keeps its header Stop. */}
          {id !== null &&
          paneView?.turns.at(-1)?.status === "running" &&
          (!paneComposer || !editors.capacityAvailable(key)) ? (
            <button
              type="button"
              className="btn txt sm pane-stop"
              onClick={() => viki.actions.interrupt(id)}
            >
              Stop
            </button>
          ) : null}
          {headerTrail(id, key, focused ? toolsToggle : undefined)}
          {focused && botChat?.sessionId === id ? (
            <BotChatBar
              bot={botHere?.bot ?? botChat.bot}
              main={botChat.main}
              task={botTask}
              {...(botChat.role ? { role: botChat.role } : {})}
            />
          ) : null}
        </IdentityContext.Provider>
      ),
      messages,
      composer: paneComposer,
      onActivate: () => activatePane(groupId),
    };
  }

  const app = (
    <IdentityContext.Provider value={identity}>
      <Shell
        layout={layout}
        onPaneModeChange={setPaneModeVisible}
        railWidths={railWidths}
        onRailWidthCommit={commitRailWidth}
        onRightCollapsedChange={setRightRailCollapsed}
        onLeftCollapsedChange={setLeftRailCollapsed}
        rightRailRequest={rightRailRequest}
        rails={{ drawer, onClose: () => setDrawer(null) }}
        topBar={topBar}
        leftRail={leftRail}
        header={
          <IdentityContext.Provider value={archiveOpen ? identity : chatIdentity}>
            {archiveOpen ? (
              <>
                <ConversationHeader title={archiveOpen.session.title} />
                <button type="button" className="btn txt sm" onClick={() => setArchiveOpen(null)}>
                  Back to chat
                </button>
                <HeaderTrail {...(toolsToggle ? { tools: toolsToggle } : {})} />
              </>
            ) : (
              <>
                <ConversationHeader
                  title={headerTitle}
                  profileChips={botChat?.sessionId !== selectedId}
                  {...(folderOf && selectedId ? { folder: folderOf(selectedId) } : {})}
                  {...(stripInHeader ? { tabs: sessionTabs } : {})}
                />
                {headerActions}
                {botChat?.sessionId === selectedId ? (
                  <BotChatBar
                    bot={botHere?.bot ?? botChat.bot}
                    main={botChat.main}
                    task={botTask}
                    {...(botChat.role ? { role: botChat.role } : {})}
                  />
                ) : null}
              </>
            )}
          </IdentityContext.Provider>
        }
        banner={
          <>
            {backTarget.context ? renderBack(goBack) : null}
            {organization && tabs.length > 0 && !stripInHeader ? sessionTabs : null}
            <ReconnectBanner status={appSnapshot.status} everOpen={everOpenRef.current} />
            <VaultBanner others={appSnapshot.others} />
            {!recovery ? (
              <section
                className="conversation-tools"
                id={toolsPanelId}
                ref={exportTools}
                aria-label="Find, select and export"
                tabIndex={-1}
                hidden={!toolsOpen}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229
                  )
                    return;
                  event.preventDefault();
                  closeTools();
                }}
              >
                <div className="conversation-tools-head">
                  <h2>{archives && assets ? "Find, select and export" : "Send history"}</h2>
                  <button type="button" aria-label="Close" title="Close" onClick={closeTools}>
                    ×
                  </button>
                </div>
                {!archiveOpen ? (
                  <DraftRecovery
                    key="draft-recovery"
                    api={durable}
                    onRestore={(text, sourceKey, attachments, excerpts) =>
                      restoreText(
                        sentWords(text),
                        attachments,
                        mintedRef.current.has(sourceKey)
                          ? agentDrafts.agent(sourceKey)
                          : chatAgentOf(sourceKey),
                        undefined,
                        excerpts,
                      )
                    }
                    onCommandState={settleExcerpts}
                  />
                ) : null}
                {selectedView &&
                !archiveOpen &&
                CHAT_CAPABILITIES[chatAgentOf(selectedView.sessionId)].transcriptSearch &&
                conversationSearch ? (
                  <RevisionSearch
                    key={selectedView.sessionId}
                    api={conversationSearch}
                    view={selectedView}
                    onNativePage={(page, generation) => {
                      let target: string | null = null;
                      viki.store.update(selectedView.sessionId, (current) => {
                        if (current.generation !== generation) return current;
                        const result = applyHistoryAnchorPage(current, page);
                        if (!result) return current;
                        target = result.turnId;
                        const at = result.view.turns.findIndex((turn) => turn.id === target);
                        // Another agent's messages come between the match and the newest ones.
                        const changedAfter =
                          chats.partsOf(current.sessionId) !== undefined &&
                          result.view.turns.slice(at + 1).some((turn) => turn.earlier);
                        return changedAfter ? { ...result.view, historyGap: true } : result.view;
                      });
                      if (!target) return false;
                      if (chatCovered) select(selectedView.sessionId);
                      clearSelection();
                      setTurnJump({ turnId: target, request: Date.now() });
                      return true;
                    }}
                    onJump={(turnId) => {
                      if (chatCovered) select(selectedView.sessionId);
                      setTurnJump({ turnId, request: Date.now() });
                    }}
                  />
                ) : null}
                {archives && assets && (
                  <ArchiveTools
                    assistantName={chatIdentity.assistantName}
                    api={archives}
                    assets={assets}
                    archive={selectionArchive}
                    onImport={setArchiveOpen}
                    recordMissing={selectedView?.historyError === "transcript_missing"}
                  />
                )}
                {archives && selectedId && chats.partsOf(selectedId) ? (
                  <p>{tf("chat.agent.export", { agent: agentLabel(chatAgentOf(selectedId)) })}</p>
                ) : null}
              </section>
            ) : null}
            {selectionShown && assets ? (
              <SelectionBar
                key={selectedView?.sessionId}
                assistantName={chatIdentity.assistantName}
                barRef={selectionBar}
                count={selectedTurns.size}
                archive={selectionArchive}
                assets={assets}
                recordMissing={selectedView?.historyError === "transcript_missing"}
                onSelectAll={selectAllTurns}
                onClose={exitSelection}
              />
            ) : null}
            {appReadiness}
            {railSaveNotice}
            {lateFailureNotice}
            {updateNotice}
            {tabWindowNote ? (
              <div className="readiness-banner">
                <span role="alert">{tabWindowNote}</span>
                <button type="button" className="btn alt sm" onClick={() => setTabWindowNote(null)}>
                  Dismiss
                </button>
              </div>
            ) : null}
            {terminalRefusedNotice}
            {sessionActionNotice}
            <div className="chat-setup-notices">
              <ChatOnlyBanner snapshot={shellSnapshot} onCommand={onCommand} />
              {!hasOwnAccount(selectedAgent) && (
                <ReadinessBanner snapshot={shellSnapshot} onCommand={onCommand} />
              )}
            </div>
            {agentChangesApi ? (
              <AgentChanges
                api={agentChangesApi}
                titleOf={(sessionId) => {
                  const title = lookups.titleOf(sessionId);
                  return title === "Untitled session" ? "" : title; // the cards say "Untitled chat"
                }}
                onChanged={() => {
                  void shellStore.refreshSettings();
                  // A chat can make, rename or delete a Bot: the rail reads its list again.
                  setBotsChanged((count) => count + 1);
                }}
                {...(routinesApi ? { routinesApi } : {})}
                {...(routinesStore
                  ? { onRoutinesChanged: () => void routinesStore.refresh() }
                  : {})}
              />
            ) : null}
          </>
        }
        messages={
          shownFileTab !== null ? fileView(shownFileTab, paneRequest(shownFileTab)) : chatMessages
        }
        {...(organization && !staleWindow && !archiveOpen
          ? {
              panes: {
                // Narrower than the panes need, one pane: the focused one, with every tab.
                root: multiPanes ? panes.layout.root : focusedGroup(panes.layout),
                // Shell puts the Message box in this pane: the focused chat pane, also while a
                // file pane has the focus.
                focused: panes.layout.focusedChat ?? panes.layout.focused,
                canSplit,
                pane: paneSlots,
                onDrop: dropOnPane,
                onResize: (splitId: string, sizes: readonly number[]) =>
                  updatePanes((l) => resizePane(l, splitId, sizes)),
              },
            }
          : {})}
        composer={
          shownFileTab !== null
            ? null
            : renderComposer(selectedId, editorKey, selectedView, true, "single")
        }
        overlay={
          toastOpen ? (
            <SessionLimitToast
              live={liveSummaries()}
              maxLiveSessions={maxLiveSessions}
              onClose={requestClose}
              onDismiss={() => setToastOpen(false)}
              onRaiseLimit={openLimitSetting}
            />
          ) : null
        }
        rightRail={rightRail}
        center={
          codeApi && codeRequest ? (
            <>
              {refusalNote ? (
                <div className="composer-refusal" role="alert">
                  {refusalNote}
                </div>
              ) : null}
              <CodePreview
                api={codeApi}
                folders={codeFolders}
                activeId={codeActive ? activeWorkspaceId : null}
                request={codeRequest}
                onQuote={(quote) => quoteSidebar(quote, codeRequest)}
                onClose={closeCodePreview}
                fontSize={codeFontPx}
                lineWrap={effectiveSettings?.["workbench.line_wrap"] === true}
                {...(codeRecovery ? { recovery: codeRecovery } : {})}
              />
            </>
          ) : undefined
        }
        statusBar={statusBar}
      />
      {palette}
      {fileFinder}
      {kanbanCount}
      {inbox}
      {arrivalStatus}
      {captureTriage}
      {retryReview}
      {renameDialog}
      {threadDialogs}
      {helpCenter}
      {decisionLauncher}
      {cardCheckRunner}
      {cardStartRunner}
      {cardHealRunner}
      {memoryReader &&
      botViewHere &&
      botMemoryApi &&
      memoryReader.workspaceId === botMemoryVaultId &&
      memoryReader.botId === botViewId &&
      botMemoryKept === "app" ? (
        <BotMemoryDialog
          api={botMemoryApi}
          workspaceId={memoryReader.workspaceId}
          bot={{ bot_id: memoryReader.botId, name: botViewName }}
          kept="app"
          initialRef={memoryReader.ref}
          onOpenUrl={viki.actions.openUrl}
          onClose={() => setMemoryReader(null)}
        />
      ) : null}
    </IdentityContext.Provider>
  );

  return withFolderPicker(app);
}
