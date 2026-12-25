/**
 * One provider connection as a form view. The form reports whether it has edits and what blocks
 * Save. Save writes the owner's connection and refreshes the vault, then the stack goes back.
 */
import {useCallback, useContext, useMemo, useRef, useState} from "react"

import {
    isOrganizationConnection,
    providerTitleForKind,
    refreshVaultSecretsAtom,
} from "@agenta/entities/secret"
import {invalidateAgentRequirements} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {PaneBody} from "@agenta/ui/pane"
import {
    useOptionalViewStack,
    useViewForm,
    useViewTitle,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {useSetAtom, useStore} from "jotai"

import ProviderConnectionCard, {type ProviderCardSaveState} from "../ProviderConnectionCard"
import {providerDisplayTitle} from "../providerFieldText"

import {ProviderOwnerChoiceContext, useProviderOwners} from "./providerOwners"
import {providerSaveFollowUpAtom} from "./providerSaveFollowUp"
import type {ProviderConnectionViewParams} from "./providerViews"
import {useProviderRequest} from "./useProviderRequest"

const ProviderConnectionViewBody = ({params}: ViewProps<ProviderConnectionViewParams>) => {
    const t = useT(providerListCatalog, providerConnectionCatalog)
    const [owner] = useProviderOwners()
    const organization = owner.kind === "organization" ? owner.organization : undefined
    const request = useProviderRequest(params.request)
    const own = useMemo(
        () =>
            owner.kind === "organization"
                ? [...owner.connections]
                : owner.connections.filter((candidate) => !isOrganizationConnection(candidate)),
        [owner],
    )
    const connection = params.connectionId
        ? (own.find((candidate) => candidate.id === params.connectionId) ?? null)
        : null
    const ownerChoiceFor = useContext(ProviderOwnerChoiceContext)
    const refreshVault = useSetAtom(refreshVaultSecretsAtom)
    const store = useStore()
    const stackOpen = useOptionalViewStack()?.open
    const title = providerDisplayTitle(params.kind, providerTitleForKind(params.kind))
    useViewTitle(connection?.name ?? title)

    const [card, setCard] = useState<ProviderCardSaveState | null>(null)
    // The id the save stored, for the model picker's follow-up.
    const savedId = useRef<string | undefined>(undefined)
    const onSaved = useCallback((id?: string) => {
        savedId.current = id
        // A new key can fix an agent that needs setup, without a new version.
        void invalidateAgentRequirements()
    }, [])

    useViewForm({
        dirty: card?.dirty ?? false,
        blocked: card?.blocked ?? null,
        leaveDescription: t("entityUi.providerList.formLeaveDescription"),
        saveLabel: t("entityUi.providerList.saveConnection"),
        saveErrorText: t("entityUi.providerConnection.couldNotSave", {provider: title}),
        actionRow: organization?.readOnly ? false : undefined,
        save: async () => {
            const result = card ? await card.submit() : false
            if (result !== true) return result
            request.saved()
            // A project save does not refresh the vault by itself; the list and the picker
            // read it.
            await refreshVault()
            // The model picker that opened Model providers in this stack switches a new local
            // agent to the new connection's model.
            const followUp = store.get(providerSaveFollowUpAtom)
            if (followUp && followUp.host === stackOpen) {
                store.set(providerSaveFollowUpAtom, null)
                void followUp.run(savedId.current)
            }
            return true
        },
    })

    return (
        <PaneBody>
            <ProviderConnectionCard
                key={connection?.id ?? params.kind}
                kind={params.kind}
                connection={connection}
                connections={own}
                organization={organization}
                ownerChoice={connection ? undefined : (ownerChoiceFor?.(params.kind) ?? undefined)}
                onSaveStateChange={setCard}
                onSaved={onSaved}
            />
        </PaneBody>
    )
}

export default ProviderConnectionViewBody
