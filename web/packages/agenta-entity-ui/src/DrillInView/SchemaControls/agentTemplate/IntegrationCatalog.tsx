/**
 * "Add integration": the connections the agent uses, the project's other connections, then all
 * apps. A click on a connected app adds it; Connect opens the host's connect view, and the new
 * connection is added once it is valid. Without `adding` the list only browses and connects.
 */
import {useCallback, useEffect, useMemo, useState} from "react"

import {projectPermissionDeniedAtomFamily} from "@agenta/entities/access"
import {isConnectionValid} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import {connectionDisplayName} from "@agenta/shared/utils"
import {
    Banner,
    EmptyBlock,
    GroupLabel,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    ListRowSkeleton,
    LoadErrorRow,
    SearchInput,
} from "@agenta/ui/composed"
import {ScrollSentinel} from "@agenta/ui/layout"
import {PaneBody} from "@agenta/ui/pane"
import {MagnifyingGlassIcon, PlusIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {CreatedConnection} from "../../../gatewayTool/components/ConnectForm"
import {secondAccountNames, type GatewayConnectionTarget, type IntegrationRow} from "../toolUtils"

import {CategorySelect} from "./CategorySelect"
import {AppMark, ConnectionRow, PersonalAccountRow} from "./ConnectionRow"
import {groupKey, rowUsingConnection, type ConnectedEntry} from "./integrationCatalogEntries"
import type {CategorySelection} from "./integrationCatalogFilters"
import {useConnectionVerbs} from "./useConnectionVerbs"
import {useIntegrationCatalog} from "./useIntegrationCatalog"

/** What the catalog needs to add apps to an agent. */
export interface IntegrationCatalogAdding {
    /** The entries the agent already holds. */
    integrationRows: IntegrationRow[]
    /** Add an integration the agent does not have yet. One write, one entry. */
    onAddIntegration: (target: GatewayConnectionTarget, connectionSlug: string) => void
    /**
     * Add another account of an integration the agent has, named `target.account`. The existing
     * entry that names no account gets `existingAccount`.
     */
    onAddAccount: (
        target: GatewayConnectionTarget & {account: string},
        connectionSlug: string,
        existingAccount?: string,
    ) => void
    /** Add an integration, or another account of one, that uses each person's own sign-in. */
    onAddPersonalIntegration: (target: GatewayConnectionTarget, existingAccount?: string) => void
    /** Personal accounts are on: an app the agent has can also run as each person's own. */
    personalAccounts: boolean
    /** Take an added integration off the agent; the host asks first. */
    onRemoveIntegration: (row: IntegrationRow, name: string) => void
}

export interface IntegrationCatalogProps {
    /** Adds apps to an agent; absent in a place with no agent (chat, playground). */
    adding?: IntegrationCatalogAdding
    /** Opens the connect form of an app; it calls `onCreated` with the connection it made. */
    onConnect: (integrationKey: string, onCreated: (created: CreatedConnection) => void) => void
}

const NO_ROWS: IntegrationRow[] = []

export function IntegrationCatalog({adding, onConnect}: IntegrationCatalogProps) {
    const t = useT(integrationDrawerCatalog, commonCatalog)
    const [query, setQuery] = useState("")
    const [category, setCategory] = useState<CategorySelection | null>(null)
    const catalog = useIntegrationCatalog({query, category})
    const canManage = !useAtomValue(projectPermissionDeniedAtomFamily("edit_tools"))
    const {verbs, dialog} = useConnectionVerbs({canManage})

    const {connections, personalConnections, connected, apps} = catalog
    const rowsByApp = useMemo(() => {
        const byKey = new Map<string, IntegrationRow[]>()
        for (const row of adding?.integrationRows ?? []) {
            const key = groupKey(row.provider, row.integration)
            byKey.set(key, [...(byKey.get(key) ?? []), row])
        }
        return byKey
    }, [adding?.integrationRows])
    const rowsOf = useCallback(
        (provider: string, integration: string) =>
            rowsByApp.get(groupKey(provider, integration)) ?? NO_ROWS,
        [rowsByApp],
    )
    const connectionNameOf = useCallback(
        (slug: string) => {
            const found = connections.find((connection) => connection.slug === slug)
            return found && connectionDisplayName(found)
        },
        [connections],
    )

    // A closed sign-in window is not a sign-in, so the add waits until the connection is valid.
    const [pending, setPending] = useState<(CreatedConnection & {integration: string}) | null>(null)
    useEffect(() => {
        if (!pending || !adding) return
        const {integration, slug, owner} = pending
        const list = owner === "user" ? (personalConnections ?? []) : connections
        const made = list.find((connection) => connection.slug === slug)
        if (!made || !isConnectionValid(made)) return
        setPending(null)
        const provider = made.provider_key ?? "composio"
        const target = {provider, integration}
        const existing = rowsOf(provider, integration)
        // Only old-format entries: a new entry would give the app two sets of tools and block migration.
        if (existing.length > 0 && !existing.some((row) => row.entry)) return
        const names = secondAccountNames(
            existing,
            connectionNameOf,
            owner === "user" ? null : {slug, name: made.name},
        )
        if (owner === "user") adding.onAddPersonalIntegration(target, names.existingAccount)
        else if (existing.length > 0)
            adding.onAddAccount({...target, account: names.account}, slug, names.existingAccount)
        else adding.onAddIntegration(target, slug)
    }, [pending, connections, personalConnections, adding, rowsOf, connectionNameOf])
    const connect = (integration: string) =>
        onConnect(integration, (created) => {
            if (adding) setPending({integration, ...created})
        })

    const inUse = ({provider, integrationKey, connection}: ConnectedEntry) =>
        Boolean(rowUsingConnection(rowsOf(provider, integrationKey), connection.slug ?? ""))
    const agentEntries = adding ? connected.filter(inUse) : []
    const otherEntries = adding ? connected.filter((entry) => !inUse(entry)) : connected
    // An app the agent has in the current format also runs as each person's own account.
    const shownApps = new Set(connected.map((e) => groupKey(e.provider, e.integrationKey)))
    const filtering = query.trim() !== "" || category !== null
    // Until the connections load, only a skeleton shows: these rows would name an app by its slug.
    const {connectionsRead} = catalog
    const connectionsPending = catalog.connectionsLoading || connectionsRead.failed
    const personalApps = (connectionsPending ? [] : [...rowsByApp]).flatMap(([key, rows]) => {
        const [first] = rows
        const has = rows.some((row) => row.entry?.accountSource === "user")
        if (!first || !rows.some((row) => row.entry) || (filtering && !shownApps.has(key)))
            return []
        return has || adding?.personalAccounts
            ? [{key, has, provider: first.provider, integrationKey: first.integration, rows}]
            : []
    })

    const connectionRows = (entries: ConnectedEntry[]) =>
        entries.map((entry) => (
            <ConnectionRow
                key={`${groupKey(entry.provider, entry.integrationKey)}:${entry.connection.slug}`}
                entry={entry}
                rows={rowsOf(entry.provider, entry.integrationKey)}
                adding={adding}
                connectionNameOf={connectionNameOf}
                verbs={verbs}
            />
        ))
    const personalRows = (has: boolean) =>
        adding
            ? personalApps
                  .filter((app) => app.has === has)
                  .map(({key, provider, integrationKey, rows}) => (
                      <PersonalAccountRow
                          key={`personal:${key}`}
                          provider={provider}
                          integrationKey={integrationKey}
                          rows={rows}
                          adding={adding}
                          connectionNameOf={connectionNameOf}
                      />
                  ))
            : []
    const onAgent = [...connectionRows(agentEntries), ...personalRows(true)]
    const others = [...connectionRows(otherEntries), ...personalRows(false)]
    const nothingFound =
        !catalog.loading &&
        !connectionsPending &&
        !catalog.failed &&
        !catalog.hasNextPage &&
        onAgent.length + others.length + apps.length === 0

    return (
        <PaneBody>
            <SearchInput
                placeholder={t("entityUi.integrationDrawer.searchApps")}
                aria-label={t("entityUi.integrationDrawer.searchApps")}
                value={query}
                onValueChange={setQuery}
                loading={query.trim() !== "" && catalog.fetching && !catalog.isFetchingNextPage}
            />
            <CategorySelect value={category} onChange={setCategory} />
            {onAgent.length > 0 ? (
                <ListGroup
                    label={{children: t("entityUi.integrationDrawer.onThisAgent")}}
                    menusAtRest
                >
                    {onAgent}
                </ListGroup>
            ) : null}
            {others.length > 0 || connectionsRead.failed ? (
                <ListGroup
                    label={{children: t("entityUi.integrationDrawer.connected")}}
                    menusAtRest
                >
                    {connectionsRead.failed ? (
                        <LoadErrorRow
                            text={t("entityUi.integrationDrawer.connectionsUnavailable")}
                            onRetry={connectionsRead.retry}
                            retrying={connectionsRead.retrying}
                        />
                    ) : null}
                    {others}
                </ListGroup>
            ) : connectionsPending && !filtering ? (
                <ListGroupSkeleton rows={3} label mark end />
            ) : null}
            {nothingFound ? (
                <EmptyBlock
                    icon={<MagnifyingGlassIcon />}
                    title={
                        query.trim()
                            ? t("entityUi.integrationDrawer.noAppsMatch", {query: query.trim()})
                            : t("entityUi.integrationDrawer.noAppsHere")
                    }
                    description={t(
                        query.trim()
                            ? "entityUi.integrationDrawer.tryAnotherName"
                            : "entityUi.integrationDrawer.pickAnotherCategory",
                    )}
                    action={
                        query.trim()
                            ? {label: t("common.clearSearch"), onSelect: () => setQuery("")}
                            : undefined
                    }
                />
            ) : null}
            {catalog.loading ? <ListGroupSkeleton rows={6} label mark /> : null}
            {catalog.failed ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <GroupLabel>{t("entityUi.integrationDrawer.allApps")}</GroupLabel>
                    <Banner
                        tone="warning"
                        actions={[
                            {
                                label: t("common.retry"),
                                onSelect: catalog.retry,
                                busy: catalog.retrying,
                            },
                        ]}
                    >
                        {t("entityUi.integrationDrawer.appsUnavailable")}
                    </Banner>
                </div>
            ) : null}
            {apps.length > 0 || catalog.pageFailed ? (
                <ListGroup label={{children: t("entityUi.integrationDrawer.allApps")}}>
                    {apps.map((app) => (
                        <ListRow
                            key={app.key}
                            mark={<AppMark logo={app.logo} />}
                            title={app.name}
                            onPick={() => connect(app.key)}
                            actions={[
                                {
                                    key: "connect",
                                    label: t("entityUi.integrationDrawer.connect"),
                                    icon: <PlusIcon />,
                                    onSelect: () => connect(app.key),
                                },
                            ]}
                        />
                    ))}
                    {catalog.pageFailed ? (
                        <LoadErrorRow
                            text={t("entityUi.integrationDrawer.moreAppsUnavailable")}
                            onRetry={catalog.retry}
                            retrying={catalog.retrying}
                        />
                    ) : catalog.isFetchingNextPage ? (
                        [0, 1].map((index) => <ListRowSkeleton key={index} index={index} mark />)
                    ) : null}
                </ListGroup>
            ) : null}
            <ScrollSentinel
                onVisible={catalog.requestMore}
                hasMore={catalog.hasNextPage && !catalog.pageFailed}
                isFetching={catalog.isFetchingNextPage}
            />
            {dialog}
        </PaneBody>
    )
}
