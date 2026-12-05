/**
 * The Agenta tools form keeps only the tools the person edited, never a copy of the whole map. A
 * whole-map copy, saved later, would undo a change made elsewhere meanwhile (the approval card's
 * "Always auto-approve" on another tool).
 */
import type {AgentaToolsMap} from "@agenta/entities/workflow/agentaTools"

/** A tool the person changed in the form: its new value, or null for off. */
export type AgentaToolEdits = Record<string, "allow" | "ask" | null>

/** `base` with the edited tools applied; every other tool keeps its value in `base`. */
export const applyAgentaToolEdits = (
    base: AgentaToolsMap,
    edits: AgentaToolEdits,
): AgentaToolsMap => {
    const next: AgentaToolsMap = {...base}
    for (const [op, value] of Object.entries(edits)) {
        if (value === null) delete next[op]
        else next[op] = value
    }
    return next
}

/** The tools whose value differs between `from` and `to`, as edits. */
export const agentaToolEditsBetween = (
    from: AgentaToolsMap,
    to: AgentaToolsMap,
): AgentaToolEdits => {
    const edits: AgentaToolEdits = {}
    for (const op of new Set([...Object.keys(from), ...Object.keys(to)])) {
        if (from[op] !== to[op]) edits[op] = to[op] ?? null
    }
    return edits
}
