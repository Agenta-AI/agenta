import {useState, type ComponentProps} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {EmptyRow, IconTile, ListGroup, ListRow, ListRowSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneSearchMenu} from "@agenta/ui/pane"
import {MagnifyingGlass, SquaresFour, WarningCircle} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {builderTabKey, type BuilderTab} from "./builderTabs"
import type {AgentRef} from "./paneAgent"
import {TAB_KIND_ICONS, TabMark} from "./tabKindIcons"
import {useAgentSearch} from "./useAgentSearch"

/** How many recently updated agents the home lists before the search row. */
const RECENT_AGENTS = 3
const AGENTS_DOCS = "https://docs.agenta.ai/concepts/agents"

/**
 * The pane with no tab shown (design D14): what is open in this chat, the most recently updated
 * agents with a search of all of them, and the chat's Files, Settings and Configuration.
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
    return (
        <div className="ag-view-enter flex h-full min-h-0 flex-col" data-testid="builder-pane-home">
            <PaneBody>
                <ListGroup label={{children: t("builder.page.homeOpenInChat")}}>
                    {tabs.length ? (
                        tabs.map((tab) => (
                            <ListRow
                                key={builderTabKey(tab)}
                                mark={<TabMark tab={tab} size={24} />}
                                title={label(tab)}
                                onPick={() => onOpenTab(tab)}
                            />
                        ))
                    ) : (
                        <EmptyRow icon={<SquaresFour />} docsHref={AGENTS_DOCS}>
                            {t("builder.page.homeNothingOpen")}
                        </EmptyRow>
                    )}
                </ListGroup>
                <ListGroup label={{children: t("builder.page.homeYourAgents")}}>
                    <HomeAgents onOpenAgent={onOpenAgent} />
                </ListGroup>
                <ListGroup label={{children: t("builder.page.homeThisChat")}}>
                    <ListRow
                        mark={<IconTile size={24}>{TAB_KIND_ICONS.files}</IconTile>}
                        title={t("builder.page.kindFiles")}
                        onPick={onOpenFiles}
                    />
                    <ListRow
                        mark={<IconTile size={24}>{TAB_KIND_ICONS.settings}</IconTile>}
                        title={t("builder.page.kindSettings")}
                        onPick={onOpenSettings}
                    />
                    <ListRow
                        mark={<IconTile size={24}>{TAB_KIND_ICONS.configuration}</IconTile>}
                        title={t("agentLayout.header.configuration")}
                        onPick={onOpenConfiguration}
                    />
                </ListGroup>
            </PaneBody>
        </div>
    )
}

/** The rows of "Your agents": the latest three, then the search of all of them. */
const HomeAgents = ({onOpenAgent}: {onOpenAgent: (agent: AgentRef) => void}) => {
    const t = useT(builderPageCatalog)
    const query = useAtomValue(agentWorkflowsListQueryStateAtom)
    const search = useAgentSearch(onOpenAgent)
    const [searching, setSearching] = useState(false)
    const agents = query.data ?? []

    if (!agents.length && query.isPending)
        // The three agents and the search row.
        return Array.from({length: RECENT_AGENTS + 1}, (_, index) => (
            <ListRowSkeleton key={index} index={index} />
        ))
    if (!agents.length && query.isError)
        return (
            <ListRow
                mark={<WarningCircle aria-hidden />}
                title={t("builder.page.agentsFailed")}
                end={{
                    kind: "action",
                    label: t("builder.page.retry"),
                    onSelect: () => void invalidateWorkflowsListCache(),
                    busy: query.isFetching,
                }}
            />
        )
    if (!agents.length)
        return (
            <EmptyRow icon={TAB_KIND_ICONS.agent} docsHref={AGENTS_DOCS}>
                {t("builder.page.noAgentsYet")}
            </EmptyRow>
        )

    const recent = [...agents]
        .sort((a, b) =>
            (b.updated_at ?? b.created_at ?? "").localeCompare(a.updated_at ?? a.created_at ?? ""),
        )
        .slice(0, RECENT_AGENTS)
    return (
        <>
            {recent.map((agent) => (
                <ListRow
                    key={agent.id}
                    mark={<AgentChip workflowId={agent.id} size={24} />}
                    title={agent.name || agent.slug || t("builder.page.kindAgent")}
                    tooltip={agent.description || undefined}
                    onPick={() => onOpenAgent({id: agent.id, name: agent.name || agent.slug || ""})}
                />
            ))}
            <div data-group-row="">
                <PaneSearchMenu
                    {...search}
                    open={searching}
                    onOpenChange={setSearching}
                    trigger={<SearchAgentsRow count={agents.length} />}
                />
            </div>
        </>
    )
}

/** "Search all N agents"; the props are those of the popover's trigger. */
const SearchAgentsRow = ({count, ...trigger}: ComponentProps<"button"> & {count: number}) => {
    const t = useT(builderPageCatalog)
    return (
        <ListRow
            mark={
                <IconTile size={24}>
                    <MagnifyingGlass aria-hidden />
                </IconTile>
            }
            title={t("builder.page.homeSearchAgents", {count})}
            trigger={trigger}
        />
    )
}
