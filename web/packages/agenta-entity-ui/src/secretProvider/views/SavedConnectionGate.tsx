/**
 * Holds a connection's view back until its saved connection is known, so a save never makes a
 * second one: a skeleton while the vault loads, a failure with Retry, or one line and Back when
 * the connection is gone.
 */
import type {ReactNode} from "react"

import {vaultSecretsQueryAtom, type ProviderConnection} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {FieldSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneLoadView, type PaneLoad} from "@agenta/ui/pane"
import {useViewForm} from "@agenta/ui/view-stack"
import {Cpu} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {RemovedItemState} from "../../DrillInView/SchemaControls/agentTemplate/views/RemovedItemState"

/** Nothing to save: takes Cancel and Save off a view that has a form. */
const NoActionRow = () => {
    useViewForm({dirty: false, blocked: null, save: async () => true, actionRow: false})
    return null
}

export const SavedConnectionGate = ({
    connectionId,
    connections,
    hasForm = false,
    onBack,
    children,
}: {
    /** The saved connection the view names. Absent: the view makes a new one. */
    connectionId: string | undefined
    connections: readonly ProviderConnection[]
    /** The view saves with a form (`apply: "on_save"`). */
    hasForm?: boolean
    onBack: () => void
    children: (connection: ProviderConnection | null) => ReactNode
}) => {
    const t = useT(providerListCatalog)
    const vault = useAtomValue(vaultSecretsQueryAtom)
    const connection = connections.find((candidate) => candidate.id === connectionId) ?? null
    // A new connection waits for the vault too: the owner may hold that subscription already.
    if (connection || (!connectionId && !vault.isPending)) return children(connection)
    if (!vault.isPending && !vault.isError)
        return (
            <>
                {hasForm ? <NoActionRow /> : null}
                <RemovedItemState
                    icon={<Cpu aria-hidden />}
                    message={t("entityUi.providerList.connectionRemoved")}
                    onBack={onBack}
                />
            </>
        )
    const load: PaneLoad<never> = vault.isPending
        ? {kind: "loading"}
        : {
              kind: "error",
              title: t("entityUi.providerList.connectionsLoadFailed"),
              onRetry: () => void vault.refetch(),
              retrying: vault.isFetching,
          }
    return (
        <PaneBody>
            <PaneLoadView
                load={load}
                label={t("entityUi.providerList.connectionLoading")}
                skeleton={
                    <>
                        <FieldSkeleton />
                        <FieldSkeleton />
                        <ListGroupSkeleton label rows={3} />
                    </>
                }
            >
                {() => null}
            </PaneLoadView>
        </PaneBody>
    )
}
