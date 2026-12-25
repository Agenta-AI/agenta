import {useSavedAutomation} from "@agenta/automation-ui"
import {useRouter} from "next/router"

import {AskBuilderControl} from "../builder/AskBuilder"
import {PageAskContext} from "../builder/pageAsk"
import {useAskBuilder} from "../builder/useAskBuilder"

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
    const ask = useAskBuilder(
        {kind: "automation", id: automationId, name: automation?.name ?? ""},
        workspaceId,
        projectId,
    )
    return (
        <PageAskContext.Provider value={automation ? ask : null}>
            <AutomationPage
                // The page opens its view once; another automation is another page.
                key={automationId}
                workspaceId={workspaceId}
                projectId={projectId}
                documentContext={automation?.name}
                actions={automation ? <AskBuilderControl ask={ask} /> : undefined}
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
        </PageAskContext.Provider>
    )
}
