import {useCallback, useMemo, useState, type ReactNode} from "react"

import {
    agentLabel,
    AutomationCard,
    AutomationDeleteDialog,
    AutomationRow,
    DEFAULT_AUTOMATION_LIST_VIEW,
    deriveAutomationList,
    useAutomationRowActions,
    useAutomations,
    useAutomationText,
    type Automation,
    type AutomationListView,
    type AutomationRowHost,
} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, EmptyBlock, ListGroup, ListGroupSkeleton, PageToolbar} from "@agenta/ui/composed"
import {useFilterMenuView} from "@agenta/ui/filter-menu"
import {ListTable, ListTableViewToggle, useListTableFits} from "@agenta/ui/list-table"
import {PanePage} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Button} from "@agenta/ui/ui"
import {Funnel, Lightning, MagnifyingGlass, Plus} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {AgentBuilderButton} from "../agent-pages/AgentBuilderButton"
import {AskBuilder} from "../builder/AskBuilder"
import type {BuilderSubject} from "../builder/pageContext"
import {usePublishPickOptions} from "../builder/pickOptions"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {FeatureOnboarding} from "../education/FeatureOnboarding"
import {HowThisWorksButton} from "../education/HowThisWorksButton"
import {PageLayout, type PageLayoutProps} from "../page-layout/PageLayout"

import {AutomationAgentStarters} from "./AutomationAgentStarters"
import {AutomationFilterMenu} from "./AutomationFilterMenu"
import {useStartAutomationRun} from "./useAutomationRunNow"

/** Narrower than this, the last run goes to the second line. */
const WIDE_MIN_WIDTH = 690

const ASK_SUBJECT: BuilderSubject = {kind: "automations"}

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

/** Every automation of the project, or of one agent: the pane's rows with more facts, or cards. */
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
    const t = useT(
        automationsScreensCatalog,
        automationsEditorCatalog,
        automationsPanelCatalog,
        commonCatalog,
    )
    const tAgent = useT(agentSidebarCatalog, agentPagesPageCatalog)
    useAutomationText()
    const router = useRouter()
    const phone = useIsPhone()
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
    // The list's own width, not the window's: an open right pane narrows it too.
    const {ref: tableRef, fits} = useListTableFits(WIDE_MIN_WIDTH)
    // The rows label from the same names the search matched on, so the two can never disagree.
    const all = useAutomations(search)
    const {refetch, agentNames, agentsReady} = all
    // One agent's list needs each binding: a failed lookup would hide that agent's automation.
    const error = all.error ?? (agentId && all.bindingsFailed)
    const isLoading = !error && (all.isLoading || (Boolean(agentId) && !agentsReady))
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
        refetch,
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

    // A search or a filter swaps the rows at once; only a row made or deleted folds.
    const foldKey = JSON.stringify([term, view])
    const {start} = useStartAutomationRun(base)
    const actions = useAutomationRowActions()
    const [deleting, setDeleting] = useState<Automation | null>(null)
    const open = (automation: Automation, openRuns = false) =>
        agentPage
            ? agentPage.openAutomation(automation, openRuns)
            : void router.push(
                  `${base}/automations/${automation.id}${openRuns ? "?view=runs" : ""}`,
              )
    const host: AutomationRowHost = {
        canEdit: true,
        onOpen: (automation) => open(automation),
        onOpenRuns: (automation) => open(automation, true),
        onDelete: setDeleting,
        runNow: {kind: "session", run: (automation) => void start(automation)},
        actions,
        facts: (automation) => ({
            agentName: agentId ? null : agentName(automation),
            lastRun: fits ? "end" : "meta",
        }),
    }
    const resetFilters = () => setView({...DEFAULT_AUTOMATION_LIST_VIEW, mode: view.mode})

    const body = (() => {
        if (error)
            return (
                <Banner
                    tone="destructive"
                    actions={[{label: t("common.retry"), onSelect: refetch, busy: all.isFetching}]}
                >
                    {t("automations.screens.loadFailed")}
                </Banner>
            )
        const noMatch = (
            <EmptyBlock
                icon={term ? <MagnifyingGlass /> : <Funnel />}
                title={
                    term
                        ? t("automations.editor.noMatchTerm", {term})
                        : t("automations.editor.noMatchFilters")
                }
                description={
                    term
                        ? t("automations.editor.noMatchTermBody")
                        : t("automations.editor.noMatchFiltersBody")
                }
                action={
                    term
                        ? {
                              label: t("automations.editor.clearSearch"),
                              onSelect: () => setSearch(""),
                          }
                        : {
                              label: t("automations.editor.resetFilters"),
                              onSelect: resetFilters,
                          }
                }
            />
        )
        if (view.mode !== "list")
            return (
                <ListTable
                    columns={[]}
                    view={view.mode}
                    // Narrower than this a card's cadence wraps.
                    cardMinWidth={300}
                    loading={isLoading}
                    groups={groups.map((group) => ({
                        key: group.key,
                        label: group.label,
                        rows: group.automations,
                    }))}
                    rowKey={(automation) => automation.id}
                    onOpenRow={(automation) => open(automation)}
                    empty={noMatch}
                    renderCard={(automation) => (
                        <AutomationCard automation={automation} host={host} />
                    )}
                    renderRow={() => null}
                />
            )
        return (
            <div ref={tableRef} className="flex min-w-0 flex-col gap-4">
                {isLoading ? (
                    <>
                        <ListGroupSkeleton rows={3} label lines={2} end />
                        <ListGroupSkeleton rows={3} label lines={2} end />
                    </>
                ) : groups.length === 0 ? (
                    noMatch
                ) : (
                    groups.map((group) => (
                        <ListGroup
                            key={group.key}
                            lines={2}
                            foldKey={foldKey}
                            {...(group.label
                                ? {label: {children: group.label}}
                                : {"aria-label": t("automations.screens.pageTitle")})}
                        >
                            {group.automations.map((automation) => (
                                <AutomationRow
                                    key={automation.id}
                                    automation={automation}
                                    host={host}
                                />
                            ))}
                        </ListGroup>
                    ))
                )}
            </div>
        )
    })()

    const wrapBody =
        agentPage?.wrapBody ??
        ((node: ReactNode) => (
            <PanePage phone={phone} features={PANE_FEATURES.agentPage}>
                {node}
            </PanePage>
        ))
    const newAutomation = () =>
        agentPage?.newAutomation
            ? agentPage.newAutomation()
            : void router.push({
                  pathname: `${base}/automations/new`,
                  query: agentId ? {agent: agentId} : undefined,
              })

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
                        <Button onClick={newAutomation}>
                            <Plus />
                            {t("automations.screens.newAutomation")}
                        </Button>
                    </>
                }
            >
                {wrapBody(
                    projectEmpty ? (
                        agentId ? (
                            <EmptyBlock
                                icon={<Lightning />}
                                title={t("automations.panel.noAutomations")}
                                description={t("automations.panel.automationsHint")}
                                action={{
                                    label: t("automations.screens.newAutomation"),
                                    onSelect: newAutomation,
                                }}
                            />
                        ) : (
                            <FeatureOnboarding guideKey="automations" base={base}>
                                <AutomationAgentStarters base={base} />
                            </FeatureOnboarding>
                        )
                    ) : (
                        <>
                            {body}
                            <AutomationDeleteDialog
                                automation={deleting}
                                onClose={() => setDeleting(null)}
                            />
                        </>
                    ),
                )}
            </PageLayout>
        </>
    )
}
