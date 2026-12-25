/** @agenta/ui/view-stack: views over the root of a pane, with back, a breadcrumb and a leave guard. */
export {useOptionalViewStack, useViewStack, ViewRequestContext, type ViewHeader} from "./context"
export {
    defineView,
    useSetViewParams,
    useViewForm,
    useViewHeader,
    useViewStep,
    useViewTitle,
    ViewFooterStart,
} from "./hooks"
export {ViewStackHost, type ViewStackHostProps} from "./ViewStackHost"
export {RequestedView, type RequestedViewProps} from "./RequestedView"
export {viewRequest} from "./eraseView"
export {ViewDialogHost, type ViewDialogHostProps} from "./ViewDialogHost"
export {ViewStep, viewEnterClass, type ViewDirection} from "./ViewStep"
export {restartSystemBack, useSystemBack, type SystemBackRank} from "./systemBack"
export {useViewOpener} from "./useViewOpener"
export {ReportOpenViewItemContext, type OpenViewItem} from "./openItem"
export type {
    ConfigItemRef,
    ViewApply,
    ViewDef,
    ViewDepth,
    ViewForm,
    ViewInnerStep,
    ViewNav,
    ViewProps,
    ViewPush,
    ViewRequest,
    ViewSaveResult,
    ViewSectionCrumb,
    ViewStack,
    ViewTarget,
} from "./types"
