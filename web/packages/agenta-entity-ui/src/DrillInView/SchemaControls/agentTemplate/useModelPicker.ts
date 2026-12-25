/**
 * The model list of an agent: one group per connection that can run it, and what happens when a
 * connection is added on the way. A picked row names the model, its connection and its harness.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {subscriptionPairModelsAtom} from "@agenta/entities/secret"
import {
    agentModelCandidatesAtomFamily,
    invalidateAgentRequirements,
    loadAgentModelCandidates,
} from "@agenta/entities/workflow"
import {textVersionAtom, useT} from "@agenta/i18n"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {projectIdAtom, userAtom} from "@agenta/shared/state"
import {useOptionalViewStack} from "@agenta/ui/view-stack"
import {useAtomValue, useStore} from "jotai"

import {providerSaveFollowUpAtom} from "../../../secretProvider/views/providerSaveFollowUp"
import {
    buildConnectionPickerRows,
    displayedModelRow,
    pickerSelectionAfterProviderSave,
    pickerSelectionIsRunnable,
    type PickerSelection,
} from "../connectionPicker"

import {listPickerGroups} from "./modelPickerGroups"
import {rowsOfConnection} from "./rowsOfConnection"
import type {ModelHarness} from "./sections/types"

export function useModelPicker({
    picker,
    retryCatalog,
    replaceable,
    onlyCurrentConnection,
}: {
    picker: ModelHarness["picker"]
    /** Set when the harness catalog did not load. */
    retryCatalog: ModelHarness["retryCatalog"]
    /** Only an agent never saved may switch from its placeholder to a new connection's model. */
    replaceable: boolean
    /** List only the stored connection's models: the fix for a model that it no longer offers. */
    onlyCurrentConnection: boolean
}) {
    const t = useT(providerListCatalog)
    const {capabilities, harnessIds, harness, modelId, provider, mode, slug, namespace, onSelect} =
        picker
    // The rows' text is built in the active language, so a language change builds them again.
    const textVersion = useAtomValue(textVersionAtom)
    const {
        candidates: allCandidates,
        connections,
        status,
    } = useAtomValue(agentModelCandidatesAtomFamily(true))
    const candidates = useMemo(
        () => allCandidates.filter((candidate) => harnessIds.includes(candidate.harness)),
        [allCandidates, harnessIds],
    )
    const rows = useMemo(
        () => buildConnectionPickerRows({candidates, connections, capabilities, harnessIds}),
        [candidates, connections, capabilities, harnessIds, textVersion],
    )
    const groups = useMemo(
        () =>
            listPickerGroups(
                onlyCurrentConnection ? rowsOfConnection(rows, {mode, slug, namespace}) : rows,
                {
                    label: t("entityUi.providerList.agenta"),
                    tag: t("entityUi.providerList.builtIn"),
                },
            ),
        [onlyCurrentConnection, rows, mode, slug, namespace, t],
    )
    // A model id alone would mark every connection that offers it.
    const picked = useMemo(
        () =>
            displayedModelRow(
                rows,
                {modelId, slug, namespace, mode, harness},
                connections.map((connection) => connection.slug),
            ),
        [rows, modelId, slug, namespace, mode, harness, connections],
    )

    const projectId = useAtomValue(projectIdAtom)
    const userId = useAtomValue(userAtom)?.id
    const pairModelSelection = useAtomValue(subscriptionPairModelsAtom)
    const read = useCallback(
        async () =>
            projectId && userId
                ? loadAgentModelCandidates({
                      projectId,
                      userId,
                      pairModelSelection,
                      refreshVault: true,
                  })
                : null,
        [projectId, userId, pairModelSelection],
    )

    const [retrying, setRetrying] = useState(false)
    const retry = async () => {
        setRetrying(true)
        retryCatalog?.()
        try {
            await read()
        } catch (error) {
            // The list keeps its error state, with Retry.
            console.error("Failed to load the models", error)
        } finally {
            setRetrying(false)
        }
    }

    // The connections there were when a provider view opened: the new one is what was added.
    const connectionsBefore = useRef<string[]>([])
    const providerSaved = async (savedConnectionId?: string) => {
        const current: PickerSelection | null =
            modelId && harness ? {modelId, provider, mode, slug, namespace, harness} : null
        const currentWasRunnable = pickerSelectionIsRunnable(rows, current)
        // A new key can fix the agent with no new revision.
        void invalidateAgentRequirements()
        const fresh = await read()
        if (!replaceable || fresh?.status !== "ready") return
        const selection = pickerSelectionAfterProviderSave({
            rows: buildConnectionPickerRows({
                candidates: fresh.candidates.filter((candidate) =>
                    harnessIds.includes(candidate.harness),
                ),
                connections: fresh.connections,
                capabilities: fresh.capabilities,
                harnessIds,
            }),
            replaceable,
            savedConnectionId: savedConnectionId ?? null,
            previousConnectionKeys: connectionsBefore.current,
            current,
            currentWasRunnable,
        })
        if (selection) onSelect(selection)
    }
    const latestSaved = useRef(providerSaved)
    latestSaved.current = providerSaved

    // The form view of a provider runs the follow-up after its save, in this stack only.
    const host = useOptionalViewStack()?.open
    const store = useStore()
    const beforeProviderView = () => {
        connectionsBefore.current = connections.map((connection) => connection.id)
        if (host) store.set(providerSaveFollowUpAtom, {host, run: (id) => latestSaved.current(id)})
    }
    useEffect(
        () => () => {
            if (store.get(providerSaveFollowUpAtom)?.host === host)
                store.set(providerSaveFollowUpAtom, null)
        },
        [host, store],
    )

    return {
        groups,
        connections,
        picked,
        status: retryCatalog && status !== "ready" ? ("error" as const) : status,
        retry: () => void retry(),
        retrying,
        beforeProviderView,
    }
}
