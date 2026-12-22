import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {invalidateEvaluatorsListCache} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import screenCatalog from "@agenta/i18n/catalogs/observability.screen"
import {useObservability} from "@agenta/observability"
import {
    ObservabilityRangePicker,
    ObservabilityToolbar,
    TracesDisplayMenu,
    useAutoRefresh,
    useTracesView,
} from "@agenta/observability-ui"
import {AddActionsDropdown, deleteTraceModalAtom} from "@agenta/observability-ui"
import {useIsNarrowScreen} from "@agenta/ui/hooks"
import {PageLayout} from "@agenta/ui/layout"
import {ChatsIcon, NetworkIcon} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"
import {useSetAtom} from "jotai"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import {PageTitle} from "@/components/PageTitle"
import {ScreenScaffold} from "@/components/ScreenScaffold"
import {projectHomeUrl} from "@/lib/context"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {useProjectPermissionState} from "../context/useProjectPermission"
import {useDeveloperViewEnabled} from "../developer/developerViewAccess"
import {useRouteAppId} from "../developer/useRouteAppId"
import {AppShell} from "../nav/AppShell"
import {NavDrawer} from "../nav/NavDrawer"

import {useAddToTestsetAction} from "./addToTestset/useAddToTestsetAction"
import {ObservabilityAppFilter} from "./ObservabilityAppFilter"
import {useObservabilityAppScope, useSelectObservabilityApp} from "./observabilityAppScope"
import {useAddAllMatchingAction} from "./queueAll/useAddAllMatchingAction"
import {selectedTraceIds} from "./selectedTraceIds"
import {useObservabilitySessionUrl} from "./sessionDrawer/useObservabilitySessionUrl"
import {SessionsList} from "./SessionsList"
import {SessionsTable} from "./SessionsTable"
import {TracesFilters} from "./TracesFilters"
import {TracesList} from "./TracesList"
import {TracesTable} from "./TracesTable"
import {useObservabilityTab, type ObservabilityTab} from "./useObservabilityTab"
import {useTracesExportBinding} from "./useTracesExportBinding"

// Loaded on the first session opened, so the page everyone opens does not carry the drawer.
const ObservabilitySessionDrawer = dynamic(
    () => import("./sessionDrawer/ObservabilitySessionDrawer"),
    {ssr: false},
)

/**
 * Project-wide observability.
 *
 * This app replaces the desktop one, so the screen is not phone-only: `AppShell` gives it the
 * persistent rail at lg+, the hamburger only appears below lg, and the body runs the full
 * content width the way the desktop table does.
 *
 * Both the toolbar and the range picker are the SAME components the desktop renders, so search,
 * Root/LLM/All, realtime and auto-refresh behave identically here without a line of mobile-only
 * chrome. Export and delete are hidden by omitting their handlers, which is how the toolbar
 * expresses a capability the host does not offer — not a fork.
 */
/** The same two tabs, with the same icons, the desktop header shows. */
const TabLabel = ({tab}: {tab: ObservabilityTab}) => {
    const t = useT(screenCatalog)
    return (
        <span className="flex items-center gap-2">
            {tab === "traces" ? <NetworkIcon size={16} /> : <ChatsIcon size={16} />}
            <span>
                {tab === "traces"
                    ? t("observability.screen.tracesTab")
                    : t("observability.screen.sessionsTab")}
            </span>
        </span>
    )
}

const TAB_ITEMS = [
    {key: "traces", label: <TabLabel tab="traces" />},
    {key: "sessions", label: <TabLabel tab="sessions" />},
]

const ObservabilityContent = ({
    workspaceId,
    projectId,
    appFilterEnabled,
    routeAppId,
    showAppFilter,
}: {
    workspaceId: string
    projectId: string
    appFilterEnabled: boolean
    routeAppId: string | null
    /** False inside the app menu: the app comes from the path. */
    showAppFilter: boolean
}) => {
    const t = useT(screenCatalog)
    useBindProjectContext(projectId)
    const [tab, setTab] = useObservabilityTab()
    // This whole screen is trace content. A role without `view_spans` reads none of it, so the
    // route itself leads back to the project rather than to a page of refusals.
    const router = useRouter()
    const spans = useProjectPermissionState(projectId, "view_spans")
    useEffect(() => {
        if (!spans.pending && !spans.allowed)
            void router.replace(projectHomeUrl({workspaceId, projectId}))
    }, [spans.allowed, spans.pending, projectId, router, workspaceId])

    const onAppChange = useSelectObservabilityApp()
    const tracesFilters = tab === "traces" ? <TracesFilters /> : undefined

    const session = useObservabilitySessionUrl()
    // Mounted once a session has been opened, and kept so the panel can slide out.
    const [sessionDrawerRequested, setSessionDrawerRequested] = useState(false)
    if (session.sessionId !== null && !sessionDrawerRequested) setSessionDrawerRequested(true)

    const isNarrow = useIsNarrowScreen()
    // Selection lives in the table; the narrow card list has none. Anything that acts on a
    // selection is only meaningful when the table is what is on screen.

    const showsTable = !isNarrow
    const [tracesView, updateTracesView] = useTracesView()
    const bodyRef = useRef<HTMLDivElement | null>(null)

    // The selection lives in the shared atom: the toolbar's Delete button reads it to enable.
    const {
        fetchTraces,
        fetchAnnotations,
        traces,
        selectedRowKeys,
        setSelectedRowKeys,
        filters,
        sort,
        traceTabs,
    } = useObservability()
    // Not `useSessions()`: that would load sessions and their spans on the Traces tab too.
    const queryClient = useQueryClient()

    // Swallow the refetch results: the toolbar only needs the promise to settle.
    const {onExport, isExporting, canExportData} = useTracesExportBinding(
        projectId,
        appFilterEnabled ? routeAppId : null,
    )
    const openDeleteModal = useSetAtom(deleteTraceModalAtom)
    // Rows are keyed by span id; delete and the queue take trace ids.
    const traceIds = useMemo(
        () => selectedTraceIds(traces, selectedRowKeys),
        [traces, selectedRowKeys],
    )
    const clearSelection = useCallback(() => setSelectedRowKeys([]), [setSelectedRowKeys])
    // The atom outlives the screen and the app scope; a selection never carries across either.
    useEffect(() => clearSelection, [clearSelection, appFilterEnabled, routeAppId])
    const addToTestset = useAddToTestsetAction(projectId, selectedRowKeys.map(String))
    const queueAllMatching = useAddAllMatchingAction({
        workspaceId,
        projectId,
        appId: (appFilterEnabled && routeAppId) || "",
        filters,
        sort,
        traceTabs,
        hasTraces: traces.length > 0,
    })

    const onDelete = useCallback(
        () => openDeleteModal({isOpen: true, traceIds, onClose: clearSelection}),
        [openDeleteModal, traceIds, clearSelection],
    )

    const onRefresh = useCallback(async () => {
        // As in the old app: the annotations reload with the traces, and the evaluator list too,
        // so a new score shows in its evaluator column.
        if (tab === "traces") {
            await Promise.all([fetchAnnotations(), fetchTraces()])
            invalidateEvaluatorsListCache()
        } else
            await Promise.all([
                queryClient.invalidateQueries({queryKey: ["sessions"]}),
                queryClient.invalidateQueries({queryKey: ["session_spans"]}),
            ])
    }, [tab, fetchAnnotations, fetchTraces, queryClient])
    const autoRefresh = useAutoRefresh(onRefresh)

    return (
        <>
            <PageTitle title={t("observability.screen.title")} />
            <AppShell workspaceId={workspaceId} projectId={projectId}>
                <ScreenScaffold
                    fill
                    header={
                        <div className="flex items-center gap-2 px-4 pt-3 lg:hidden">
                            <NavDrawer workspaceId={workspaceId} projectId={projectId} />
                        </div>
                    }
                >
                    {/* The desktop app shows a table, so at lg+ so does this. Below lg the same
                        rows stack, which is the only presentation that fits a phone. */}
                    <PageLayout
                        title={t("observability.screen.title")}
                        className="h-full overflow-hidden"
                        headerTabsProps={{
                            items: TAB_ITEMS,
                            activeKey: tab,
                            onChange: (key) => setTab(key as ObservabilityTab),
                        }}
                    >
                        <ObservabilityToolbar
                            componentType={tab}
                            onRefresh={autoRefresh.refresh}
                            refreshTrigger={autoRefresh.refreshTrigger}
                            sortSlot={<ObservabilityRangePicker />}
                            filtersSlot={
                                showAppFilter ? (
                                    <>
                                        {tracesFilters}
                                        <ObservabilityAppFilter
                                            projectId={projectId}
                                            value={routeAppId}
                                            onChange={onAppChange}
                                        />
                                    </>
                                ) : (
                                    tracesFilters
                                )
                            }
                            displaySlot={
                                tab === "traces" && showsTable ? (
                                    <TracesDisplayMenu
                                        view={tracesView}
                                        onViewChange={updateTracesView}
                                    />
                                ) : undefined
                            }
                            onExport={tab === "traces" && canExportData ? onExport : undefined}
                            isExporting={isExporting}
                            onDelete={tab === "traces" && showsTable ? onDelete : undefined}
                            actionsSlot={
                                tab === "traces" && showsTable ? (
                                    <AddActionsDropdown
                                        testsetAction={addToTestset.testsetAction}
                                        queueAction={{
                                            itemType: "traces",
                                            itemIds: traceIds,
                                            label:
                                                traceIds.length > 0
                                                    ? t("observability.screen.addSelectedToQueue", {
                                                          count: traceIds.length,
                                                      })
                                                    : t(
                                                          "observability.screen.addSelectedToQueueNone",
                                                      ),
                                            disabled: traceIds.length === 0,
                                            onItemsAdded: clearSelection,
                                        }}
                                        queueAllMatchingAction={queueAllMatching}
                                    />
                                ) : undefined
                            }
                        />
                        <div
                            ref={bodyRef}
                            // The phone cards hang into the page gutter by their 16px padding, so
                            // their icons sit on the title's line (ALIGN-01).
                            className={`flex min-h-0 flex-1 flex-col overflow-hidden ${showsTable ? "w-full" : "-mx-4"}`}
                        >
                            {/* Cards on a phone, the real table on anything wider. The tables size
                            themselves from this flex parent, so there is no height to thread
                            through — gating on a measured one just showed cards until it
                            resolved, chrome and all. */}
                            {tab === "sessions" ? (
                                !showsTable ? (
                                    <div className="min-h-0 flex-1 overflow-y-auto pb-6">
                                        <SessionsList onOpenSession={session.open} />
                                    </div>
                                ) : (
                                    <SessionsTable onOpenSession={session.open} />
                                )
                            ) : !showsTable ? (
                                <div className="min-h-0 flex-1 overflow-y-auto pb-6">
                                    <TracesList />
                                </div>
                            ) : (
                                <TracesTable
                                    selectedRowKeys={selectedRowKeys}
                                    onSelectionChange={setSelectedRowKeys}
                                    view={tracesView}
                                    onViewChange={updateTracesView}
                                />
                            )}
                        </div>
                        {sessionDrawerRequested ? (
                            <ObservabilitySessionDrawer
                                sessionId={session.sessionId}
                                onSelectSession={session.open}
                            />
                        ) : null}
                        {addToTestset.sheet}
                    </PageLayout>
                </ScreenScaffold>
            </AppShell>
        </>
    )
}

/**
 * Project wide, which is the scope seam's own default, unless the app filter developer view is
 * on: then `?app=` scopes the queries and the toolbar gets a picker.
 *
 * The content subscribes to the traces query as soon as it renders, so a link with `?app=` waits
 * here for the answer on the view. Without that wait its first request would be project wide.
 */
export const ObservabilityScreen = ({
    workspaceId,
    projectId,
}: {
    workspaceId: string
    projectId: string
}) => {
    const appFilterView = useDeveloperViewEnabled("observability-app-filter")
    const appFilterEnabled = appFilterView === true
    const {appId: routeAppId, fromPath} = useRouteAppId()
    useObservabilityAppScope(appFilterEnabled ? routeAppId : null)

    if (appFilterView === null && routeAppId !== null) return null
    return (
        <ObservabilityContent
            workspaceId={workspaceId}
            projectId={projectId}
            appFilterEnabled={appFilterEnabled}
            routeAppId={routeAppId}
            showAppFilter={appFilterEnabled && !fromPath}
        />
    )
}

export default ObservabilityScreen
