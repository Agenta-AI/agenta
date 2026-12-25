import {useRef} from "react"

import {useRouter} from "next/router"

import {AutomationPage} from "./AutomationPage"
import {automationNewView} from "./automationView"

/** `/automations/new`: a new automation; `?agent=` picks its agent. It ends on the one it made. */
export const AutomationDraftScreen = ({
    workspaceId,
    projectId,
}: {
    workspaceId: string
    projectId: string
}) => {
    const router = useRouter()
    const created = useRef<string | null>(null)
    const list = `/w/${workspaceId}/p/${projectId}/automations`
    const agentId = typeof router.query.agent === "string" ? router.query.agent : null
    return (
        <AutomationPage
            workspaceId={workspaceId}
            projectId={projectId}
            open={(stack) =>
                void stack.open(
                    automationNewView,
                    {
                        kind: "schedule",
                        agent: {kind: "pick", agentId},
                        onCreated: (id) => {
                            created.current = id
                        },
                    },
                    {kind: "project"},
                )
            }
            onLeave={() => void router.push(created.current ? `${list}/${created.current}` : list)}
        />
    )
}
