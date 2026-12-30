import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {SkeletonBlock} from "@agenta/ui/ui"

/** What is known about the agent an automation runs. */
export type AgentFact = {kind: "none"} | {kind: "loading"} | {kind: "named"; name: string}

/** The one line under an automation's name: the agent it runs. */
export const AutomationFacts = ({agent}: {agent: AgentFact}) => {
    const t = useT(automationsEditorCatalog)
    switch (agent.kind) {
        case "none":
            return <span>{t("automations.editor.noAgentYet")}</span>
        case "loading":
            return (
                <span className="flex h-4 items-center">
                    <SkeletonBlock className="h-3 w-20" />
                </span>
            )
        case "named":
            return (
                <span className="block truncate">
                    {t("automations.editor.runsAgent", {agent: agent.name})}
                </span>
            )
    }
}
