/** The "Owner" part of an integration view (F10): whose account the agent uses, Personal or Project. */
import {useMemo, type ReactNode} from "react"

import {USER_ACCOUNT_SOURCE, userItemKey} from "@agenta/entities/accountChoice"
import {
    isConnectionActive,
    isConnectionValid,
    usePersonalToolConnections,
    useToolConnectionsQuery,
    useToolIntegrationDetail,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import accountSwitchCatalog from "@agenta/i18n/catalogs/entityUi.accountSwitch"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {ChoiceSwitch} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {Plus, User, UsersThree, Warning} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useOwnerWord} from "../../../../accounts/OwnerField"
import {personalConnectionsFor} from "../../../../accounts/personalAccounts"
import {useAccountChoice} from "../../../../accounts/useAccountChoice"
import {
    useItemAccount,
    useItemWorkflowId,
    type ItemAccountContext,
} from "../../../../accounts/useItemAccount"
import type {
    GatewayConnectionSource,
    GatewayConnectionTarget,
    ParsedGatewayConnection,
} from "../../toolUtils"

import {AccountSelect, CONNECT_ANOTHER} from "./AccountSelect"
import {EmptyAccountBox} from "./EmptyAccountBox"
import {FieldHeading} from "./FieldHeading"
import {
    accountSourcePick,
    defaultAccountOf,
    sharedAccountOptions,
    showAccountSwitch,
    USE_MY_DEFAULT,
    yourAccountValue,
} from "./integrationAccountSwitch"
import {useRunsWithoutPerson} from "./useRunsWithoutPerson"

export interface IntegrationAccountBlockProps {
    target: GatewayConnectionTarget
    entry: ParsedGatewayConnection
    context: ItemAccountContext
    onChange: (source: GatewayConnectionSource) => void
    /**
     * The integration's other entries (its other accounts). Their connections are not offered,
     * and while one of them is per-person this entry cannot become per-person too.
     */
    siblings?: readonly ParsedGatewayConnection[]
    /** Opens the connect view for this app: `"user"` for the viewer's own, `"project"` shared. */
    onConnect: (owner: "user" | "project") => void
    disabled?: boolean
}

export function IntegrationAccountBlock({
    target,
    entry,
    context,
    onChange,
    onConnect,
    disabled,
    siblings = [],
}: IntegrationAccountBlockProps) {
    const t = useT(accountSwitchCatalog, accountsCatalog, needsSetupCatalog)
    // The Settings Owner words, so "whose account" reads the same everywhere.
    const ownerWord = useOwnerWord()
    const {integration} = useToolIntegrationDetail(target.integration)
    const name = integration?.name || target.integration
    const {connections, isLoading, error} = useToolConnectionsQuery()
    const access = useAtomValue(personalAccountsAccessAtom)
    const eachPerson = entry.accountSource === USER_ACCOUNT_SOURCE

    const projectConnections = useMemo(
        () =>
            connections.filter(
                (connection) =>
                    connection.provider_key === target.provider &&
                    connection.integration_key === target.integration,
            ),
        [connections, target.integration, target.provider],
    )
    const usedBySiblings = useMemo(
        () => siblings.map((sibling) => sibling.connection).filter(Boolean),
        [siblings],
    )
    // The saved account is not in this project, or it is turned off (it cannot be turned on
    // again). It is not something to pick, so the select shows no value and the ways to replace it.
    const gone =
        Boolean(entry.connection) &&
        !isLoading &&
        !error &&
        !projectConnections.some(
            (connection) => connection.slug === entry.connection && isConnectionActive(connection),
        )
    const current = useMemo(() => (gone ? {...entry, connection: ""} : entry), [gone, entry])
    const shared = useMemo(
        () =>
            sharedAccountOptions(
                // An account that cannot run is offered only while it is the saved one.
                projectConnections.filter(
                    (connection) =>
                        isConnectionActive(connection) &&
                        (isConnectionValid(connection) || connection.slug === entry.connection),
                ),
                current,
                usedBySiblings,
            ),
        [projectConnections, entry.connection, current, usedBySiblings],
    )
    // An integration holds at most one per-person entry.
    const personalTaken = siblings.some((sibling) => sibling.accountSource === USER_ACCOUNT_SOURCE)

    // One project account, already the agent's: nothing to pick, so the picker stays hidden.
    const onlySharedPicked = shared.length === 1 && shared[0].slug === entry.connection

    const pickSource = (next: string) => {
        const pick = accountSourcePick(next, current, shared)
        if ("write" in pick) onChange(pick.write)
        else onConnect(pick.connect)
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <FieldHeading
                    label={t("entityUi.accounts.owner")}
                    note={t("entityUi.accountSwitch.chooseWhose", {name})}
                />
                {showAccountSwitch(access, entry) && !(personalTaken && !eachPerson) ? (
                    <ChoiceSwitch
                        value={eachPerson ? USER_ACCOUNT_SOURCE : "agent"}
                        choices={[
                            {
                                value: USER_ACCOUNT_SOURCE,
                                label: ownerWord("user"),
                                note: t("entityUi.accountSwitch.eachPersonsOwnNote", {name}),
                            },
                            {
                                value: "agent",
                                label: ownerWord("project"),
                                note: t("entityUi.accountSwitch.oneSharedNote"),
                            },
                        ]}
                        onChange={pickSource}
                        aria-label={t("entityUi.accounts.owner")}
                        disabled={disabled}
                    />
                ) : null}
                {eachPerson ? <NoPersonWarning context={context} /> : null}
            </div>

            {eachPerson ? (
                // Only the viewer's own accounts, which exist only while personal accounts are on.
                access === "on" ? (
                    <YourAccount
                        target={target}
                        name={name}
                        context={context}
                        // The viewer's own accounts, not the agent: no edit right needed.
                        onConnect={() => onConnect("user")}
                    />
                ) : null
            ) : onlySharedPicked ? null : (
                // Picking only matters with two or more project accounts, or none yet.
                <div className="flex flex-col gap-2">
                    <FieldHeading
                        label={t("entityUi.accountSwitch.sharedAccount")}
                        note={t("entityUi.accountSwitch.sharedAccountNote")}
                    />
                    {shared.length === 0 ? (
                        <EmptyAccountBox
                            text={t("entityUi.accountSwitch.noSharedAccountYet")}
                            icon={<UsersThree />}
                        >
                            {disabled ? null : (
                                <Button size="compact" onClick={() => onConnect("project")}>
                                    {t("entityUi.accountSwitch.connectApp", {name})}
                                </Button>
                            )}
                        </EmptyAccountBox>
                    ) : (
                        <AccountSelect
                            value={current.connection}
                            placeholder={t("entityUi.needsSetup.chooseAccount")}
                            options={shared.map((option) => ({
                                value: option.slug,
                                label: option.name,
                            }))}
                            connectLabel={t("entityUi.accountSwitch.connectAnotherShared")}
                            onChange={(slug) =>
                                slug === CONNECT_ANOTHER
                                    ? onConnect("project")
                                    : onChange({accountSource: "agent", slug})
                            }
                            aria-label={t("entityUi.accountSwitch.sharedAccount")}
                            disabled={disabled}
                            icon={<UsersThree size={14} />}
                        />
                    )}
                    {gone && shared.length > 0 && !disabled ? (
                        // Seen without opening the select: the project may not have the right one.
                        <Button
                            size="compact"
                            variant="outline"
                            className="self-start"
                            onClick={() => onConnect("project")}
                        >
                            <Plus data-icon="inline-start" />
                            {t("entityUi.accountSwitch.connectAnotherShared")}
                        </Button>
                    ) : null}
                </div>
            )}
        </div>
    )
}

/** Shown when the agent has runs without a person: a channel, or an automation saved by an API key. */
function NoPersonWarning({context}: {context: ItemAccountContext}) {
    const t = useT(accountSwitchCatalog)
    if (!useRunsWithoutPerson(useItemWorkflowId(context))) return null
    return (
        <div className="flex items-start gap-2 rounded-lg border border-solid border-warning/30 bg-warning/10 px-3 py-2 text-meta leading-4 text-foreground">
            <Warning size={14} className="mt-px shrink-0 text-warning" />
            <span>{t("entityUi.accountSwitch.noPersonWarning")}</span>
        </div>
    )
}

/** "Your account": the viewer's own accounts of the app, or "No account yet" and a connect. */
function YourAccount({
    target,
    name,
    context,
    onConnect,
}: {
    target: GatewayConnectionTarget
    name: string
    context: ItemAccountContext
    onConnect: () => void
}) {
    const t = useT(accountSwitchCatalog, accountsCatalog)
    const itemKey = userItemKey("app_connection", target.integration)
    const {workflowId, account, loading, failed} = useItemAccount(context, itemKey)
    const {connections: personal} = usePersonalToolConnections()
    const choice = useAccountChoice(workflowId, itemKey)
    const yours = useMemo<ToolConnection[]>(
        () => personalConnectionsFor(personal, target),
        [personal, target],
    )

    let body: ReactNode
    if (yours.length === 0) {
        // Canvas F10 f3: a dashed box with the dark connect button.
        body = (
            <EmptyAccountBox text={t("entityUi.accountSwitch.noAccountYet")}>
                <Button size="compact" onClick={onConnect}>
                    {t("entityUi.accountSwitch.connectApp", {name})}
                </Button>
            </EmptyAccountBox>
        )
    } else {
        const fallback = defaultAccountOf(yours, account)
        const pick = async (value: string) => {
            if (value === CONNECT_ANOTHER) return onConnect()
            if (value === yourAccountValue(account)) return
            if (value === USE_MY_DEFAULT) await choice.clear()
            else await choice.choose({gatewayConnectionId: value})
        }
        body = (
            <AccountSelect
                // Unknown until the read answers: show no value rather than a guess.
                value={loading || failed ? "" : yourAccountValue(account)}
                options={[
                    {
                        value: USE_MY_DEFAULT,
                        label: t("entityUi.accountSwitch.useMyDefault"),
                        meta: fallback ? fallback.name || fallback.slug || "" : undefined,
                    },
                    ...yours
                        .filter((connection) => connection.id)
                        .map((connection) => ({
                            value: connection.id as string,
                            label: connection.name || connection.slug || "",
                        })),
                ]}
                connectLabel={t("entityUi.accounts.connectAnother", {name})}
                icon={<User size={14} />}
                onChange={(value) => void pick(value)}
                aria-label={t("entityUi.accountSwitch.yourAccount")}
                disabled={choice.busy || loading || failed}
            />
        )
    }

    return (
        <div className="flex flex-col gap-2">
            <FieldHeading
                label={t("entityUi.accountSwitch.yourAccount")}
                note={t("entityUi.accountSwitch.yourAccountNote", {name})}
            />
            {body}
            {choice.failed ? (
                <span className="text-meta text-destructive">
                    {t("entityUi.accounts.choiceFailed")}
                </span>
            ) : null}
        </div>
    )
}
