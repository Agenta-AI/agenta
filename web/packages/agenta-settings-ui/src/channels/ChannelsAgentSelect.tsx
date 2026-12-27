import {useT} from "@agenta/i18n"
import channelsPanelCatalog from "@agenta/i18n/catalogs/channels.panel"
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@agenta/ui/ui"

import {liveCountOf} from "./helpers"
import type {ChannelConnections, ChannelsPanelAgent} from "./types"

/** The agent the panel acts for, in its header (Settings > Channels). */
export const ChannelsAgentSelect = ({
    agents,
    agentId,
    connections,
    onChange,
}: {
    agents: readonly ChannelsPanelAgent[]
    agentId?: string
    connections: ChannelConnections
    onChange: (agentId: string) => void
}) => {
    const t = useT(channelsPanelCatalog)
    return (
        <Select value={agentId} onValueChange={onChange}>
            <SelectTrigger
                variant="ghost"
                size="sm"
                aria-label={t("channels.panel.agent")}
                className="h-auto w-auto max-w-full px-0 text-meta text-muted-foreground"
                data-testid="channels-panel-agent"
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" className="w-auto min-w-[220px] max-w-[320px]">
                {agents.map((agent) => {
                    const live = liveCountOf(connections, agent.id)
                    return (
                        <SelectItem key={agent.id} value={agent.id}>
                            {live
                                ? t("channels.panel.agentLive", {name: agent.name, count: live})
                                : agent.name}
                        </SelectItem>
                    )
                })}
            </SelectContent>
        </Select>
    )
}
