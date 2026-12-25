import {useSavedAutomation} from "@agenta/automation-ui"
import {useRouter} from "next/router"

import {AskBuilder} from "../builder/AskBuilder"

import {AutomationPage} from "./AutomationPage"
import {automationView} from "./automationView"

/** `/automations/<id>`: the automation's view. `?view=runs` opens its run history. */
export const AutomationDetailScreen = ({
    workspaceId,
    projectId,
    automationId,
}: {
    workspaceId: string
    projectId: string
    automationId: string
}) => {
    const router = useRouter()
    const load = useSavedAutomation(automationId)
    const automation = load.kind === "ready" ? load.value : null
    return (
        <AutomationPage
            // The page opens its view once; another automation is another page.
            key={automationId}
            workspaceId={workspaceId}
            projectId={projectId}
            documentContext={automation?.name}
            actions={
                automation ? (
                    <AskBuilder
                        subject={{
                            kind: "automation",
                            id: automation.id,
                            name: automation.name,
                        }}
                        workspaceId={workspaceId}
                        projectId={projectId}
                    />
                ) : undefined
            }
            open={(stack) =>
                void stack.open(
                    automationView,
                    {
                        automationId,
                        workspaceId,
                        projectId,
                        place: "page",
                        openRuns: router.query.view === "runs",
                    },
                    {kind: "project"},
                )
            }
            onLeave={() => void router.push(`/w/${workspaceId}/p/${projectId}/automations`)}
        />
    )
}
