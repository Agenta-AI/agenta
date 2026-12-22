import {useCallback, useEffect, useMemo, useState} from "react"

import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {invalidateAgentRequirements} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import toolCatalogCatalog from "@agenta/i18n/catalogs/entityUi.toolCatalog"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import type {CreatedConnection} from "../../../../gatewayTool/components/ConnectForm"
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

const noCreate = () => undefined

const toolsOf = (agent: Record<string, unknown>): unknown[] =>
    Array.isArray(agent.tools) ? (agent.tools as unknown[]) : []

/** Adds apps to the agent: the agent configuration's rows and writes. */
const useAgentAdding = (
    writer: ReturnType<typeof useAgentConfigWriter>,
): Omit<IntegrationCatalogAdding, "onRemoveIntegration"> => {
    const onChange = useCallback(
        (next: Record<string, unknown>) => writer.update(() => next),
        [writer],
    )
    const {
        integrationRows,
        setIntegrationConnection,
        addIntegrationAccount,
        addPersonalIntegration,
    } = useAgentTools({
        config: writer.agent,
        onChange,
        openCreate: noCreate,
    })
    return useMemo(
        () => ({
            integrationRows,
            onAddIntegration: setIntegrationConnection,
            onAddAccount: addIntegrationAccount,
            onAddPersonalIntegration: addPersonalIntegration,
        }),
        [integrationRows, setIntegrationConnection, addIntegrationAccount, addPersonalIntegration],
    )
}

/** The catalog with an agent: a click on a connected app adds it; its menu takes it off. */
const AgentCatalog = ({
    revisionId,
    onConnect,
    personalAccounts,
}: {
    revisionId: string
    onConnect: IntegrationCatalogProps["onConnect"]
    /** Personal accounts are on: offer a per-person entry as another account. */
    personalAccounts: boolean
}) => {
    const t = useT(integrationViewsCatalog)
    const writer = useAgentConfigWriter(revisionId)
    const base = useAgentAdding(writer)
    const [removing, setRemoving] = useState<{row: IntegrationRow; name: string} | null>(null)
    const adding = useMemo<IntegrationCatalogAdding>(
        () =>
            writer.readOnly
                ? base
                : {
                      ...base,
                      personalAccounts,
                      onRemoveIntegration: (row, name) => setRemoving({row, name}),
                  },
        [base, writer.readOnly, personalAccounts],
    )
    const confirmRemove = () => {
        const target = removing?.row
        if (target) {
            writer.update((agent) => {
                const tools = toolsOf(agent)
                // Read the rows again at write time, so the indices match the tools being written.
                const row = findIntegrationRow(buildIntegrationRows(tools), target)
                return row ? {...agent, tools: removeIntegrationRow(tools, row)} : agent
            })
        }
        setRemoving(null)
    }
    return (
        <>
            <IntegrationCatalog adding={adding} onConnect={onConnect} />
            <RemoveFromAgentDialog
                open={removing !== null}
                name={removing?.name ?? ""}
                body={t("entityUi.integrationViews.connectionStays")}
                onConfirm={confirmRemove}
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
    // With personal accounts on, Connect for an agent asks "Who can use it". With no agent the
    // connection is the project's, which is what a chat's connect request checks for.
    const access = useAtomValue(personalAccountsAccessAtom)
    const askOwner = forAgent && access === "on"
    const {push} = nav
    const connect = useCallback(
        (integrationKey: string, onCreated: (created: CreatedConnection) => void) => {
            void push?.(
                integrationConnectView,
                {integrationKey, owners: askOwner ? ["user", "project"] : undefined, onCreated},
                {kind: "project"},
            )
        },
        [push, askOwner],
    )
    return (
        <div className="flex min-h-0 flex-1 flex-col pt-3">
            {forAgent ? (
                <AgentCatalog
                    revisionId={target.revisionId}
                    onConnect={connect}
                    personalAccounts={access === "on"}
                />
            ) : (
                // No agent here (chat, playground, prompts): browse and connect only.
                <IntegrationCatalog onConnect={connect} />
            )}
        </div>
    )
}

export default IntegrationAddViewBody
