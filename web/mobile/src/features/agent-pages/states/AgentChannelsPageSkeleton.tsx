import {ListGroupSkeleton} from "@agenta/ui/composed"

import {AgentPageSkeleton} from "./AgentPageSkeleton"

/** The Channels page while its code loads: the group of channel rows. */
export const AgentChannelsPageSkeleton = () => (
    <AgentPageSkeleton width="md">
        <div className="py-3">
            <ListGroupSkeleton rows={7} end />
        </div>
    </AgentPageSkeleton>
)
