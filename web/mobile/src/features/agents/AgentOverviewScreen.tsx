import {useCallback, useMemo} from "react"

import {revealConfigPaneAtom} from "@agenta/chat/state"
import {agentWorkflowsListQueryStateAtom, type Workflow} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsOverview from "@agenta/i18n/catalogs/agents.overview"
import {pageContentWidthClass} from "@agenta/ui/layout"
import {useAtomValue, useSetAtom} from "jotai"

import {PageTitle} from "@/components/PageTitle"
import {ScreenScaffold} from "@/components/ScreenScaffold"

import {useStartBlankSession} from "../chat/useStartBlankSession"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {AppShell} from "../nav/AppShell"
import {NavDrawer} from "../nav/NavDrawer"
import {SessionAutomationDrawers} from "../sessions/SessionAutomationDrawers"
import {useSessionRowMenu} from "../sessions/useSessionRowMenu"

import {AgentChannelsCard} from "./AgentChannelsCard"
import {useOpenAgentExport} from "./agentExportState"
import {AgentOverviewBody} from "./AgentOverviewBody"
import {AgentOverviewTitle} from "./AgentOverviewTitle"
import {AgentNotFound} from "./states/AgentNotFound"
import {useAgentOverviewAccess} from "./useAgentOverviewAccess"
import {useAgentPublishPanel} from "./useAgentPublishPanel"

/** One agent's overview: who it is, a composer, its activity in tabs, and its own state in a rail. */
export const AgentOverviewScreen = ({
    workspaceId,
    projectId,
    agentId,
}: {
    workspaceId: string
    projectId: string
    agentId: string
}) => {
    const t = useT(agentsOverview)
    useBindProjectContext(projectId)
    const base = `/w/${workspaceId}/p/${projectId}`

    const agentsQuery = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agents = useMemo<Workflow[]>(() => agentsQuery.data ?? [], [agentsQuery.data])
    const {agent, notFound} = useAgentOverviewAccess({agentId, projectId})
    const name = agent?.name || agent?.slug || "Agent"
    const description = agent?.description?.trim() || null
    const agentNames = useMemo(
        () => new Map(agents.map((entry) => [entry.id, entry.name || entry.slug || "Agent"])),
        [agents],
    )

    // The Channels card resolves the agent a connection answers as, from the same roster the
    // body's rows read; a connection pointed at an agent this project no longer holds is
    // unknown, hence null.
    const resolveAgentName = useCallback((id: string) => agentNames.get(id) ?? null, [agentNames])
    const publish = useAgentPublishPanel({
        agentId,
        agentName: name,
        agentDescription: description,
        resolveAgentName,
        projectId,
        workspaceId,
    })

    // The shared row verbs — rename, pin, archive, delete — bound here, resolved by the rows.
    const sessionMenu = useSessionRowMenu(base)
    const verbs = useMemo(
        () => ({
            open: sessionMenu.open,
            menuFor: sessionMenu.menuFor,
            onMenuSelect: sessionMenu.onMenuSelect,
            onRenameRow: sessionMenu.onRenameRow,
        }),
        [sessionMenu.menuFor, sessionMenu.onMenuSelect, sessionMenu.onRenameRow, sessionMenu.open],
    )

    const startBlank = useStartBlankSession(base)
    const openChat = useCallback(() => startBlank(agentId), [agentId, startBlank])
    const openExport = useOpenAgentExport()
    // Edit opens this agent's playground with the configuration showing. `/m` has no `/playground`
    // route — a session IS the playground here — so it opens a BLANK one: the id is client-side
    // and nothing reaches the backend until a message lands, so reading the config costs no
    // session. The reveal is shared with the desktop's Edit so both mean the same thing (#6381).
    const revealConfigPane = useSetAtom(revealConfigPaneAtom)
    const onEditConfig = useCallback(() => {
        revealConfigPane()
        startBlank(agentId)
    }, [agentId, revealConfigPane, startBlank])

    if (notFound) {
        return (
            <>
                <PageTitle title={t("agents.overview.pageTitle")} />
                <AppShell workspaceId={workspaceId} projectId={projectId}>
                    <AgentNotFound agentsHref={`${base}/agents`} />
                </AppShell>
            </>
        )
    }

    return (
        <>
            <PageTitle title={t("agents.overview.pageTitle")} context={name} />
            <AppShell workspaceId={workspaceId} projectId={projectId}>
                <ScreenScaffold
                    fill
                    header={
                        // Phone chrome: a pinned strip over a scroller, whose rule stops at `lg`
                        // where the page is a centred column. Padding sits on the inner column so
                        // the header's left edge stays on the body's.
                        <div className="border-border shrink-0 border-b pb-3 pt-2 lg:border-b-0 lg:pb-5 lg:pt-14">
                            <div
                                // 10px on a phone: the agent icon's 44px tap area reaches 10px
                                // past its 24px chip, and must not cover the sidebar button.
                                className={`${pageContentWidthClass} flex items-start gap-2 px-4 max-md:gap-2.5 lg:px-16`}
                            >
                                <NavDrawer workspaceId={workspaceId} projectId={projectId} />
                                <AgentOverviewTitle
                                    agentId={agentId}
                                    name={name}
                                    description={description}
                                    pending={agentsQuery.isPending && !agent}
                                    onOpenChat={openChat}
                                    onEditConfig={onEditConfig}
                                    onPublish={publish.openHub}
                                    // An archived agent is not exported, as in the roster's menu.
                                    onExport={
                                        agent?.deleted_at
                                            ? undefined
                                            : () => openExport({agentId, name, base})
                                    }
                                />
                            </div>
                        </div>
                    }
                >
                    {/* `min-h-0 flex-1` is load-bearing: the body IS the scroller. */}
                    <div
                        // The header's gutter less the 12px the body's scroller carries itself (see the body).
                        className={`${pageContentWidthClass} flex min-h-0 flex-1 flex-col px-1 pb-4 pt-3 lg:px-13 lg:pb-6 lg:pt-2`}
                    >
                        <AgentOverviewBody
                            agentId={agentId}
                            base={base}
                            agentNames={agentNames}
                            channels={
                                <AgentChannelsCard
                                    connections={publish.connections}
                                    loading={publish.loading}
                                    loadError={publish.loadError}
                                    onRetry={() => void publish.reload().catch(() => null)}
                                    onOpenHub={publish.openHub}
                                    onOpenConnection={publish.openConnection}
                                />
                            }
                            verbs={verbs}
                            onEditConfig={onEditConfig}
                        />
                    </div>
                </ScreenScaffold>
            </AppShell>
            {publish.panel}
            {/* Mounted at screen level so a drawer survives its row unmounting underneath it. */}
            <SessionAutomationDrawers base={base} />
        </>
    )
}
