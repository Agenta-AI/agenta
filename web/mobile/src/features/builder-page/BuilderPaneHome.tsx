import type {ReactNode} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {
    AppWindow,
    Folder,
    Gear,
    Lightning,
    MagnifyingGlass,
    Robot,
    SlidersHorizontal,
    Wrench,
} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {AgentPicker} from "./AgentPicker"
import {builderTabKey, type BuilderTab} from "./builderTabs"
import {HomeRow} from "./HomeRow"
import {HomeSection} from "./HomeSection"
import type {AgentRef} from "./paneAgent"
import {HomeAgentsFailed} from "./states/HomeAgentsFailed"
import {HomeAgentsSkeleton} from "./states/HomeAgentsSkeleton"
import {HomeNothingOpen} from "./states/HomeNothingOpen"

/** How many recently updated agents the home lists before the search row. */
const RECENT_AGENTS = 3

const KIND_ICONS: Record<BuilderTab["kind"], ReactNode> = {
    agent: <Robot />,
    automation: <Lightning />,
    tool: <Wrench />,
    app: <AppWindow />,
    files: <Folder />,
    settings: <Gear />,
    configuration: <SlidersHorizontal />,
}

/**
 * The pane with no tab shown (design D14): what is open in this chat, the most recently updated
 * agents with a search of all of them, and the chat's Files and Settings, and the builder's own
 * Configuration.
 */
export const BuilderPaneHome = ({
    tabs,
    label,
    onOpenTab,
    onOpenAgent,
    onOpenFiles,
    onOpenSettings,
    onOpenConfiguration,
}: {
    /** The chat's tabs. */
    tabs: readonly BuilderTab[]
    label: (tab: BuilderTab) => string
    onOpenTab: (tab: BuilderTab) => void
    onOpenAgent: (agent: AgentRef) => void
    onOpenFiles: () => void
    onOpenSettings: () => void
    /** The builder's own configuration. */
    onOpenConfiguration: () => void
}) => {
    const t = useT(builderPageCatalog, agentLayoutHeaderCatalog)
    const query = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agents = query.data ?? []
    const recent = [...agents]
        .sort((a, b) =>
            (b.updated_at ?? b.created_at ?? "").localeCompare(a.updated_at ?? a.created_at ?? ""),
        )
        .slice(0, RECENT_AGENTS)

    let yourAgents: ReactNode
    if (!agents.length && query.isPending) yourAgents = <HomeAgentsSkeleton count={RECENT_AGENTS} />
    else if (!agents.length && query.isError)
        yourAgents = <HomeAgentsFailed onRetry={() => invalidateWorkflowsListCache()} />
    else
        yourAgents = (
            <>
                {recent.map((agent) => (
                    <HomeRow
                        key={agent.id}
                        icon={<Robot />}
                        title={agent.name || agent.slug || t("builder.page.kindAgent")}
                        line={agent.description}
                        onClick={() =>
                            onOpenAgent({id: agent.id, name: agent.name || agent.slug || ""})
                        }
                    />
                ))}
                {agents.length ? (
                    <AgentPicker
                        onPick={onOpenAgent}
                        trigger={
                            <HomeRow
                                icon={<MagnifyingGlass />}
                                title={t("builder.page.homeSearchAgents", {count: agents.length})}
                            />
                        }
                    />
                ) : null}
            </>
        )

    return (
        <div className="h-full min-h-0 overflow-y-auto p-6">
            <div
                className="mx-auto flex w-full max-w-content-sm flex-col gap-5"
                data-testid="builder-pane-home"
            >
                <HomeSection title={t("builder.page.homeOpenInChat")}>
                    {tabs.length ? (
                        tabs.map((tab) => (
                            <HomeRow
                                key={builderTabKey(tab)}
                                icon={KIND_ICONS[tab.kind]}
                                title={label(tab)}
                                onClick={() => onOpenTab(tab)}
                            />
                        ))
                    ) : (
                        <HomeNothingOpen />
                    )}
                </HomeSection>
                <HomeSection title={t("builder.page.homeYourAgents")}>{yourAgents}</HomeSection>
                <HomeSection title={t("builder.page.homeThisChat")}>
                    <HomeRow
                        icon={<Folder />}
                        title={t("builder.page.kindFiles")}
                        line={t("builder.page.homeFilesLine")}
                        onClick={onOpenFiles}
                    />
                    <HomeRow
                        icon={<Gear />}
                        title={t("builder.page.kindSettings")}
                        line={t("builder.page.homeSettingsLine")}
                        onClick={onOpenSettings}
                    />
                    <HomeRow
                        icon={<SlidersHorizontal />}
                        title={t("agentLayout.header.configuration")}
                        onClick={onOpenConfiguration}
                    />
                </HomeSection>
            </div>
        </div>
    )
}
