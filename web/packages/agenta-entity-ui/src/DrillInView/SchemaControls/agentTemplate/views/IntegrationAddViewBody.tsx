import {useCallback, useEffect, useMemo, useState} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {invalidateAgentRequirements} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import toolCatalogCatalog from "@agenta/i18n/catalogs/entityUi.toolCatalog"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {
    buildIntegrationRows,
    findIntegrationRow,
    removeIntegrationRow,
    type IntegrationRow,
} from "../../toolUtils"
import {
    IntegrationCatalog,
    type IntegrationCatalogAdding,
    type IntegrationCatalogProps,
} from "../IntegrationCatalog"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useAgentTools} from "../useAgentTools"

import type {IntegrationAddViewParams} from "./integrationAddView"
import {integrationConnectView} from "./integrationConnectView"
import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"

/** The catalog with an agent: a click on a connected app adds it; its menu takes it off. */
const AgentCatalog = ({
    revisionId,
    onConnect,
    personalAccounts,
}: {
    revisionId: string
    onConnect: IntegrationCatalogProps["onConnect"]
    personalAccounts: boolean
}) => {
    const t = useT(integrationViewsCatalog)
    const writer = useAgentConfigWriter(revisionId)
    const {
        integrationRows,
        setIntegrationConnection,
        addIntegrationAccount,
        addPersonalIntegration,
    } = useAgentTools({
        config: writer.agent,
        onChange: useCallback(
            (next: Record<string, unknown>) => writer.update(() => next),
            [writer],
        ),
    })
    const [removing, setRemoving] = useState<{row: IntegrationRow; name: string} | null>(null)
    const adding = useMemo<IntegrationCatalogAdding>(
        () => ({
            integrationRows,
            onAddIntegration: setIntegrationConnection,
            onAddAccount: addIntegrationAccount,
            onAddPersonalIntegration: addPersonalIntegration,
            personalAccounts,
            onRemoveIntegration: (row, name) => setRemoving({row, name}),
        }),
        [
            integrationRows,
            setIntegrationConnection,
            addIntegrationAccount,
            addPersonalIntegration,
            personalAccounts,
        ],
    )
    return (
        <>
            <IntegrationCatalog
                adding={writer.readOnly ? undefined : adding}
                onConnect={onConnect}
            />
            <RemoveFromAgentDialog
                open={removing !== null}
                name={removing?.name ?? ""}
                body={t(
                    removing?.row.entry?.accountSource === USER_ACCOUNT_SOURCE
                        ? "entityUi.integrationViews.accountsStay"
                        : "entityUi.integrationViews.connectionStays",
                )}
                onConfirm={() => {
                    if (!removing) return
                    writer.update((agent) => {
                        const tools = Array.isArray(agent.tools) ? agent.tools : []
                        // Read again at write time, so the indices match the tools being written.
                        const row = findIntegrationRow(buildIntegrationRows(tools), removing.row)
                        return row ? {...agent, tools: removeIntegrationRow(tools, row)} : agent
                    })
                }}
                onCancel={() => setRemoving(null)}
            />
        </>
    )
}

const IntegrationAddViewBody = ({target, nav}: ViewProps<IntegrationAddViewParams>) => {
    const t = useT(integrationDrawerCatalog, toolCatalogCatalog)
    const forAgent = target.kind === "agent_draft"
    useViewTitle(
        forAgent
            ? t("entityUi.integrationDrawer.addIntegration")
            : t("entityUi.toolCatalog.browseIntegrations"),
    )
    // A sign-in here can fix a tagged integration without a new revision: check again on leaving.
    useEffect(() => (forAgent ? () => void invalidateAgentRequirements() : undefined), [forAgent])
    // With no agent the connection is the project's, which is what a chat's request checks for.
    const askOwner = useAtomValue(personalAccountsAccessAtom) === "on" && forAgent
    const {push} = nav
    const connect = useCallback<IntegrationCatalogProps["onConnect"]>(
        (integrationKey, onCreated) =>
            void push?.(
                integrationConnectView,
                {integrationKey, owners: askOwner ? ["user", "project"] : undefined, onCreated},
                {kind: "project"},
            ),
        [push, askOwner],
    )
    return forAgent ? (
        <AgentCatalog
            revisionId={target.revisionId}
            onConnect={connect}
            personalAccounts={askOwner}
        />
    ) : (
        <IntegrationCatalog onConnect={connect} />
    )
}

export default IntegrationAddViewBody
