import {useMemo, useState} from "react"

import {useAgentPageBuilder} from "../agent-layout/AgentPageBuilderHost"
import {useAgentRow} from "../agent-layout/useAgentRow"
import {AskBuilderButton} from "../builder/AskBuilderButton"
import {BuilderAskPane} from "../builder/BuilderAskPane"
import type {BuilderSubject} from "../builder/pageContext"

/** An agent page's title action: Ask Builder about this agent, in the layout's right pane. */
export const AgentBuilderButton = () => {
    const builder = useAgentPageBuilder()
    const agentId = builder?.agentId ?? ""
    const {row} = useAgentRow(agentId)
    const name = row?.name || row?.slug || ""
    const subject = useMemo<BuilderSubject>(
        () => ({kind: "agent", id: agentId, name}),
        [agentId, name],
    )
    // A pane stored open shows with the page and leaves the focus there (FORM-03).
    const [clicked, setClicked] = useState(false)
    if (!builder) return null
    return (
        <>
            <AskBuilderButton
                pressed={builder.open}
                onClick={() => {
                    setClicked(true)
                    builder.setOpen(!builder.open)
                }}
            />
            <BuilderAskPane
                open={builder.open}
                onOpenChange={builder.setOpen}
                subject={subject}
                workspaceId={builder.workspaceId}
                projectId={builder.projectId}
                autoFocus={clicked}
            />
        </>
    )
}
