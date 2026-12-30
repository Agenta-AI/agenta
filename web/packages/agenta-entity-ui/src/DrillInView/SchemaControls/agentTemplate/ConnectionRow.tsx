/** One connection of the "Add integration" list: add it, or name it as another account in place. */
import {useMemo, useState} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {connectionDisplayName} from "@agenta/shared/utils"
import {IconTile, ListRow, ScopeChip, type RowBadge} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {MinusCircleIcon, PlusIcon} from "@phosphor-icons/react"

import {ProviderLogo} from "../sectionGroups"
import {accountNameProblem, secondAccountNames, type IntegrationRow} from "../toolUtils"

import {AccountNameField} from "./accounts/AccountNameField"
import type {IntegrationCatalogAdding} from "./IntegrationCatalog"
import {attentionOf, rowUsingConnection, type ConnectedEntry} from "./integrationCatalogEntries"
import type {ConnectionVerbs} from "./useConnectionVerbs"

export const AppMark = ({logo}: {logo?: string | null}) => (
    <IconTile>
        <ProviderLogo logo={logo ?? null} size={16} />
    </IconTile>
)

export interface ConnectionRowProps {
    entry: ConnectedEntry
    /** The agent's rows of this app, one per account; empty when it holds none. */
    rows: readonly IntegrationRow[]
    /** Absent where nothing is added to an agent: the row only lists the connection. */
    adding?: IntegrationCatalogAdding
    /** The name of a project connection, for the name an existing account gets. */
    connectionNameOf: (slug: string) => string | undefined
    verbs: ConnectionVerbs
}

export function ConnectionRow({entry, rows, adding, connectionNameOf, verbs}: ConnectionRowProps) {
    const t = useT(integrationDrawerCatalog)
    const {integration} = useToolIntegrationDetail(entry.integrationKey)
    const [naming, setNaming] = useState(false)
    const {connection, provider, integrationKey} = entry
    const appName = integration?.name || integrationKey
    const label = connectionDisplayName(connection, appName)
    const slug = connection.slug ?? ""
    const attention = attentionOf(connection)
    const usedBy = rowUsingConnection(rows, slug)
    // Only old-format entries: a new entry would give the app two sets of tools.
    const legacy = rows.length > 0 && !rows.some((row) => row.entry)
    const canAdd = adding && !usedBy && !legacy && !attention
    const onAdd = !canAdd
        ? undefined
        : rows.length > 0
          ? () => setNaming(true)
          : () => adding.onAddIntegration({provider, integration: integrationKey}, slug)

    const badge: RowBadge | undefined = attention
        ? {
              kind: "status",
              tone: "warning",
              label: t(
                  attention === "inactive"
                      ? "entityUi.integrationDrawer.inactive"
                      : "entityUi.integrationDrawer.pending",
              ),
          }
        : usedBy && legacy
          ? {
                kind: "status",
                tone: "default",
                label: t("entityUi.integrationDrawer.oldFormat"),
                tooltip: t("entityUi.integrationDrawer.alreadyAddedOldFormat"),
            }
          : undefined
    return (
        <ListRow
            mark={<AppMark logo={integration?.logo} />}
            title={label}
            titleChip={<ScopeChip value="project" />}
            tooltip={label === appName ? undefined : appName}
            selected={naming}
            end={badge && {kind: "badge", badge}}
            actions={
                onAdd && rows.length > 0
                    ? [
                          {
                              key: "add",
                              label: t("entityUi.integrationDrawer.addAsAnotherAccount"),
                              icon: <PlusIcon />,
                              onSelect: onAdd,
                          },
                      ]
                    : []
            }
            menu={verbs.menu(connection, label, {
                onRemoveFromAgent:
                    usedBy && adding ? () => adding.onRemoveIntegration(usedBy, label) : undefined,
            })}
            {...(attention === "pending"
                ? {onOpen: () => verbs.finish(connection, appName)}
                : onAdd
                  ? {onPick: onAdd}
                  : {})}
            expand={{
                open: naming,
                children: adding ? (
                    <NameAccountForm
                        rows={rows}
                        connection={{slug, name: label}}
                        appName={appName}
                        connectionNameOf={connectionNameOf}
                        onCancel={() => setNaming(false)}
                        onAdd={(account, existingAccount) => {
                            setNaming(false)
                            // The connection can become used while the form is open.
                            if (usedBy) return
                            adding.onAddAccount(
                                {provider, integration: integrationKey, account},
                                slug,
                                existingAccount,
                            )
                        }}
                    />
                ) : null,
            }}
        />
    )
}

/** Names the connection as another account of an app the agent has already. */
function NameAccountForm({
    rows,
    connection,
    appName,
    connectionNameOf,
    onAdd,
    onCancel,
}: {
    rows: readonly IntegrationRow[]
    connection: {slug: string; name: string}
    appName: string
    connectionNameOf: (slug: string) => string | undefined
    onAdd: (account: string, existingAccount?: string) => void
    onCancel: () => void
}) {
    const t = useT(integrationDrawerCatalog, integrationViewsCatalog, commonCatalog)
    const {slug, name} = connection
    const {account: suggestion, existingAccount} = useMemo(
        () => secondAccountNames(rows, connectionNameOf, {slug, name}),
        [rows, connectionNameOf, slug, name],
    )
    const [draft, setDraft] = useState(suggestion)
    const taken = [
        ...rows.flatMap((row) => (row.account ? [row.account] : [])),
        ...(existingAccount ? [existingAccount] : []),
    ]
    const problem = accountNameProblem(draft, taken)
    const submit = () => {
        if (!problem) onAdd(draft, existingAccount)
    }
    const existing = rows.find(
        (row) => row.entry && !row.account && row.entry.accountSource !== "user",
    )?.entry
    const existingName = existing && connectionNameOf(existing.connection)
    return (
        <div className="m-2 flex flex-col gap-2 rounded-md bg-muted p-3">
            <AccountNameField
                autoFocus
                value={draft}
                onChange={setDraft}
                onEnter={submit}
                problem={problem}
                appName={appName}
                suggestion={suggestion}
                help={t("entityUi.integrationViews.accountNameAddHelp")}
                note={
                    existingName && existingAccount
                        ? t("entityUi.integrationViews.accountNameExistingGets", {
                              connection: existingName,
                              account: existingAccount,
                          })
                        : undefined
                }
            />
            <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={onCancel}>
                    {t("common.cancel")}
                </Button>
                <Button size="sm" onClick={submit}>
                    {t("entityUi.integrationDrawer.addAccount")}
                </Button>
            </div>
        </div>
    )
}

/** An app as each person's own account: on the agent already, or offered as another account. */
export function PersonalAccountRow({
    provider,
    integrationKey,
    rows,
    adding,
    connectionNameOf,
}: Omit<ConnectedEntry, "connection"> &
    Pick<ConnectionRowProps, "rows" | "connectionNameOf"> & {adding: IntegrationCatalogAdding}) {
    const t = useT(integrationDrawerCatalog, integrationViewsCatalog)
    const {integration} = useToolIntegrationDetail(integrationKey)
    const name = integration?.name || integrationKey
    const added = rows.find((row) => row.entry?.accountSource === "user")
    const add = () =>
        adding.onAddPersonalIntegration(
            {provider, integration: integrationKey},
            secondAccountNames(rows, connectionNameOf, null).existingAccount,
        )
    return (
        <ListRow
            mark={<AppMark logo={integration?.logo} />}
            title={name}
            titleChip={<ScopeChip value="me" />}
            {...(added
                ? {
                      menu: {
                          label: t("entityUi.integrationDrawer.connectionActions"),
                          items: [
                              {
                                  key: "remove",
                                  label: t("entityUi.integrationViews.removeFromAgent"),
                                  icon: <MinusCircleIcon />,
                                  tone: "destructive",
                                  onSelect: () => adding.onRemoveIntegration(added, name),
                              },
                          ],
                      },
                  }
                : {
                      onPick: add,
                      actions: [
                          {
                              key: "add",
                              label: t("entityUi.integrationDrawer.addAsAnotherAccount"),
                              icon: <PlusIcon />,
                              onSelect: add,
                          },
                      ],
                  })}
        />
    )
}
