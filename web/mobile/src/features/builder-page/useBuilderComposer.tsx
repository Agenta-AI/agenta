import {useMemo} from "react"

import {
    agentPaletteItems,
    type ComposerAgent,
    type ComposerAgentOption,
} from "@agenta/chat/components"
import type {PaletteSection} from "@agenta/editor/palette"
import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import chatSlashCommandsCatalog from "@agenta/i18n/catalogs/chat.slashCommands"
import entityUiAgentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"
import {Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {AgentRef} from "./paneAgent"

/** The Builder composer's agent chip and its `/` list: `/new`, then the project's agents. */
export const useBuilderComposer = ({
    current,
    onPickAgent,
    onRemoveAgent,
    onNewChat,
}: {
    current: AgentRef | null
    onPickAgent: (agent: AgentRef) => void
    onRemoveAgent: () => void
    onNewChat: () => void
}): {agent: ComposerAgent; slashSections: PaletteSection[]} => {
    const t = useT(
        builderPageCatalog,
        chatSlashCommandsCatalog,
        chatChatComposerCatalog,
        entityUiAgentPickerCatalog,
    )
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data
    // Strings, not `t`: a language change makes new ones, and the sections follow.
    const commandsTitle = t("chat.slashCommands.commands")
    const newDescription = t("builder.page.slashNewDescription")
    const agentsTitle = t("builder.page.homeAgents")
    const noDescription = t("entityUi.agentPicker.noDescription")

    const agent = useMemo<ComposerAgent>(() => {
        const options: ComposerAgentOption[] = (agents ?? []).map((row) => ({
            id: row.id,
            name: row.name || row.slug || "",
            description: row.description ?? undefined,
        }))
        // The pane's agent can be on the chip before the project list has it.
        if (current && !options.some((option) => option.id === current.id)) options.unshift(current)
        return {
            agents: options,
            currentId: current?.id ?? null,
            onChange: (id) => {
                const picked = options.find((option) => option.id === id)
                if (picked) onPickAgent(picked)
            },
            onRemove: onRemoveAgent,
            renderMark: (id, size) => <AgentChip workflowId={id} size={size} />,
        }
    }, [agents, current, onPickAgent, onRemoveAgent])

    const slashSections = useMemo<PaletteSection[]>(
        () =>
            [
                {
                    key: "commands",
                    title: commandsTitle,
                    items: [
                        {
                            key: "new",
                            label: "/new",
                            description: newDescription,
                            icon: <Plus size={14} />,
                            kind: "action" as const,
                            onSelect: onNewChat,
                        },
                    ],
                },
                {key: "agents", title: agentsTitle, items: agentPaletteItems(agent, noDescription)},
            ].filter((section) => section.items.length > 0),
        [agent, agentsTitle, commandsTitle, newDescription, noDescription, onNewChat],
    )

    return {agent, slashSections}
}
