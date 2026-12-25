/** Whose account an integration runs under: each person's own, or one of the project. */
import {useMemo, useRef, useState} from "react"

import {USER_ACCOUNT_SOURCE, userItemKey} from "@agenta/entities/accountChoice"
import {
    usePersonalToolConnections,
    useToolConnectionsQuery,
    useToolIntegrationDetail,
} from "@agenta/entities/gatewayTool"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import accountSwitchCatalog from "@agenta/i18n/catalogs/entityUi.accountSwitch"
import {ListGroup, ListRow, LoadErrorRow, ScopeSwitch} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {Field, SkeletonBlock} from "@agenta/ui/ui"
import {UserIcon, UsersThreeIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {personalConnectionsFor} from "../../../../accounts/personalAccounts"
import {useAccountChoice} from "../../../../accounts/useAccountChoice"
import {useItemAccount, type ItemAccountContext} from "../../../../accounts/useItemAccount"
import type {
    GatewayConnectionSource,
    GatewayConnectionTarget,
    ParsedGatewayConnection,
} from "../../toolUtils"

import {AccountSelect} from "./AccountSelect"
import {
    defaultAccountOf,
    projectAccountFor,
    sharedAccountOptions,
    showAccountSwitch,
    USE_MY_DEFAULT,
    yourAccountValue,
} from "./integrationAccountSwitch"
import {NoPersonBanner} from "./NoPersonBanner"

export interface IntegrationAccountBlockProps {
    target: GatewayConnectionTarget
    entry: ParsedGatewayConnection
    context: ItemAccountContext
    onChange: (source: GatewayConnectionSource) => void
    /**
     * The integration's other entries. Their connections are not offered, and while one of them
     * is per-person this entry cannot become per-person too.
     */
    siblings?: readonly ParsedGatewayConnection[]
    /** Opens the connect view for this app, for the viewer or for the project. */
    onConnect: (owner: "user" | "project") => void
    disabled?: boolean
}

export function IntegrationAccountBlock({
    target,
    entry,
    context,
    onChange,
    onConnect,
    disabled = false,
    siblings = [],
}: IntegrationAccountBlockProps) {
    const t = useT(accountSwitchCatalog, accountsCatalog)
    const {integration} = useToolIntegrationDetail(target.integration)
    const name = integration?.name || target.integration
    const {connections, isLoading, failed, retrying, refetch} = useToolConnectionsQuery()
    const access = useAtomValue(personalAccountsAccessAtom)
    const perPerson = entry.accountSource === USER_ACCOUNT_SOURCE

    const shared = useMemo(
        () =>
            sharedAccountOptions(
                connections.filter(
                    (connection) =>
                        connection.provider_key === target.provider &&
                        connection.integration_key === target.integration,
                ),
                entry,
                siblings.map((sibling) => sibling.connection).filter(Boolean),
            ),
        [connections, target.provider, target.integration, entry, siblings],
    )
    // "Only me" drops the project's account from the saved entry; this brings it back.
    const lastProjectAccount = useRef(entry.connection)
    if (!perPerson && entry.connection) lastProjectAccount.current = entry.connection
    // Project is picked and has no account yet: the saved entry refuses that, so it waits here.
    const [projectPicked, setProjectPicked] = useState(false)
    const scope = perPerson && !projectPicked ? "me" : "project"

    const pickScope = (next: "me" | "project") => {
        if (next === "me") {
            setProjectPicked(false)
            if (!perPerson) onChange({accountSource: USER_ACCOUNT_SOURCE})
            return
        }
        const slug = projectAccountFor(lastProjectAccount.current, shared)
        if (slug) onChange({accountSource: "agent", slug})
        else setProjectPicked(true)
    }

    // An integration holds at most one per-person entry.
    const personalTaken = siblings.some((sibling) => sibling.accountSource === USER_ACCOUNT_SOURCE)
    const savedAccount = perPerson ? "" : entry.connection

    return (
        <>
            {showAccountSwitch(access, entry) && !(personalTaken && !perPerson) ? (
                <ScopeSwitch
                    value={scope}
                    levels={["me", "project"]}
                    onChange={pickScope}
                    help={t("entityUi.accountSwitch.chooseWhose", {name})}
                    notes={{
                        me: t("entityUi.accountSwitch.eachPersonsOwnNote", {name}),
                        project: t("entityUi.accountSwitch.oneSharedNote"),
                    }}
                    disabled={disabled}
                />
            ) : null}
            {scope === "me" ? (
                <>
                    <NoPersonBanner context={context} />
                    {access === "on" ? (
                        // The viewer's own accounts, not the agent: no edit right needed.
                        <YourAccount
                            target={target}
                            name={name}
                            context={context}
                            onConnect={() => onConnect("user")}
                        />
                    ) : null}
                </>
            ) : failed ? (
                <FailedAccount
                    label={t("entityUi.accountSwitch.sharedAccount")}
                    help={t("entityUi.accountSwitch.sharedAccountNote")}
                    onRetry={() => void refetch()}
                    retrying={retrying}
                />
            ) : isLoading ? (
                <PendingAccount
                    label={t("entityUi.accountSwitch.sharedAccount")}
                    help={t("entityUi.accountSwitch.sharedAccountNote")}
                />
            ) : shared.length === 0 ? (
                <MissingAccount
                    label={t("entityUi.accountSwitch.sharedAccount")}
                    help={t("entityUi.accountSwitch.sharedAccountNote")}
                    text={t("entityUi.accountSwitch.noSharedAccountYet")}
                    appName={name}
                    onConnect={disabled ? undefined : () => onConnect("project")}
                />
            ) : (
                <Field
                    label={t("entityUi.accountSwitch.sharedAccount")}
                    tooltip={t("entityUi.accountSwitch.sharedAccountNote")}
                >
                    <AccountSelect
                        icon={<UsersThreeIcon />}
                        value={savedAccount}
                        options={shared.map((option) => ({
                            value: option.slug,
                            label: option.name,
                            meta: option.gone
                                ? t("entityUi.accountSwitch.notInProject")
                                : undefined,
                            warning: option.gone,
                        }))}
                        onChange={(slug) => onChange({accountSource: "agent", slug})}
                        onConnect={() => onConnect("project")}
                        connectLabel={t("entityUi.accounts.connectAnother", {name})}
                        fixed={shared.length === 1 && shared[0].slug === savedAccount}
                        disabled={disabled}
                    />
                </Field>
            )}
        </>
    )
}

/** The account select while the accounts load. */
const PendingAccount = ({label, help}: {label: string; help: string}) => (
    <Field label={label} tooltip={help}>
        <SkeletonBlock shape="soft" className="h-control in-data-[part-size=phone]:h-11" />
    </Field>
)

/** In the place of the account select when the accounts did not load. */
function FailedAccount({
    label,
    help,
    onRetry,
    retrying,
}: {
    label: string
    help: string
    onRetry: () => void
    retrying: boolean
}) {
    const t = useT(accountSwitchCatalog)
    return (
        <Field label={label} tooltip={help}>
            <ListGroup aria-label={label}>
                <LoadErrorRow
                    text={t("entityUi.accountSwitch.accountsUnavailable")}
                    onRetry={onRetry}
                    retrying={retrying}
                />
            </ListGroup>
        </Field>
    )
}

/** In the place of the account select while there is no account to pick. */
function MissingAccount({
    label,
    help,
    text,
    appName,
    onConnect,
}: {
    label: string
    help: string
    text: string
    appName: string
    onConnect?: () => void
}) {
    const t = useT(accountSwitchCatalog)
    return (
        <Field label={label} tooltip={help}>
            <ListGroup aria-label={label}>
                <ListRow
                    title={text}
                    end={
                        onConnect && {
                            kind: "action",
                            label: t("entityUi.accountSwitch.connectApp", {name: appName}),
                            onSelect: onConnect,
                        }
                    }
                />
            </ListGroup>
        </Field>
    )
}

/** The account that the viewer's own runs use. */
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
    const t = useT(accountSwitchCatalog, accountsCatalog, commonCatalog)
    const toast = usePaneToast()
    const itemKey = userItemKey("app_connection", target.integration)
    const {workflowId, account, ...accountRead} = useItemAccount(context, itemKey)
    const {connections: personal, ...ownRead} = usePersonalToolConnections()
    const choice = useAccountChoice(workflowId, itemKey)
    const yours = useMemo(() => personalConnectionsFor(personal, target), [personal, target])
    const label = t("entityUi.accountSwitch.yourAccount")
    const help = t("entityUi.accountSwitch.yourAccountNote", {name})

    const failedReads = [ownRead, accountRead].filter((read) => read.failed)
    if (failedReads.length > 0)
        return (
            <FailedAccount
                label={label}
                help={help}
                onRetry={() => failedReads.forEach((read) => void read.refetch())}
                retrying={failedReads.some((read) => read.retrying)}
            />
        )
    if (personal === null || accountRead.loading)
        return <PendingAccount label={label} help={help} />
    if (yours.length === 0)
        return (
            <MissingAccount
                label={label}
                help={help}
                text={t("entityUi.accountSwitch.noAccountYet")}
                appName={name}
                onConnect={onConnect}
            />
        )

    const pick = async (value: string) => {
        if (value === yourAccountValue(account)) return
        const saved =
            value === USE_MY_DEFAULT
                ? await choice.clear()
                : await choice.choose({gatewayConnectionId: value})
        if (saved === false)
            toast.show({
                id: `account-${itemKey}`,
                kind: "error",
                text: t("entityUi.accounts.notSaved"),
                action: {label: t("common.retry"), onSelect: () => void pick(value)},
            })
    }
    const fallback = defaultAccountOf(yours, account)
    return (
        <Field label={label} tooltip={help}>
            <AccountSelect
                icon={<UserIcon />}
                value={yourAccountValue(account)}
                options={[
                    {
                        value: USE_MY_DEFAULT,
                        label: t("entityUi.accountSwitch.useMyDefault"),
                        meta: fallback?.name || fallback?.slug || undefined,
                    },
                    ...yours.flatMap((connection) =>
                        connection.id
                            ? [
                                  {
                                      value: connection.id,
                                      label: connection.name || connection.slug || "",
                                  },
                              ]
                            : [],
                    ),
                ]}
                onChange={(value) => void pick(value)}
                onConnect={onConnect}
                connectLabel={t("entityUi.accounts.connectAnother", {name})}
                saving={choice.busy}
            />
        </Field>
    )
}
