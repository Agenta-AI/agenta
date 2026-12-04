import type {ReactNode} from "react"

import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {IconTile} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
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
import type {AgentRef} from "./paneAgent"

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

// ROW-02: the home lists are menus, so their rows are menu rows with a 32 px mark.
const ROW =
    "focus-ring flex h-auto w-full min-w-0 items-center justify-start gap-3 rounded-md border-0 bg-transparent px-2 py-1.5 text-left font-normal text-foreground hover:bg-accent"

const HomeRow = ({
    icon,
    title,
    line,
    onClick,
}: {
    icon: ReactNode
    title: string
    line?: string | null
    onClick?: () => void
}) => (
    <Button variant="ghost" type="button" className={ROW} onClick={onClick}>
        <IconTile size={32} aria-hidden>
            {icon}
        </IconTile>
        <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label font-medium">{title}</span>
            {line ? <span className="truncate text-meta text-muted-foreground">{line}</span> : null}
        </span>
    </Button>
)

const Section = ({title, children}: {title: string; children: ReactNode}) => (
    <section aria-label={title} className="flex flex-col gap-1">
        <h3 className="m-0 px-2 text-meta font-normal text-muted-foreground">{title}</h3>
        {children}
    </section>
)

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
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data ?? []
    const recent = [...agents]
        .sort((a, b) =>
            (b.updated_at ?? b.created_at ?? "").localeCompare(a.updated_at ?? a.created_at ?? ""),
        )
        .slice(0, RECENT_AGENTS)

    return (
        <div className="h-full min-h-0 overflow-y-auto p-6">
            <div
                className="mx-auto flex w-full max-w-popover-lg flex-col gap-5"
                data-testid="builder-pane-home"
            >
                <Section title={t("builder.page.homeOpenInChat")}>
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
                        <p className="m-0 rounded-md bg-secondary px-3 py-2.5 text-meta text-muted-foreground">
                            {t("builder.page.homeNothingOpen")}
                        </p>
                    )}
                </Section>
                <Section title={t("builder.page.homeYourAgents")}>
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
                                <Button variant="ghost" type="button" className={ROW}>
                                    <IconTile size={32} aria-hidden>
                                        <MagnifyingGlass />
                                    </IconTile>
                                    <span className="min-w-0 flex-1 truncate text-label font-medium">
                                        {t("builder.page.homeSearchAgents", {
                                            count: agents.length,
                                        })}
                                    </span>
                                </Button>
                            }
                        />
                    ) : null}
                </Section>
                <Section title={t("builder.page.homeThisChat")}>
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
                </Section>
            </div>
        </div>
    )
}
