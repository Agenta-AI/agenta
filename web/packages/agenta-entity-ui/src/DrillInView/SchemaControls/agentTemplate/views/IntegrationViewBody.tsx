import {useCallback, useMemo, useRef, useState} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {
    usePersonalToolConnections,
    useToolConnectionsQuery,
    useToolIntegrationDetail,
} from "@agenta/entities/gatewayTool"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {agentRequirementsAtomFamily, requirementForItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {Button} from "@agenta/ui/ui"
import {useSetViewParams, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {ArrowClockwise} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {personalConnectionsFor} from "../../../../accounts/personalAccounts"
import {useRefreshToolConnection} from "../../../../gatewayTool/hooks/useRefreshToolConnection"
import {
    accountNameProblem,
    findIntegrationRow,
    integrationRowConnection,
    integrationRowLabel,
    integrationRowsOf,
    setGatewayConnectionSource,
    type GatewayConnectionTarget,
} from "../../toolUtils"
import {AccountNameField} from "../accounts/AccountNameField"
import {IntegrationAccountBlock} from "../accounts/IntegrationAccountBlock"
import {
    IntegrationDrawerBody,
    IntegrationTitle,
    UnmigratedNotice,
} from "../IntegrationPermissionList"
import {integrationItemRef, integrationTargetOf, removeIntegrationByRef} from "../itemKinds/tool"
import {needsReplacement} from "../needsSetup"
import {needsSetupAskText, needsSetupLabel, needsSetupReasonText} from "../needsSetupText"
import {SetupNotice} from "../SetupNotice"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useAgentTools} from "../useAgentTools"

import {PART_BODY_CLASS} from "./AdvancedPartHeader"
import {integrationConnectView} from "./integrationConnectView"
import type {IntegrationViewParams} from "./integrationView"
import {RemovedItemState} from "./RemovedItemState"
import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"
import {RemoveFromAgentFooter} from "./RemoveFromAgentFooter"

const noCreate = () => undefined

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
    } = useAgentTools({config: writer.agent, onChange, openCreate: noCreate})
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
    const [confirming, setConfirming] = useState(false)
    const access = useAtomValue(personalAccountsAccessAtom)
    const {connections: personal} = usePersonalToolConnections()
    const {connections: projectConnections} = useToolConnectionsQuery()
    const refresh = useRefreshToolConnection()
    // The server's needs-setup check, read as the section row reads it, so both say one state.
    const requirements = useAtomValue(agentRequirementsAtomFamily(writer.revisionId))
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

    if (!integrationTarget || !row) {
        return (
            <RemovedItemState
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
    // Until the check answers (or for a revision it has not checked), the title reads the
    // connection's own status, as before.
    const setup = needsReplacement(requirement) ? requirement : undefined
    const attention = !requirements
        ? undefined
        : !requirement
          ? null
          : setup
            ? needsSetupLabel()
            : (needsSetupReasonText(requirement.reason) ?? needsSetupLabel())
    const savedConnection = projectConnections.find(
        (connection) =>
            connection.provider_key === integrationTarget.provider &&
            connection.integration_key === integrationTarget.integration &&
            connection.slug === connectionSlug,
    )
    const reconnect =
        requirement?.reason === "needs_sign_in" && savedConnection && !writer.readOnly
            ? () => void refresh(savedConnection)
            : undefined
    const eachPerson = row.entry?.accountSource === USER_ACCOUNT_SOURCE
    const notConnected =
        eachPerson &&
        access === "on" &&
        personalConnectionsFor(personal, integrationTarget).length === 0
    const remove = () => {
        setConfirming(false)
        writer.update((agent) => ({
            ...agent,
            tools: removeIntegrationByRef(
                Array.isArray(agent.tools) ? (agent.tools as unknown[]) : [],
                item,
            ),
        }))
        void nav.back()
    }

    const accountPart = row.entry ? (
        // "Account name" above Owner, once the integration has several
        // entries or this one already names an account.
        <div className="flex flex-col gap-4">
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
                entry={row.entry}
                context={accountContext}
                onChange={(source) => setIntegrationSource(integrationTarget, source)}
                siblings={siblings}
                onConnect={connect}
                disabled={writer.readOnly}
            />
        </div>
    ) : undefined

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-4 pt-4">
                <IntegrationTitle
                    target={integrationTarget}
                    connectionSlug={eachPerson ? "" : connectionSlug}
                    notConnected={notConnected}
                    attention={attention}
                />
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
                {setup && row.entry?.permissions ? (
                    // Nothing can run yet, so the view is the fix alone: the saved permissions
                    // are kept and come back with the account.
                    <div
                        className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ${PART_BODY_CLASS}`}
                    >
                        <SetupNotice
                            title={t(
                                setup.reason === "turned_off"
                                    ? "entityUi.needsSetup.appOffTitle"
                                    : "entityUi.needsSetup.appMissingTitle",
                                {name},
                            )}
                            body={t(
                                setup.reason === "turned_off"
                                    ? "entityUi.needsSetup.appOffBody"
                                    : "entityUi.needsSetup.appMissingBody",
                                {name},
                            )}
                            ask={needsSetupAskText(setup.fix?.ask?.role)}
                        />
                        {accountPart}
                        <div className="flex flex-col gap-1">
                            <span className="text-label font-semibold leading-5 text-foreground">
                                {t("entityUi.needsSetup.permissionsLater")}
                            </span>
                            <span className="text-meta leading-[18px] text-muted-foreground">
                                {t("entityUi.needsSetup.permissionsLaterNote", {name})}
                            </span>
                        </div>
                    </div>
                ) : row.entry?.permissions ? (
                    <IntegrationDrawerBody
                        target={integrationTarget}
                        connectionSlug={connectionSlug}
                        permissions={row.entry.permissions}
                        onChangePermissions={(next) =>
                            setIntegrationPermissions(integrationTarget, next)
                        }
                        onChangeToolPermission={(toolKey, permission) =>
                            setIntegrationToolPermission(integrationTarget, toolKey, permission)
                        }
                        disabled={writer.readOnly}
                        banner={
                            requirement?.reason === "needs_sign_in" ? (
                                <SetupNotice
                                    title={t("entityUi.needsSetup.appSignInTitle", {name})}
                                    body={t("entityUi.needsSetup.appSignInBody", {name})}
                                    ask={needsSetupAskText(requirement.fix?.ask?.role)}
                                    action={
                                        reconnect ? (
                                            <Button size="compact" onClick={reconnect}>
                                                <ArrowClockwise data-icon="inline-start" />
                                                {t("entityUi.needsSetup.actionReconnect")}
                                            </Button>
                                        ) : null
                                    }
                                />
                            ) : undefined
                        }
                        account={accountPart}
                    />
                ) : (
                    <UnmigratedNotice target={integrationTarget} />
                )}
            </div>
            {writer.readOnly ? null : <RemoveFromAgentFooter onClick={() => setConfirming(true)} />}
            <RemoveFromAgentDialog
                open={confirming}
                name={integrationRowLabel(name, integrationTarget.account)}
                body={
                    eachPerson
                        ? t("entityUi.integrationViews.accountsStay")
                        : t("entityUi.integrationViews.connectionStays")
                }
                onConfirm={remove}
                onCancel={() => setConfirming(false)}
            />
        </div>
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
    disabled?: boolean
}) {
    const t = useT(integrationViewsCatalog)
    const saved = target.account ?? ""
    // The view follows its own renames, so the saved name changes only through this field.
    const [draft, setDraft] = useState(saved)
    const problem = accountNameProblem(draft, taken)
    return (
        <AccountNameField
            variant="view"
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
