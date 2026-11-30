import {useMemo} from "react"

import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import chatSlashCommandsCatalog from "@agenta/i18n/catalogs/chat.slashCommands"
import type {SlashCommandSection} from "@agenta/ui/rich-chat-input"
import {ChatCircleDots} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {AgentRef} from "./paneAgent"

/** The builder's `/` palette: `/new`, then the project's agents; a picked agent goes on the chip. */
export const useBuilderSlashSections = ({
    onPickAgent,
    onNewChat,
}: {
    onPickAgent: (agent: AgentRef) => void
    onNewChat: () => void
}): SlashCommandSection[] => {
    const t = useT(builderPageCatalog, chatSlashCommandsCatalog)
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data
    // Strings, not `t`: a language change makes new ones, and the sections follow.
    const commandsTitle = t("chat.slashCommands.commands")
    const newDescription = t("builder.page.slashNewDescription")
    const agentsTitle = t("builder.page.homeAgents")

    return useMemo(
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
                            icon: <ChatCircleDots size={14} />,
                            kind: "action" as const,
                            onSelect: onNewChat,
                        },
                    ],
                },
                {
                    key: "agents",
                    title: agentsTitle,
                    items: (agents ?? []).map((agent) => {
                        const name = agent.name || agent.slug || ""
                        return {
                            key: `agent:${agent.id}`,
                            label: name,
                            icon: <AgentChip workflowId={agent.id} box="size-4" glyph={12} />,
                            kind: "action" as const,
                            onSelect: () => onPickAgent({id: agent.id, name}),
                        }
                    }),
                },
            ].filter((section) => section.items.length > 0),
        [agents, agentsTitle, commandsTitle, newDescription, onNewChat, onPickAgent],
    )
}
