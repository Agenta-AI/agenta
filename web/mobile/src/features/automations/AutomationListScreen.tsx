import {useCallback, useMemo, useState, type ReactNode} from "react"

import {
    agentLabel,
    AutomationLastRunCell,
    AutomationListNoMatch,
    automationStatus,
    type Automation,
    type AutomationListView,
    DEFAULT_AUTOMATION_LIST_VIEW,
    deriveAutomationList,
    isDefaultAutomationListView,
    runsWhenLabel,
    useAutomations,
    useAutomationText,
} from "@agenta/automation-ui"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {LoadError} from "@agenta/ui/components/presentational"
import {PageToolbar} from "@agenta/ui/composed"
import {useFilterMenuView} from "@agenta/ui/filter-menu"
import {
    LIST_COLUMN_WIDTH,
    ListTable,
    ListTableNameCell,
    ListTableViewToggle,
    type ListTableColumn,
    useListTableFits,
} from "@agenta/ui/list-table"
import {Button} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {AgentBuilderButton} from "../agent-pages/AgentBuilderButton"
import {AskBuilder} from "../builder/AskBuilder"
import type {BuilderSubject} from "../builder/pageContext"
import {usePublishPickOptions} from "../builder/pickOptions"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {FeatureOnboarding} from "../education/FeatureOnboarding"
import {HowThisWorksButton} from "../education/HowThisWorksButton"
import {PageLayout, type PageLayoutProps} from "../page-layout/PageLayout"

import {AutomationActionsMenu} from "./AutomationActionsMenu"
import {AutomationAgentStarters} from "./AutomationAgentStarters"
import {AutomationCardBody} from "./AutomationCardBody"
import {AutomationFilterMenu} from "./AutomationFilterMenu"
import {AutomationKindMark} from "./AutomationKindMark"
import {AutomationStatusMark} from "./AutomationStatusMark"

/** The column minima plus gaps set the width below which the table scrolls sideways. */

type ScreenText = ReturnType<typeof useT<[typeof automationsScreensCatalog]>>

// One agent's page has no Agent column: every row runs that agent.
const wideColumns = (t: ScreenText, oneAgent: boolean): ListTableColumn[] => [
    nameColumn(t),
    ...(oneAgent
        ? []
        : [
              {
                  key: "agent",
                  label: t("automations.screens.columnAgent"),
                  width: LIST_COLUMN_WIDTH.name,
              },
          ]),
    {
        key: "status",
        label: t("automations.screens.columnStatus"),
        width: LIST_COLUMN_WIDTH.secondary,
    },
    lastRunColumn(t),
    actionsColumn(t),
]
// A phone keeps the name and whether it is doing anything; the kind tile already says schedule
// or event, and status, cadence and agent wait on the detail screen.
const narrowColumns = (t: ScreenText): ListTableColumn[] => [
    nameColumn(t),
    // "2d ago" fits; the run count under it truncates, so the name keeps the width.
    lastRunColumn(t, "76px"),
    actionsColumn(t),
]
const nameColumn = (t: ScreenText): ListTableColumn => ({
    key: "name",
    label: t("automations.screens.columnAutomation"),
    width: LIST_COLUMN_WIDTH.primary,
})
const lastRunColumn = (t: ScreenText, width = "128px"): ListTableColumn => ({
    key: "lastRun",
    label: t("automations.screens.columnLastRun"),
    width,
})
const actionsColumn = (t: ScreenText): ListTableColumn => ({
    key: "actions",
    label: t("automations.screens.columnActions"),
    srOnly: true,
    width: LIST_COLUMN_WIDTH.actions,
})

/** Narrower than this, the list keeps the name and the last run only. */
const WIDE_MIN_WIDTH = 690
const NARROW_MIN_WIDTH = 300

const ASK_SUBJECT: BuilderSubject = {kind: "automations"}

const stayOnList = () => undefined

/** One agent's page opens an automation and New as views over the list, not as pages. */
export interface AgentAutomationsPage {
    openAutomation: (automation: Automation, openRuns?: boolean) => void
    /** Absent until the agent's revision loads. */
    newAutomation?: () => void
    /** Puts the list inside the page's view stack. */
    wrapBody: (body: ReactNode) => ReactNode
    /** While a view is open: no head or toolbar, and the view fills the page. */
    viewsOpen: boolean
    screen?: PageLayoutProps["screen"]
}

/**
 * The shared `ListTable` rather than the `DataTable`: this table needs `minmax()`/`fr` columns,
 * no vertical rules and 13/14 row padding, which the `DataTable` fixed `<colgroup>` cannot express.
 */
export const AutomationListScreen = ({
    workspaceId,
    projectId,
    agentId,
    agentPage,
}: {
    workspaceId: string
    projectId: string
    /** One agent's Automations page: only its automations, and new ones run it. */
    agentId?: string
    agentPage?: AgentAutomationsPage
}) => {
    useBindProjectContext(projectId)
    const t = useT(automationsScreensCatalog)
    const tAgent = useT(agentSidebarCatalog, agentPagesPageCatalog)
    useAutomationText()
    const router = useRouter()
    const base = `/w/${workspaceId}/p/${projectId}`
    const [search, setSearch] = useState("")
    // Grouping and the view mode are how a reader chose to read the list; the filters are a
    // question they were asking at the time, so only the first two survive a reload.
    const [view, setView] = useFilterMenuView<AutomationListView>({
        key: agentId ? "agenta:agent-automations:view" : "agenta:automations:view",
        fallback: DEFAULT_AUTOMATION_LIST_VIEW,
        persist: ["group", "mode"],
    })
    const setMode = useCallback(
        (mode: AutomationListView["mode"]) => setView({...view, mode}),
        [setView, view],
    )
    // The table's own width, not the window's: an open right pane narrows it too.
    const {ref: tableRef, fits} = useListTableFits(WIDE_MIN_WIDTH)
    const narrow = !fits
    // Group headings carry a chevron, so it has to do something: collapsed keys, not a flag per
    // group, because the groups themselves come and go as the view changes.
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
    const toggleGroup = useCallback(
        (key: string) =>
            setCollapsed((current) => {
                const next = new Set(current)
                if (!next.delete(key)) next.add(key)
                return next
            }),
        [],
    )
    // The rows label from the same names the search matched on, so the two can never disagree.
    const all = useAutomations(search)
    const {error, refetch, agentNames, agentsReady} = all
    // A binding still resolving has no agent yet, so one agent's list waits for it.
    const isLoading = all.isLoading || (Boolean(agentId) && !agentsReady)
    const automations = useMemo(
        () =>
            agentId
                ? all.automations.filter((automation) => automation.agentId === agentId)
                : all.automations,
        [agentId, all.automations],
    )
    usePublishPickOptions(
        useMemo(
            () => automations.map((automation) => ({id: automation.id, name: automation.name})),
            [automations],
        ),
        isLoading,
        Boolean(error),
    )

    // The menu's Agent row offers the same roster the rows label from, named the same way.
    const agents = useMemo(
        () =>
            [...agentNames]
                .map(([id, name]) => ({id, name: name.trim()}))
                .filter((agent) => agent.id && agent.name),
        [agentNames],
    )

    // The Agent cell's label, resolved the same way for a row and a card.
    const agentName = useCallback(
        (automation: Automation) =>
            agentLabel(
                automation.agentId,
                agentNames.get(automation.agentId ?? "")?.trim() || null,
                agentsReady,
            ),
        [agentNames, agentsReady],
    )

    const term = search.trim()
    const isEmpty = !isLoading && !error && automations.length === 0
    // Filters narrow client-side, so with no search term an empty list means the project has none.
    const projectEmpty = isEmpty && !term
    const groups = useMemo(
        () => deriveAutomationList(automations, view, agentNames),
        // The group headings are text, so the groups are cut again when the language changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [agentNames, automations, t, view],
    )

    const body = (() => {
        if (error)
            return (
                <LoadError framed title={t("automations.screens.loadFailed")} onRetry={refetch} />
            )

        return (
            <ListTable
                ref={tableRef}
                columns={narrow ? narrowColumns(t) : wideColumns(t, Boolean(agentId))}
                minWidth={narrow ? NARROW_MIN_WIDTH : WIDE_MIN_WIDTH}
                view={view.mode}
                // A card holds a status line, a cadence and an agent; narrower than this the
                // cadence wraps and the grid reads as a wall of text.
                cardMinWidth={300}
                loading={isLoading}
                groups={groups.map((group) => ({
                    key: group.key,
                    label: group.label,
                    rows: group.automations,
                }))}
                rowKey={(automation) => automation.id}
                onOpenRow={(automation) =>
                    agentPage
                        ? agentPage.openAutomation(automation)
                        : void router.push(`${base}/automations/${automation.id}`)
                }
                collapsedKeys={collapsed}
                onToggleGroup={toggleGroup}
                showGroupCount
                empty={
                    // The project has automations; the search or the filters hid them.
                    <AutomationListNoMatch
                        term={term || undefined}
                        onClear={
                            term
                                ? () => setSearch("")
                                : isDefaultAutomationListView(view)
                                  ? undefined
                                  : // The mode survives: it is how the reader chose to read the
                                    // list, not what they narrowed it to.
                                    () =>
                                        setView({
                                            ...DEFAULT_AUTOMATION_LIST_VIEW,
                                            mode: view.mode,
                                        })
                        }
                    />
                }
                renderCard={(automation) => (
                    <AutomationCardBody
                        automation={automation}
                        agentName={agentId ? null : agentName(automation)}
                        base={base}
                    />
                )}
                renderRow={(automation) => {
                    // Run outcomes land in W6; until then nothing here has failed.
                    const status = automationStatus(automation, false)
                    const runsWhen = runsWhenLabel(automation)
                    const name = agentName(automation)

                    return (
                        <>
                            <ListTableNameCell
                                mark={<AutomationKindMark kind={automation.kind} size={32} />}
                                title={automation.name}
                                meta={runsWhen}
                            />

                            {narrow || agentId ? null : name ? (
                                <span className="flex min-w-0 items-center gap-1.5">
                                    {/* The agent's own mark, not a generic robot — a column of
                                        identical icons identifies nothing. Same tile the agent
                                        picker draws, so the row and the control that set it
                                        match. */}
                                    <AgentChip
                                        workflowId={automation.agentId}
                                        box="size-5"
                                        glyph={13}
                                    />
                                    <span
                                        className="truncate text-body-sm text-foreground"
                                        title={name}
                                    >
                                        {name}
                                    </span>
                                </span>
                            ) : (
                                <span className="text-body-sm text-muted-foreground">—</span>
                            )}

                            {narrow ? null : <AutomationStatusMark status={status} />}

                            <AutomationLastRunCell automation={automation} />

                            {/* The menu's own clicks are not the row's: without this every menu
                                press would also open the detail screen. */}
                            <span
                                className="flex justify-end"
                                onClick={(event) => event.stopPropagation()}
                                onKeyDown={(event) => event.stopPropagation()}
                            >
                                <AutomationActionsMenu
                                    automation={automation}
                                    base={base}
                                    surface="list"
                                    // One agent's page keeps the list: a delete stays here.
                                    onLeave={agentPage ? stayOnList : undefined}
                                    onOpenRuns={
                                        agentPage
                                            ? () => agentPage.openAutomation(automation, true)
                                            : undefined
                                    }
                                />
                            </span>
                        </>
                    )
                }}
            />
        )
    })()

    return (
        <>
            <PageLayout
                workspaceId={workspaceId}
                projectId={projectId}
                title={
                    agentId
                        ? tAgent("agentSidebar.automations")
                        : t("automations.screens.pageTitle")
                }
                description={
                    agentId
                        ? tAgent("agentPages.page.automationsDescription")
                        : t("automations.screens.pageDescription")
                }
                screen={agentPage?.screen}
                fillBody={agentPage?.viewsOpen}
                headClassName={agentPage?.viewsOpen ? "hidden" : undefined}
                toolbar={
                    projectEmpty || agentPage?.viewsOpen ? undefined : (
                        <PageToolbar
                            search={search}
                            onSearchChange={setSearch}
                            searchPlaceholder={t("automations.screens.searchPlaceholder")}
                            actions={
                                <AutomationFilterMenu
                                    view={view}
                                    onChange={setView}
                                    agents={agentId ? undefined : agents}
                                />
                            }
                            end={<ListTableViewToggle value={view.mode} onChange={setMode} />}
                        />
                    )
                }
                actions={
                    <>
                        {/* Hidden on a phone, where the title needs the width. */}
                        {projectEmpty ? null : (
                            <HowThisWorksButton guide="automations" className="max-lg:hidden" />
                        )}
                        {agentId ? (
                            <AgentBuilderButton />
                        ) : (
                            <AskBuilder
                                subject={ASK_SUBJECT}
                                workspaceId={workspaceId}
                                projectId={projectId}
                            />
                        )}
                        <Button
                            onClick={() =>
                                agentPage?.newAutomation
                                    ? agentPage.newAutomation()
                                    : void router.push({
                                          pathname: `${base}/automations/new`,
                                          query: agentId ? {agent: agentId} : undefined,
                                      })
                            }
                        >
                            <Plus />
                            {t("automations.screens.newAutomation")}
                        </Button>
                    </>
                }
            >
                {(agentPage?.wrapBody ?? ((node: ReactNode) => node))(
                    projectEmpty ? (
                        <FeatureOnboarding guideKey="automations" base={base}>
                            {/* One agent's page has no agent to pick; New automation is in the title row. */}
                            {agentId ? <></> : <AutomationAgentStarters base={base} />}
                        </FeatureOnboarding>
                    ) : (
                        body
                    ),
                )}
            </PageLayout>
        </>
    )
}
