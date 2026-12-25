/** What the agents behind the saved subagents are now: name, icon, and whether each is an agent. */
import {useMemo, type ReactNode} from "react"

import type {WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {
    agentIconAtomFamily,
    workflowArtifactQueryAtomFamily,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import itemDescriptorsCatalog from "@agenta/i18n/catalogs/entityUi.itemDescriptors"
import type {AgentIconSelection} from "@agenta/ui/agent-icon"
import {atom} from "jotai"

import {useFamilyMap} from "../hooks/useFamilyMap"

import {toolReferenceSlug} from "./itemDescriptors"
import {savedSubagentSlugs, storedSubagentName, subagentName} from "./subagentReference"

export interface SubagentFacts {
    /** The saved name while the current one loads; null when there is none. */
    name: string | null
    /** `name`, or "Subagent". */
    label: string
    icon: AgentIconSelection | null
    /** The catalog says the workflow is not an agent. False while it does not answer. */
    notAnAgent: boolean
    /** `name` can still change. */
    nameLoading: boolean
}

type FactsOf = (tool: unknown) => SubagentFacts

const iconFamily = (id: string) => agentIconAtomFamily(id)
const nameLoadingFamily = (id: string) =>
    atom((get) => get(workflowArtifactQueryAtomFamily(id)).isPending)
const artifactNameFamily = (id: string) => workflowMolecule.selectors.artifactName(id)

interface ResolvedSubagentsProps {
    bridge: WorkflowReferenceBridge | undefined
    /** All saved subagents of the agent, so every reader shares one cached catalog entry. */
    tools: unknown[]
    children: (factsOf: FactsOf) => ReactNode
}

/** Split, so the bridge's hook is never called through an optional member. */
export const ResolvedSubagents = ({bridge, tools, children}: ResolvedSubagentsProps) => {
    const t = useT(itemDescriptorsCatalog)
    const fallback = t("entityUi.itemDescriptors.subagent")
    if (bridge?.enabled)
        return (
            <FromCatalog bridge={bridge} tools={tools} fallback={fallback}>
                {children}
            </FromCatalog>
        )
    return children((tool) => {
        const name = subagentName(tool) ?? fallback
        return {name, label: name, icon: null, notAnAgent: false, nameLoading: false}
    })
}

const FromCatalog = ({
    bridge,
    tools,
    fallback,
    children,
}: ResolvedSubagentsProps & {bridge: WorkflowReferenceBridge; fallback: string}) => {
    // Only the saved slugs: the project-wide list stays unread until "Add subagents" opens.
    const slugs = useMemo(() => savedSubagentSlugs(tools), [tools])
    const {bySlug, loading} = bridge.useWorkflowReferenceCatalog(slugs)
    const idsKey = useMemo(
        () =>
            slugs
                .map((slug) => bySlug[slug]?.workflowId)
                .filter((id): id is string => Boolean(id))
                .join("\n"),
        [slugs, bySlug],
    )
    const iconById = useFamilyMap(idsKey, iconFamily)
    const nameById = useFamilyMap(idsKey, artifactNameFamily)
    const nameLoadingById = useFamilyMap(idsKey, nameLoadingFamily)
    return children((tool) => {
        const entry = bySlug[toolReferenceSlug(tool) ?? ""]
        const id = entry?.workflowId ?? ""
        const nameLoading = loading || Boolean(nameLoadingById.get(id))
        const name = nameLoading
            ? storedSubagentName(tool)
            : (subagentName(tool, nameById.get(id)) ?? fallback)
        return {
            name,
            label: name ?? fallback,
            icon: iconById.get(id) ?? null,
            notAnAgent: Boolean(entry?.type) && entry?.type !== "agent",
            nameLoading,
        }
    })
}
