/** Holds a view back until its saved connection is known, so a save never makes a second one. */
import type {ReactNode} from "react"

import {vaultSecretsQueryAtom, type ProviderConnection} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {firstReadFailed} from "@agenta/shared/utils"
import {PaneBody, PaneLoadView, type PaneLoad} from "@agenta/ui/pane"
import {Cpu} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {RemovedItemState} from "../../DrillInView/SchemaControls/agentTemplate/views/RemovedItemState"

import {ConnectionFormSkeleton, PendingForm} from "./providerSkeletons"

export const SavedConnectionGate = ({
    connectionId,
    connections,
    saveLabel,
    onBack,
    children,
}: {
    /** The saved connection the view names. Absent: the view makes a new one. */
    connectionId: string | undefined
    connections: readonly ProviderConnection[]
    /** The Save of a view with a form (`apply: "on_save"`). */
    saveLabel?: string
    onBack: () => void
    children: (connection: ProviderConnection | null) => ReactNode
}) => {
    const t = useT(providerListCatalog)
    const vault = useAtomValue(vaultSecretsQueryAtom)
    const failed = firstReadFailed(vault)
    const loading = vault.isPending && !failed
    const connection = connections.find((candidate) => candidate.id === connectionId) ?? null
    // A new connection waits for the vault too: the owner may hold that subscription already.
    if (connection || (!connectionId && !loading)) return children(connection)
    if (!loading && !failed)
        return (
            <>
                {saveLabel ? <PendingForm actionRow={false} /> : null}
                <RemovedItemState
                    icon={<Cpu aria-hidden />}
                    message={t("entityUi.providerList.connectionRemoved")}
                    onBack={onBack}
                />
            </>
        )
    const load: PaneLoad<never> = loading
        ? {kind: "loading"}
        : {
              kind: "error",
              title: t("entityUi.providerList.connectionsLoadFailed"),
              onRetry: () => void vault.refetch(),
              retrying: vault.isFetching,
          }
    return (
        <PaneBody>
            {saveLabel ? <PendingForm saveLabel={saveLabel} /> : null}
            <PaneLoadView
                load={load}
                failed="line"
                label={t("entityUi.providerList.connectionLoading")}
                skeleton={<ConnectionFormSkeleton saved />}
            >
                {() => null}
            </PaneLoadView>
        </PaneBody>
    )
}
