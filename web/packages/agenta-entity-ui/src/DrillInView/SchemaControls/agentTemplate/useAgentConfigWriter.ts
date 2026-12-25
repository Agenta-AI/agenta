/**
 * The one place a view reads and writes the agent configuration (`parameters.agent`) of a
 * revision. It writes the same draft the configuration section writes, so auto-save saves the
 * change as a new version, as production does. A view never writes the config another way.
 *
 * Auto-save replaces the revision while a view stays open (a picker adds two apps in a row), and
 * the edit right can arrive after a view opened. The container that shows the agent says which
 * revision it shows now and whether it may edit it ({@link AgentEditorContext}); its open views
 * follow both.
 */
import {createContext, useCallback, useContext, useMemo} from "react"

import type {SchemaProperty} from "@agenta/entities/shared"
import {workflowMolecule} from "@agenta/entities/workflow"
import {useAtomValue, useStore} from "jotai"

import {moleculeSchemaAtPath} from "../../components/PlaygroundConfigSection/atoms"

import type {AgentConfigScope} from "./agentConfigScope"

type Config = Record<string, unknown>

const EMPTY: Config = {}

const agentOf = (parameters: unknown): Config => {
    const agent = (parameters as {agent?: unknown} | null)?.agent
    return agent && typeof agent === "object" ? (agent as Config) : EMPTY
}

/** The agent a container shows now: the revision on screen, and whether it may be edited. */
export interface AgentEditor {
    revisionId: string
    readOnly: boolean
    /** The revision on screen at the time of the call; a write after auto-save needs it. */
    currentRevisionId?: () => string
    /** The agent answers in a channel (a run without a person); absent when unknown. */
    hasChannel?: boolean
    /** Save the draft as a new version now, through auto-save's own checks. Resolves to whether it saved. */
    saveDraft?: () => Promise<boolean>
    /** Run one write and save it as a new version at once. False when it did not land, and the write is undone. */
    saveEdit?: (write: () => boolean) => Promise<boolean>
    /** What the pane may show and change, for an agent whose code owns part of it (the builder). */
    scope?: AgentConfigScope
}

/**
 * Provided by a container that hosts agent views, around its view stack. Without it a view writes
 * the revision of its target and may edit.
 */
export const AgentEditorContext = createContext<AgentEditor | null>(null)

export interface AgentConfigWriter {
    /** The agent configuration as edited (local draft first). */
    agent: Config
    /** The schema of the agent configuration, which decides the sections and fields. */
    schema: SchemaProperty | null
    /** The revision the writes land on: the container's current one, else the view's target. */
    revisionId: string
    /** The revision's configuration is there; until then `agent` is empty and nothing is written. */
    loaded: boolean
    /** No edit right: the view shows the saved configuration and writes nothing. */
    readOnly: boolean
    /**
     * Replace the agent configuration. `next` gets the latest configuration at write time. Answers
     * whether it was written: a view's save returns it, so a lost write never closes the view.
     */
    update: (next: (agent: Config) => Config) => boolean
    /** The Save of a form: `update`, then wait until it is saved. False: the form keeps its edits. */
    save: (next: (agent: Config) => Config) => Promise<boolean>
}

export const useAgentConfigWriter = (targetRevisionId: string): AgentConfigWriter => {
    const store = useStore()
    const editor = useContext(AgentEditorContext)
    const revisionId = editor?.revisionId ?? targetRevisionId
    const readOnly = editor?.readOnly ?? false
    const configurationAtom = workflowMolecule.selectors.configuration(revisionId)
    const shown = useAtomValue(
        readOnly ? workflowMolecule.selectors.serverConfiguration(revisionId) : configurationAtom,
    )
    const agent = agentOf(shown)
    const schemaAtom = useMemo(
        () => moleculeSchemaAtPath({id: revisionId, path: ["agent"]}),
        [revisionId],
    )
    const schema = useAtomValue(schemaAtom) as SchemaProperty | null

    const update = useCallback(
        (next: (agent: Config) => Config) => {
            // Read at write time: another write or auto-save can have moved the revision since the render.
            const current = editor?.currentRevisionId?.() ?? revisionId
            const parameters = store.get(
                workflowMolecule.selectors.configuration(current),
            ) as Config | null
            // A write over a configuration that has not loaded would replace it with an empty one.
            if (readOnly || !parameters) return false
            store.set(workflowMolecule.actions.updateConfiguration, current, {
                ...parameters,
                agent: next(agentOf(parameters)),
            })
            return true
        },
        [store, editor, revisionId, readOnly],
    )
    const save = useCallback(
        async (next: (agent: Config) => Config) => {
            const write = () => update(next)
            return editor?.saveEdit ? editor.saveEdit(write) : write()
        },
        [editor, update],
    )
    return {agent, schema, revisionId, loaded: Boolean(shown), readOnly, update, save}
}
