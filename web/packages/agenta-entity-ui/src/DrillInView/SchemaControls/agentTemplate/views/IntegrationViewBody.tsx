import {useCallback, useMemo, useRef, useState, type ReactNode} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {useToolConnectionsQuery, useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import {agentRequirementsAtomFamily, requirementForItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {Banner} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useSetViewParams, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {PlugsIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useRefreshToolConnection} from "../../../../gatewayTool/hooks/useRefreshToolConnection"
import {
    accountNameProblem,
    findIntegrationRow,
    findTargetConnection,
    integrationRowConnection,
    integrationRowLabel,
    integrationRowsOf,
    setGatewayConnectionSource,
    type GatewayConnectionTarget,
} from "../../toolUtils"
import {AccountNameField} from "../accounts/AccountNameField"
import {IntegrationAccountBlock} from "../accounts/IntegrationAccountBlock"
import {integrationItemRef, integrationTargetOf, removeIntegrationByRef} from "../configItemRef"
import {needsReplacement} from "../needsSetup"
import {needsSetupAskText, needsSetupLabel, needsSetupReasonText} from "../needsSetupText"
import {PermissionsLater, SetupNotice} from "../SetupNotice"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useAgentTools} from "../useAgentTools"

import {integrationConnectView} from "./integrationConnectView"
import {IntegrationHero} from "./IntegrationHero"
import {IntegrationPermissions} from "./IntegrationPermissions"
import type {IntegrationViewParams} from "./integrationView"
import {ReadOnlyAgentBanner} from "./ReadOnlyAgentBanner"
import {RemovedItemState} from "./RemovedItemState"
import {useRemoveFromAgent} from "./useRemoveFromAgent"

const IntegrationViewBody = ({params, target, nav}: ViewProps<IntegrationViewParams>) => {
    const t = useT(integrationViewsCatalog, needsSetupCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const onChange = useCallback(
        (next: Record<string, unknown>) => writer.update(() => next),
        [writer],
    )
    const {
        integrationRows,
        setIntegrationSource,
        setIntegrationAccountName,
        setIntegrationPermissions,
        setIntegrationToolPermission,
        conversionOf,
    } = useAgentTools({config: writer.agent, onChange})
    // The entry's key holds its account name, so a rename moves the key: the view's params follow
    // it, so every action and the builder's open-item context use the new key.
    const {item} = params
    const setParams = useSetViewParams<IntegrationViewParams>()
    const integrationTarget = useMemo(() => integrationTargetOf(item), [item])
    // Found by key in the list as it is now: a builder save that changes the list under the open
    // view never puts another integration here.
    const row = integrationTarget
        ? findIntegrationRow(integrationRows, integrationTarget)
        : undefined
    const {integration} = useToolIntegrationDetail(integrationTarget?.integration ?? "")
    const name = integration?.name || integrationTarget?.integration || ""
    useViewTitle(integrationRowLabel(name, integrationTarget?.account))
    // The integration's other accounts, for the name check and the account part.
    const siblingRows = useMemo(
        () =>
            integrationTarget && row
                ? integrationRowsOf(integrationRows, integrationTarget).filter((r) => r !== row)
                : [],
        [integrationRows, integrationTarget, row],
    )
    const siblings = useMemo(
        () => siblingRows.flatMap((sibling) => (sibling.entry ? [sibling.entry] : [])),
        [siblingRows],
    )
    const rename = useCallback(
        (account: string) => {
            // A refused write must not move the view to a key the agent does not hold.
            if (!integrationTarget || writer.readOnly) return
            setIntegrationAccountName(integrationTarget, account)
            setParams({...params, item: integrationItemRef({...integrationTarget, account})})
        },
        [integrationTarget, setIntegrationAccountName, writer.readOnly, setParams, params],
    )
    const accountContext = useMemo(
        () => ({revisionId: writer.revisionId, agent: writer.agent}),
        [writer.revisionId, writer.agent],
    )
    // The server's needs-setup check, read as the section row reads it, so both say one state.
    const requirements = useAtomValue(agentRequirementsAtomFamily(writer.revisionId))
    const {connections} = useToolConnectionsQuery()
    const refresh = useRefreshToolConnection()
    const {push} = nav
    // The connect view can return after auto-save replaced the revision: write through the latest.
    const writerRef = useRef(writer)
    writerRef.current = writer
    // Connect from the account part: the viewer's own account, or a shared one the agent then uses.
    const connect = useCallback(
        (owner: "user" | "project") => {
            if (!integrationTarget) return
            void push?.(
                integrationConnectView,
                {
                    integrationKey: integrationTarget.integration,
                    owners: [owner],
                    onCreated: (created) => {
                        if (created.owner !== "project") return
                        writerRef.current.update((agent) => ({
                            ...agent,
                            tools: setGatewayConnectionSource(
                                Array.isArray(agent.tools) ? (agent.tools as unknown[]) : [],
                                integrationTarget,
                                {accountSource: "agent", slug: created.slug},
                            ),
                        }))
                    },
                },
                {kind: "project"},
            )
        },
        [push, integrationTarget],
    )

    const eachPerson = row?.entry?.accountSource === USER_ACCOUNT_SOURCE
    const removeDialog = useRemoveFromAgent({
        enabled: Boolean(row) && !writer.readOnly,
        name: integrationRowLabel(name, integrationTarget?.account),
        body: eachPerson ? t("entityUi.integrationViews.accountsStay") : undefined,
        onRemove: () => {
            writer.update((agent) => ({
                ...agent,
                tools: removeIntegrationByRef(
                    Array.isArray(agent.tools) ? (agent.tools as unknown[]) : [],
                    item,
                ),
            }))
            void nav.back()
        },
    })

    if (!integrationTarget || !row) {
        return (
            <RemovedItemState
                icon={<PlugsIcon />}
                message={t("entityUi.integrationViews.removedState")}
                onBack={() => void nav.back()}
            />
        )
    }

    const connectionSlug = integrationRowConnection(row) ?? ""
    const requirement = requirements
        ? requirementForItem(requirements, {
              kinds: ["app_connection"],
              slug: connectionSlug,
              integration: integrationTarget.integration,
          })
        : undefined
    const setup = needsReplacement(requirement) ? requirement : undefined
    // Until the check answers (or for a revision it has not checked), the title reads the
    // connection's own status, as before.
    const attention = !requirements
        ? undefined
        : !requirement
          ? null
          : setup
            ? needsSetupLabel()
            : (needsSetupReasonText(requirement.reason) ?? needsSetupLabel())
    const connection = findTargetConnection(connections, integrationTarget, connectionSlug)
    const notice = (): ReactNode => {
        if (setup) {
            const off = setup.reason === "turned_off"
            return (
                <SetupNotice
                    title={t(
                        off
                            ? "entityUi.needsSetup.appOffTitle"
                            : "entityUi.needsSetup.appMissingTitle",
                        {name},
                    )}
                    body={t(
                        off
                            ? "entityUi.needsSetup.appOffBody"
                            : "entityUi.needsSetup.appMissingBody",
                        {name},
                    )}
                    ask={needsSetupAskText(setup)}
                />
            )
        }
        if (requirement?.reason !== "needs_sign_in") return null
        return (
            <SetupNotice
                title={t("entityUi.needsSetup.appSignInTitle", {name})}
                body={t("entityUi.needsSetup.appSignInBody", {name})}
                ask={needsSetupAskText(requirement)}
                action={
                    requirement.fix?.can_sign_in && connection
                        ? {
                              label: t("entityUi.needsSetup.actionReconnect"),
                              onSelect: () => void refresh(connection),
                          }
                        : undefined
                }
            />
        )
    }
    const {entry} = row
    const convert = entry || writer.readOnly ? undefined : conversionOf(integrationTarget)
    return (
        <PaneBody>
            <IntegrationHero
                target={integrationTarget}
                connectionSlug={eachPerson ? "" : connectionSlug}
                oldFormat={!entry}
                attention={attention}
            />
            {writer.readOnly ? <ReadOnlyAgentBanner /> : null}
            {entry ? (
                <>
                    {notice()}
                    {row.account || siblingRows.length > 0 ? (
                        <AccountNamePart
                            target={integrationTarget}
                            appName={name}
                            taken={siblingRows.flatMap((sibling) =>
                                sibling.account ? [sibling.account] : [],
                            )}
                            onRename={rename}
                            disabled={writer.readOnly}
                        />
                    ) : null}
                    <IntegrationAccountBlock
                        target={integrationTarget}
                        entry={entry}
                        context={accountContext}
                        onChange={(source) => setIntegrationSource(integrationTarget, source)}
                        siblings={siblings}
                        onConnect={connect}
                        disabled={writer.readOnly}
                    />
                    {setup ? (
                        // No tool can run yet; the saved permissions come back with the account.
                        <PermissionsLater name={name} />
                    ) : (
                        <IntegrationPermissions
                            target={integrationTarget}
                            appName={name}
                            permissions={entry.permissions}
                            onChange={(next) => setIntegrationPermissions(integrationTarget, next)}
                            onChangeTool={(toolKey, permission) =>
                                setIntegrationToolPermission(integrationTarget, toolKey, permission)
                            }
                            disabled={writer.readOnly}
                        />
                    )}
                </>
            ) : (
                <Banner
                    tone="info"
                    actions={
                        convert && [
                            {
                                label: t("entityUi.integrationViews.oldFormatConvert"),
                                onSelect: convert,
                            },
                        ]
                    }
                >
                    {t("entityUi.integrationViews.oldFormatFix")}
                </Banner>
            )}
            {removeDialog}
        </PaneBody>
    )
}

/**
 * The entry's "Account name". Each valid name is written at once, as every part of this view
 * writes; a name that breaks a rule stays in the field with its error and is not written.
 */
function AccountNamePart({
    target,
    appName,
    taken,
    onRename,
    disabled,
}: {
    target: GatewayConnectionTarget
    appName: string
    /** The names of the integration's other accounts. */
    taken: string[]
    onRename: (account: string) => void
    disabled: boolean
}) {
    const t = useT(integrationViewsCatalog)
    const saved = target.account ?? ""
    // The view follows its own renames, so the saved name changes only through this field.
    const [draft, setDraft] = useState(saved)
    const problem = accountNameProblem(draft, taken)
    return (
        <AccountNameField
            value={draft}
            appName={appName}
            suggestion={saved}
            problem={problem}
            help={t("entityUi.integrationViews.accountNameViewHelp")}
            disabled={disabled}
            onChange={(next) => {
                setDraft(next)
                if (next === saved || accountNameProblem(next, taken)) return
                onRename(next)
            }}
        />
    )
}

export default IntegrationViewBody
