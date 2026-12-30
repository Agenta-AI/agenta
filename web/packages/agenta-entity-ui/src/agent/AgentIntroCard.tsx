import {useMemo} from "react"

import {workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentIntroCatalog from "@agenta/i18n/catalogs/entityUi.agentIntro"
import {IconTile} from "@agenta/ui/composed"
import {RobotIcon as Robot} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import {useAgentIconChrome} from "./agentIcon"

const MAX_SUMMARY = 160

/** The first line of the agent's instructions that is not its name. */
export const agentSummary = (config: unknown, name?: string | null): string | null => {
    const md = (config as {agent?: {instructions?: {agents_md?: unknown}}} | null)?.agent
        ?.instructions?.agents_md
    if (typeof md !== "string") return null
    const line = md
        .split("\n")
        .map((words) => words.replace(/^#+\s*/, "").trim())
        .find((words) => words && words !== name?.trim())
    if (!line) return null
    return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY)}…` : line
}

/** The agent's own icon and tile color, or a grey Robot. */
const AgentMark = ({workflowId}: {workflowId?: string | null}) => {
    const chrome = useAgentIconChrome(workflowId, {
        size: 20,
        fallbackGlyph: <Robot />,
        fallbackClassName: "bg-secondary text-muted-foreground",
    })
    return (
        <IconTile size={40} aria-hidden className={chrome.className} style={chrome.style}>
            {chrome.glyph}
        </IconTile>
    )
}

/** A chat with no messages: who the reader is about to talk to. */
export const AgentIntroCard = ({entityId, className}: {entityId: string; className?: string}) => {
    const t = useT(agentIntroCatalog)
    const name = useAtomValue(workflowMolecule.selectors.artifactName(entityId))
    const config = useAtomValue(
        useMemo(() => workflowMolecule.selectors.configuration(entityId), [entityId]),
    )
    const workflowId = useAtomValue(workflowMolecule.selectors.workflowId(entityId))
    return (
        <div className={cn("flex flex-col items-center gap-3 text-center", className)}>
            <AgentMark workflowId={workflowId} />
            <div className="flex flex-col items-center gap-1">
                <span className="text-title text-foreground">
                    {name || t("entityUi.agentIntro.agent")}
                </span>
                {/* The line keeps its height while the agent loads. */}
                <span className="min-h-5.5 max-w-[28rem] text-body text-muted-foreground">
                    {config
                        ? (agentSummary(config, name) ?? t("entityUi.agentIntro.sendToStart"))
                        : null}
                </span>
            </div>
        </div>
    )
}
