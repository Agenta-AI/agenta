/** "Add subagents" with the project's agents. Mounted only while its view is open. */
import {useEffect, useMemo} from "react"

import type {WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {agentIconAtomFamily, workflowMolecule} from "@agenta/entities/workflow"
import {useAtomValue} from "jotai"

import {useFamilyMap} from "../hooks/useFamilyMap"

import {
    AddSubagentList,
    type AddSubagentListProps,
    type SubagentLoad,
    type SubagentOption,
} from "./AddSubagentList"

const iconFamily = (id: string) => agentIconAtomFamily(id)

export interface ConnectedAddSubagentListProps extends Pick<
    AddSubagentListProps,
    "onAdd" | "onRemove"
> {
    bridge: WorkflowReferenceBridge
    /** The revision being edited, so the agent cannot be offered itself. */
    revisionId: string
    /** Slugs already saved as references on this agent, agent-typed or not. */
    savedSlugs: string[]
}

export function ConnectedAddSubagentList({
    bridge,
    revisionId,
    savedSlugs,
    onAdd,
    onRemove,
}: ConnectedAddSubagentListProps) {
    // The project-wide list is lazy: opening the picker is what needs it.
    const activate = bridge.activate
    useEffect(() => activate?.(), [activate])
    const projectSlugs = useMemo(
        () => bridge.workflows.map((w) => w.slug).filter(Boolean),
        [bridge.workflows],
    )
    const {bySlug, failedSlugs, loading, retry} = bridge.useWorkflowReferenceCatalog(projectSlugs)

    // The agent being edited, matched on its WORKFLOW id. Offering it to itself loops the runner.
    const selfWorkflowId = useAtomValue(workflowMolecule.selectors.workflowId(revisionId))

    // Agents only. Every type is undefined while the catalog loads, so the list shows loading.
    const agents = useMemo(
        () =>
            bridge.workflows.filter((w) => {
                if (!w.slug || (selfWorkflowId && w.id === selfWorkflowId)) return false
                return bySlug[w.slug]?.type === "agent"
            }),
        [bridge.workflows, bySlug, selfWorkflowId],
    )

    // Icons for the listed agents only: the whole project list leaves permanent family entries.
    const idsKey = useMemo(
        () =>
            agents
                .map((w) => w.id)
                .filter(Boolean)
                .join("\n"),
        [agents],
    )
    const iconById = useFamilyMap(idsKey, iconFamily)

    const options = useMemo<SubagentOption[]>(() => {
        const saved = new Set(savedSlugs)
        return agents.map((wf) => ({
            id: wf.slug,
            name: wf.name || wf.slug,
            description: wf.description,
            icon: iconById.get(wf.id) ?? null,
            added: saved.has(wf.slug),
        }))
    }, [agents, iconById, savedSlugs])

    const load = (): SubagentLoad => {
        const {workflowsFailure} = bridge
        if (workflowsFailure) return {kind: "failed", agents: "all", ...workflowsFailure}
        if (loading || bridge.workflowsLoading) return {kind: "loading"}
        if (failedSlugs.length > 0)
            return {kind: "failed", agents: failedSlugs.length, onRetry: retry}
        return {kind: "ready"}
    }

    return <AddSubagentList options={options} load={load()} onAdd={onAdd} onRemove={onRemove} />
}
