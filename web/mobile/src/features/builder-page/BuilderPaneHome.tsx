import {useState, type ReactNode} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import agentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {
    EmptyRow,
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorRow,
} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {SquaresFour} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {builderTabKey, type BuilderTab} from "./builderTabs"
import type {AgentRef} from "./paneAgent"
import {TAB_KIND_ICONS, TabMark} from "./tabKindIcons"

/** How many recently updated agents the home lists; with more, the label has a search. */
const RECENT_AGENTS = 3
const AGENTS_DOCS = "https://docs.agenta.ai/concepts/agents"

/**
 * The pane with no tab shown (design D14): what is open in this chat, the most recently updated
 * agents with a search of the others, and the chat's Files, Settings and Configuration.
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
    const t = useT(builderPageCatalog, agentLayoutHeaderCatalog, providerDrawerCatalog)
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
                <HomeAgents onOpenAgent={onOpenAgent} />
                <ListGroup label={{children: t("builder.page.homeThisChat")}}>
                    <ListRow
                        mark={<IconTile size={24}>{TAB_KIND_ICONS.files}</IconTile>}
                        title={t("builder.page.kindFiles")}
                        onPick={onOpenFiles}
                    />
                    <ListRow
                        mark={<IconTile size={24}>{TAB_KIND_ICONS.settings}</IconTile>}
                        title={t("builder.page.kindSettings")}
                        end={{kind: "value", text: t("entityUi.providerDrawer.modelProviders")}}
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

/** The three latest agents. With more, a search on the label finds the others. */
const HomeAgents = ({onOpenAgent}: {onOpenAgent: (agent: AgentRef) => void}) => {
    const t = useT(builderPageCatalog, agentPickerCatalog)
    const query = useAtomValue(agentWorkflowsListQueryStateAtom)
    const [search, setSearch] = useState("")
    const agents = query.data ?? []
    const needle = search.trim().toLowerCase()

    let rows: ReactNode
    if (!agents.length && query.isPending)
        rows = Array.from({length: RECENT_AGENTS}, (_, index) => (
            <ListRowSkeleton key={index} index={index} />
        ))
    else if (!agents.length && query.isError)
        rows = (
            <LoadErrorRow
                text={t("builder.page.agentsFailed")}
                onRetry={() => void invalidateWorkflowsListCache()}
                retrying={query.isFetching}
            />
        )
    else if (!agents.length)
        rows = (
            <EmptyRow icon={TAB_KIND_ICONS.agent} docsHref={AGENTS_DOCS}>
                {t("builder.page.noAgentsYet")}
            </EmptyRow>
        )
    else {
        const latest = [...agents].sort((a, b) =>
            (b.updated_at ?? b.created_at ?? "").localeCompare(a.updated_at ?? a.created_at ?? ""),
        )
        const shown = needle
            ? latest.filter((agent) =>
                  [agent.name, agent.slug, agent.description]
                      .join(" ")
                      .toLowerCase()
                      .includes(needle),
              )
            : latest.slice(0, RECENT_AGENTS)
        rows = shown.length ? (
            shown.map((agent) => (
                <ListRow
                    key={agent.id}
                    mark={<AgentChip workflowId={agent.id} size={24} />}
                    title={agent.name || agent.slug || t("builder.page.kindAgent")}
                    tooltip={agent.description || undefined}
                    onPick={() => onOpenAgent({id: agent.id, name: agent.name || agent.slug || ""})}
                />
            ))
        ) : (
            <EmptyRow>{t("entityUi.agentPicker.noAgentsMatch", {query: search.trim()})}</EmptyRow>
        )
    }
    return (
        <ListGroup
            label={{
                children: t("builder.page.homeYourAgents"),
                search:
                    agents.length > RECENT_AGENTS
                        ? {
                              value: search,
                              onChange: setSearch,
                              placeholder: t("builder.page.homeSearchAgents", {
                                  count: agents.length,
                              }),
                          }
                        : undefined,
            }}
        >
            {rows}
        </ListGroup>
    )
}
