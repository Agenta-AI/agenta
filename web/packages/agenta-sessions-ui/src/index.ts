/**
 * @agenta/sessions-ui — antd-free components over `@agenta/sessions`.
 *
 * The package exports controls, rows, and BOTH filter shells over the same atoms —
 * `SessionFiltersBar` (a toolbar above the results, the desktop default) and
 * `SessionFiltersPanel` (a rail beside them, what mobile renders at `lg`). The host picks; no
 * component here reads an env flag. Anything not yet portable — the agent roster — arrives as a
 * prop the app supplies, never an antd import here (eslint-enforced, see eslint.config.mjs).
 */
export {NAMED_SESSION_QUERY_KEYS, withRenamedSession} from "./renameCache"
export {SessionRow, type SessionRowProps} from "./SessionRow"
export {SESSION_MENU_TREE_LIST, SessionCardList, type SessionCardListProps} from "./SessionCardList"
export {
    SESSION_TREE_GEOMETRY,
    SessionTreeGuides,
    sessionTreeIndent,
    type SessionTreeGeometry,
} from "./SessionTreeGuides"
export {
    SessionTreeRowFrame,
    useSessionTreeStartedBy,
    type SessionTreeFrameRow,
} from "./SessionTreeRowFrame"
export {SessionTreeToggle} from "./SessionTreeToggle"
export {useSessionTree, type SessionTree, type UseSessionTreeArgs} from "./useSessionTree"
export {SessionAgentName} from "./SessionAgentName"
export {SessionPinButton} from "./SessionPinButton"
export {SessionStatusIcon} from "./SessionStatusIcon"
export {SessionAutomationKind} from "./SessionAutomationKind"
export {type SessionMenuEntry, isMenuDivider} from "./menu"
export {SessionRowContextMenu, type SessionRowContextMenuProps} from "./SessionRowContextMenu"
export {
    isSessionAutomationAction,
    mergeSessionMenuEntries,
    OPEN_SESSION_AUTOMATION_ACTION,
    sessionAutomationMenuEntries,
    VIEW_SESSION_DELIVERY_ACTION,
    type SessionAutomationActionKey,
} from "./automationMenu"
export {
    SessionListSkeleton,
    SessionListEmpty,
    SessionListLoadMore,
    SessionGroupHeader,
} from "./SessionListStates"
export {
    SessionSearchControl,
    SessionStatusControl,
    SessionStatusListControl,
    SessionStatusChipsControl,
    SessionAgentControl,
    SessionModeControl,
    SessionArchivedControl,
} from "./controls/SessionFilterControls"
export {SessionsListView, type SessionsListViewProps} from "./SessionsListView"
export {SessionFiltersPanel, type SessionFiltersPanelProps} from "./SessionFiltersPanel"
export {SessionFiltersBar, type SessionFiltersBarProps} from "./SessionFiltersBar"
export {SessionListCard, type SessionListCardProps} from "./SessionListCard"
export {SessionListPanel, type SessionListPanelProps} from "./SessionListPanel"
// The tab strip and its chips: the chat surface composes them itself, so each is exported
// rather than only the strip.
export {SessionTab, type SessionTabProps} from "./SessionTab"
export {SessionTabStrip, type SessionTabStripProps} from "./SessionTabStrip"
export {SessionTabDragItem, type SessionTabDragItemProps} from "./SessionTabDragItem"
export {
    SessionTabRail,
    useRequestSessionTabRename,
    type SessionTabRailProps,
} from "./SessionTabRail"
export {withSessionShortcutKeys, withShortcutKey} from "./menuShortcut"
export {SessionDeleteHost} from "./SessionDeleteHost"
export {
    useSessionActions,
    sessionMenuAccess,
    type SessionActionFailure,
    type SessionActionTarget,
    type SessionActionWords,
    type SessionMenuAccess,
    type SessionLocalCache,
    type SessionLinkResult,
    type UseSessionActionsOptions,
} from "./useSessionActions"
export {
    createSessionAutomationActions,
    type SessionAutomationOpeners,
} from "./sessionAutomationActions"
export {default as SessionRowActions, type SessionRowTarget} from "./SessionRowActions"
export {default as InlineRenameInput} from "./InlineRenameInput"
export {useInlineRename, type InlineRename} from "./useInlineRename"
export {useDeferredMenuSelect, type MenuSelect} from "./useDeferredMenuSelect"
export {useSessionRowChrome, type SessionRowChrome} from "./useSessionRowChrome"
// Chat sharing: the Share dialog, its button and chip, and the shared sharing parts.
export * from "./sharing"
