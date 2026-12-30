import {useCallback, useMemo, useState} from "react"

import {
    agentLabel,
    AutomationCards,
    AutomationDeleteDialog,
    AutomationGroup,
    AutomationNoMatch,
    DEFAULT_AUTOMATION_LIST_VIEW,
    deriveAutomationList,
    LAST_RUN_MIN_WIDTH,
    useAutomationRowActions,
    useAutomations,
    useAutomationText,
    type Automation,
    type AutomationListView,
    type AutomationRowHost,
} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, ListGroupSkeleton, PageToolbar} from "@agenta/ui/composed"
import {useFilterMenuView} from "@agenta/ui/filter-menu"
import {ListTableViewToggle, useListTableFits} from "@agenta/ui/list-table"
import {PanePage, PaneToastProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Button} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {AskBuilder} from "../builder/AskBuilder"
import type {BuilderSubject} from "../builder/pageContext"
import {usePublishPickOptions} from "../builder/pickOptions"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {FeatureOnboarding} from "../education/FeatureOnboarding"
import {HowThisWorksButton} from "../education/HowThisWorksButton"
import {PageLayout} from "../page-layout/PageLayout"

import {AutomationAgentStarters} from "./AutomationAgentStarters"
import {AutomationFilterMenu} from "./AutomationFilterMenu"
import {useStartAutomationRun} from "./useAutomationRunNow"

const ASK_SUBJECT: BuilderSubject = {kind: "automations"}

interface AutomationListScreenProps {
    workspaceId: string
    projectId: string
}

/** Every automation of the project: the pane's rows with more facts, or cards. */
export const AutomationListScreen = (props: AutomationListScreenProps) => (
    <PaneToastProvider>
        <AutomationsPage {...props} />
    </PaneToastProvider>
)

// Under the provider: its hooks show toasts too.
const AutomationsPage = ({workspaceId, projectId}: AutomationListScreenProps) => {
    useBindProjectContext(projectId)
    const t = useT(automationsScreensCatalog, automationsEditorCatalog, commonCatalog)
    useAutomationText()
    const router = useRouter()
    const phone = useIsPhone()
    const base = `/w/${workspaceId}/p/${projectId}`
    const [search, setSearch] = useState("")
    // Grouping and the view mode are how a reader chose to read the list; the filters are a
    // question they were asking at the time, so only the first two survive a reload.
    const [view, setView] = useFilterMenuView<AutomationListView>({
        key: "agenta:automations:view",
        fallback: DEFAULT_AUTOMATION_LIST_VIEW,
        persist: ["group", "mode"],
    })
    const setMode = useCallback(
        (mode: AutomationListView["mode"]) => setView({...view, mode}),
        [setView, view],
    )
    // The list's own width, not the window's: an open right pane narrows it too.
    const {ref: tableRef, fits} = useListTableFits(LAST_RUN_MIN_WIDTH)
    // The rows label from the same names the search matched on, so the two can never disagree.
    const all = useAutomations(search)
    const {automations, failed, retrying, refetch, agentNames, agentsReady} = all
    const isLoading = !failed && all.isLoading
    usePublishPickOptions(
        useMemo(
            () => automations.map((automation) => ({id: automation.id, name: automation.name})),
            [automations],
        ),
        isLoading,
        failed,
        retrying,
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
    const isEmpty = !isLoading && !failed && automations.length === 0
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
        void router.push(`${base}/automations/${automation.id}${openRuns ? "?view=runs" : ""}`)
    const host: AutomationRowHost = {
        canEdit: true,
        onOpen: (automation) => open(automation),
        onOpenRuns: (automation) => open(automation, true),
        onDelete: setDeleting,
        runNow: {kind: "session", run: (automation) => void start(automation)},
        actions,
        facts: (automation) => ({
            agentName: agentName(automation),
            lastRun: fits ? "end" : "meta",
        }),
    }
    const resetFilters = () => setView({...DEFAULT_AUTOMATION_LIST_VIEW, mode: view.mode})

    const body = (() => {
        if (failed)
            return (
                <Banner
                    tone="destructive"
                    actions={[{label: t("common.retry"), onSelect: refetch, busy: retrying}]}
                >
                    {t("automations.screens.loadFailed")}
                </Banner>
            )
        const noMatch = (
            <AutomationNoMatch
                term={term}
                onClearSearch={() => setSearch("")}
                onResetFilters={resetFilters}
            />
        )
        // A phone shows the list only.
        if (view.mode === "grid" && !phone)
            return isLoading || groups.length ? (
                <AutomationCards groups={groups} host={host} loading={isLoading} />
            ) : (
                noMatch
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
                        <AutomationGroup
                            key={group.key}
                            load={{kind: "ready", value: group.automations}}
                            label={{children: group.label ?? t("automations.screens.pageTitle")}}
                            labelAbove={!group.label}
                            foldKey={foldKey}
                            host={host}
                        />
                    ))
                )}
            </div>
        )
    })()

    return (
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            title={t("automations.screens.pageTitle")}
            description={t("automations.screens.pageDescription")}
            holdsPane
            toolbar={
                projectEmpty ? undefined : (
                    <PageToolbar
                        search={search}
                        onSearchChange={setSearch}
                        searchPlaceholder={t("automations.screens.searchPlaceholder")}
                        actions={
                            <AutomationFilterMenu view={view} onChange={setView} agents={agents} />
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
                    <AskBuilder
                        subject={ASK_SUBJECT}
                        workspaceId={workspaceId}
                        projectId={projectId}
                    />
                    <Button
                        data-focus-key="new"
                        onClick={() => void router.push(`${base}/automations/new`)}
                    >
                        <Plus />
                        {t("automations.screens.newAutomation")}
                    </Button>
                </>
            }
        >
            <PanePage phone={phone} features={PANE_FEATURES.agentPage} focusName="automations">
                {projectEmpty ? (
                    <FeatureOnboarding guideKey="automations" base={base}>
                        <AutomationAgentStarters base={base} />
                    </FeatureOnboarding>
                ) : (
                    <>
                        {body}
                        <AutomationDeleteDialog
                            automation={deleting}
                            onClose={() => setDeleting(null)}
                        />
                    </>
                )}
            </PanePage>
        </PageLayout>
    )
}
