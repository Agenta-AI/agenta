import {FieldSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"

/** The shape of `AgentPrivacyPanel`: who can see the agent, then its owner. */
export const AgentPrivacySkeleton = () => (
    <>
        <FieldSkeleton control="scope" />
        <ListGroupSkeleton rows={1} label />
    </>
)
