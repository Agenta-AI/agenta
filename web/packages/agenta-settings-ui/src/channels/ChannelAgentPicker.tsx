import {useT} from "@agenta/i18n"
import channelsAgentPickerCatalog from "@agenta/i18n/catalogs/channels.agentPicker"
import {Banner, EmptyRow, ListGroup, ListRow} from "@agenta/ui/composed"
import {RobotIcon} from "@phosphor-icons/react"

import {AgentMark} from "./AgentMark"
import {liveCountOf, platformLabel} from "./helpers"
import {channelSharingCopy as copy} from "./sharingCopy"
import type {ChannelConnections, ChannelPlatform, ChannelsPanelAgent} from "./types"

export interface ChannelAgentPickerProps {
    agents: ChannelsPanelAgent[]
    connections: ChannelConnections
    onSelect: (agentId: string) => void
    /** The platform being connected; the audience note names it. No note without it. */
    platform?: ChannelPlatform
}

/** The first step of a connection made outside an agent's page: which agent answers there. */
export const ChannelAgentPicker = ({
    agents,
    connections,
    onSelect,
    platform,
}: ChannelAgentPickerProps) => {
    const t = useT(channelsAgentPickerCatalog)
    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="channels-agent-picker">
            {platform ? (
                <div role="note" data-testid="channels-picker-audience">
                    <Banner tone="info">{copy.audienceNote(platformLabel(platform))}</Banner>
                </div>
            ) : null}
            <ListGroup label={{children: t("channels.agentPicker.agents")}}>
                {agents.length ? (
                    agents.map((agent) => {
                        const live = liveCountOf(connections, agent.id)
                        return (
                            <ListRow
                                key={agent.id}
                                mark={<AgentMark agentId={agent.id} />}
                                title={agent.name}
                                end={{
                                    kind: "value",
                                    text: live
                                        ? t("channels.agentPicker.channelsLive", {count: live})
                                        : t("channels.agentPicker.noChannels"),
                                }}
                                onPick={() => onSelect(agent.id)}
                            />
                        )
                    })
                ) : (
                    <EmptyRow icon={<RobotIcon />}>{t("channels.agentPicker.noAgents")}</EmptyRow>
                )}
            </ListGroup>
        </div>
    )
}
