/** @agenta/ui/pane: the one right pane. Its frame, bar, view header, body, footer and states. */
export type {
    PaneAction,
    PaneCrumb,
    PaneCrumbTitle,
    PaneKind,
    PaneLayout,
    PaneLoad,
    PaneMenuItem,
    PaneSaveStatus,
    PaneSize,
    PaneTab,
    PaneTabStatus,
} from "./types"
export {PaneFeaturesProvider, usePaneFeatures, type PaneFeatures} from "./features"
export {
    clampPaneWidth,
    isNarrowPane,
    PANE_DEFAULT_WIDTH,
    paneMode,
    type PaneModeInput,
} from "./paneMode"
export {PaneLayoutProvider, useIsPanePhone, usePaneLayout, usePaneMode} from "./layoutContext"
export {PaneFrame, type PaneFrameProps} from "./PaneFrame"
export {isFreeEscape} from "./escape"
export {PanePage, type PanePageProps} from "./PanePage"
export {PaneShell, type PaneShellProps} from "./PaneShell"
export {usePaneAnnounce, type PaneAnnounce} from "./PaneAnnouncer"
export {PaneBar, type PaneAddMenu, type PaneBarProps} from "./PaneBar"
export {paneTabId} from "./PaneTabButton"
export {PaneSaveIndicator, PaneSaveToast} from "./PaneSaveIndicator"
export {PaneMoreMenu} from "./PaneMoreMenu"
export {PaneIconButton, type PaneIconButtonProps} from "./PaneIconButton"
export {PaneSegments, type PaneSegment, type PaneSegmentsProps} from "./PaneSegments"
export {PaneHeaderAction, PaneViewHeader, type PaneViewHeaderProps} from "./PaneViewHeader"
export {PaneBody, type PaneBodyProps} from "./PaneBody"
export {PaneFooter, PaneFooterSlotContext, type PaneFooterProps} from "./PaneFooter"
export {useClaimsPageFocus} from "./pageFocus"
export {PanePinnedAction, type PanePinnedActionProps} from "./PanePinnedAction"
export {PaneInnerView, PaneRoot, type PaneInnerViewProps, type PaneRootProps} from "./PaneRoot"
export {PaneLoadView, type PaneLoadViewProps} from "./PaneLoadView"
export {lazyPaneContent, type LazyPaneContentOptions} from "./lazyPaneContent"
export {
    UnsavedChangesDialog,
    type LeaveAnswer,
    type LeaveProblem,
    type LeaveQuestion,
    type UnsavedChangesDialogProps,
} from "./UnsavedChangesDialog"
export {PaneDialog} from "./PaneDialog"
export {usePaneSheet} from "./usePaneSheet"
export {PaneDialogFrame, type PaneDialogFrameProps} from "./PaneDialogFrame"
export {PaneConfirmDialog, type PaneConfirmDialogProps} from "./PaneConfirmDialog"
export {
    PaneSearchList,
    PaneSearchMenu,
    type PaneSearchListProps,
    type PaneSearchMenuProps,
    type SearchMenuGroup,
    type SearchMenuList,
    type SearchMenuRow,
} from "./PaneSearchMenu"
export {
    PaneToastContext,
    PaneToaster,
    PaneToastProvider,
    usePaneFoot,
    usePaneToast,
    usePaneToastPlace,
    type PaneToast,
    type PaneToastInput,
} from "./PaneToaster"
export {useScopeBadge} from "./useScopeBadge"
export {RightPane, RightPaneHost, type RightPaneHostProps, type RightPaneProps} from "./RightPane"
