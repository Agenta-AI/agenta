/**
 * What changed in an agent's configuration, per section of the Agent tab: against the saved
 * version (`draft`), and in the version the agent itself saved last (`agent`). The commit-diff
 * classifier finds the changes, so a section here and in the Changes view can never disagree.
 */
import {useMemo, useRef} from "react"

import {workflowMolecule} from "@agenta/entities/workflow"
import {
    classifyAgentChanges,
    type ChangeSection,
    type SectionId,
} from "@agenta/entities/workflow/commitDiff"
import {agentSelfCommitSignalAtom} from "@agenta/shared/state"
import {stripAgentaMetadataDeep} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"

import {commitDiffTextNow} from "../../../changes/commitDiffText"

import type {ConfigSectionKey} from "./sections/types"

type Config = Record<string, unknown>

/** The section that shows each class of change; `params` holds the parts of several. */
const SECTION_OF: Record<Exclude<SectionId, "params">, ConfigSectionKey> = {
    model: "model-harness",
    instructions: "instructions",
    tools: "tools",
    subagents: "subagents",
    mcps: "mcp",
    skills: "skills",
}

/** The section that owns a changed parameter, by its path. */
const sectionOfParam = (path: string): ConfigSectionKey => {
    if (path === "runner.permissions.default") return "permissions"
    if (path === "sandbox.credentials" || path.startsWith("sandbox.credentials.")) return "secrets"
    if (path === "drives" || path.startsWith("drives.")) return "drives"
    return "advanced"
}

export interface SectionChanges {
    keys: ReadonlySet<ConfigSectionKey>
    /** The sandbox itself changed, so the Advanced row names it. */
    sandboxChanged: boolean
}

const NO_CHANGES: SectionChanges = {keys: new Set(), sandboxChanged: false}

export const toSectionChanges = (sections: readonly ChangeSection[]): SectionChanges => {
    const keys = new Set<ConfigSectionKey>()
    let sandboxChanged = false
    for (const section of sections) {
        if (section.id !== "params") {
            keys.add(SECTION_OF[section.id])
            continue
        }
        for (const {key} of section.scalarChanges ?? []) {
            keys.add(sectionOfParam(key))
            if (key === "sandbox.kind") sandboxChanged = true
        }
    }
    return {keys, sandboxChanged}
}

const isObject = (value: unknown): value is Config =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** The agent template in `parameters`, without metadata, so both sides compare like for like. */
const templateOf = (parameters: unknown): Config | null => {
    if (!isObject(parameters)) return null
    const template = stripAgentaMetadataDeep(
        isObject(parameters.agent) ? parameters.agent : parameters,
    )
    return isObject(template) ? template : null
}

/** A shape the classifier cannot read marks nothing. */
const diff = (local: Config, remote: Config): SectionChanges => {
    try {
        return toSectionChanges(classifyAgentChanges(local, remote, commitDiffTextNow()))
    } catch {
        return NO_CHANGES
    }
}

export interface AgentSectionChanges {
    /** The configuration on screen against the saved one; nothing for an agent never saved. */
    draft: SectionChanges
    /** What the agent changed in this version, and the version ("v7"). */
    agent: {keys: ReadonlySet<ConfigSectionKey>; version: string | null} | null
    /** The saved configuration the rows compare to. */
    committed: Config | null
}

export function useAgentSectionChanges(
    revisionId: string | null,
    config: Config,
): AgentSectionChanges {
    const committedConfig = useAtomValue(
        useMemo(
            () => workflowMolecule.selectors.serverConfiguration(revisionId ?? ""),
            [revisionId],
        ),
    )
    const committed = useMemo(() => templateOf(committedConfig), [committedConfig])
    const draft = useMemo(() => {
        const local = templateOf({agent: config})
        return committed && local ? diff(local, committed) : NO_CHANGES
    }, [config, committed])

    // Frozen on the first result: what the person edits later is not the agent's change.
    const signal = useAtomValue(agentSelfCommitSignalAtom)
    const frozen = useRef<{at: number; keys: ReadonlySet<ConfigSectionKey>} | null>(null)
    const agent = useMemo(() => {
        if (!signal || !revisionId || signal.revisionId !== revisionId) return null
        if (frozen.current?.at !== signal.at) {
            const local = templateOf({agent: config})
            const previous = templateOf(signal.prevParameters)
            const {keys} = local && previous ? diff(local, previous) : NO_CHANGES
            if (!keys.size) return null
            frozen.current = {at: signal.at, keys}
        }
        const version = signal.version ? String(signal.version) : null
        return {
            keys: frozen.current.keys,
            version: version && !version.startsWith("v") ? `v${version}` : version,
        }
    }, [signal, revisionId, config])

    return {draft, agent, committed}
}
