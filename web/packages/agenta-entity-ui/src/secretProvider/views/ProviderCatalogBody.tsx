/**
 * "Add a provider": what is connected, then the subscriptions, API keys and cloud platforms to
 * connect. A body, not a view: the host says how a picked row's view opens (`open`).
 */
import {useMemo, useState} from "react"

import {
    buildModelProviderList,
    providerConnectionsAtom,
    subscriptionConnectionFor,
    subscriptionProviderFamily,
    subscriptionProviderName,
    vaultSecretsQueryAtom,
    type ProviderCatalogEntry,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {builtinModelEndpointsQueryAtom} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import {firstReadFailed} from "@agenta/shared/utils"
import {
    Banner,
    EmptyBlock,
    GroupLabel,
    ListGroup,
    ListRow,
    type GroupLabelSearch,
} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import type {ViewDef} from "@agenta/ui/view-stack"
import {MagnifyingGlass, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {credentialSummaryText} from "../providerCardText"
import {
    CLOUD_PLATFORMS,
    MODEL_PROVIDERS,
    providerCatalogDescription,
    providerCatalogTitle,
    SUBSCRIPTION_HINT,
    SUBSCRIPTION_PRODUCTS,
} from "../providerCatalogText"
import {ProviderMark} from "../ProviderMark"
import {neverSignedIn} from "../subscriptionText"

import {ProviderCatalogSkeleton} from "./ProviderCatalogSkeleton"
import {builtinModelsView, providerConnectionView} from "./providerViews"
import {subscriptionViewFor, subscriptionViewOf} from "./subscriptionViews"

export type OpenProviderView = <P extends object>(view: ViewDef<P>, params: P) => void

interface CatalogRow {
    key: string
    kind: string
    name: string
    meta?: string
    onSelect: () => void
    /** Connected already: the row opens it. Else it offers to connect. */
    state: "connected" | "needs-sign-in" | "offered"
}

export const ProviderCatalogBody = ({
    open,
    promptsOnly = false,
}: {
    open: OpenProviderView
    /** Prompts run on API keys only: no subscription and no model of Agenta. */
    promptsOnly?: boolean
}) => {
    const t = useT(
        providerListCatalog,
        providerDrawerCatalog,
        settingsProvidersCatalog,
        commonCatalog,
    )
    const [query, setQuery] = useState("")
    const connections = useAtomValue(providerConnectionsAtom)
    const vault = useAtomValue(vaultSecretsQueryAtom)
    const builtinEndpoints = useAtomValue(builtinModelEndpointsQueryAtom).data
    const list = useMemo(
        () => buildModelProviderList({connections, builtinEndpoints, promptsOnly}),
        [connections, builtinEndpoints, promptsOnly],
    )
    const readFailed = firstReadFailed(vault)
    const failed = readFailed && !connections.length
    const term = query.trim()

    const groups = useMemo(() => {
        const wanted = term.toLowerCase()
        const matches = (row: CatalogRow) =>
            !wanted || row.name.toLowerCase().includes(wanted) || row.kind.includes(wanted)
        const openSubscription = (connection: ProviderConnection) => {
            const {view, params} = subscriptionViewOf(connection)
            open(view, params)
        }
        const connected: CatalogRow[] = [
            ...(list.builtin
                ? [
                      {
                          key: "builtin:agenta",
                          kind: "agenta",
                          name: t("entityUi.providerList.agenta"),
                          onSelect: () => open(builtinModelsView, {}),
                          state: "connected" as const,
                      },
                  ]
                : []),
            ...list.subscriptions
                .filter(({connection}) => !neverSignedIn(connection))
                .map(({connection, signInNeeded}) => ({
                    key: connection.id,
                    kind: connection.kind,
                    name: connection.name,
                    onSelect: () => openSubscription(connection),
                    state: signInNeeded ? ("needs-sign-in" as const) : ("connected" as const),
                })),
            ...list.apiKeys.map((connection) => ({
                key: connection.id,
                kind: connection.kind,
                name: connection.name,
                meta: credentialSummaryText(connection) || undefined,
                onSelect: () =>
                    open(providerConnectionView, {
                        kind: connection.kind,
                        connectionId: connection.id,
                    }),
                state: "connected" as const,
            })),
        ]
        // A held subscription lists under Connected; only a sign-in never finished is offered.
        const subscriptions = SUBSCRIPTION_PRODUCTS.filter((provider) => {
            const held = subscriptionConnectionFor(connections, provider)
            return !held || neverSignedIn(held)
        }).map<CatalogRow>((provider) => ({
            key: `subscription:${provider}`,
            kind: subscriptionProviderFamily(provider),
            name: subscriptionProviderName(provider),
            meta: t(SUBSCRIPTION_HINT[provider]),
            onSelect: () => open(subscriptionViewFor(provider), {provider, start: true}),
            state: "offered",
        }))
        const offer = (entry: ProviderCatalogEntry): CatalogRow => ({
            key: entry.kind,
            kind: entry.kind,
            name: providerCatalogTitle(entry, t),
            meta: providerCatalogDescription(entry, t),
            onSelect: () => open(providerConnectionView, {kind: entry.kind}),
            state: "offered",
        })
        return [
            {label: t("common.connected"), rows: connected},
            {
                label: t("settings.providers.subscriptions"),
                rows: promptsOnly ? [] : subscriptions,
            },
            {label: t("entityUi.providerList.apiKeys"), rows: MODEL_PROVIDERS.map(offer)},
            {label: t("settings.providers.cloudPlatforms"), rows: CLOUD_PLATFORMS.map(offer)},
        ]
            .map((group) => ({...group, rows: group.rows.filter(matches)}))
            .filter((group) => group.rows.length)
    }, [connections, list, open, promptsOnly, term, t])

    if (vault.isPending && !readFailed) return <ProviderCatalogSkeleton />

    const search: GroupLabelSearch = {
        value: query,
        onChange: setQuery,
        placeholder: t("entityUi.providerDrawer.searchProviders"),
    }
    const [first, ...rest] = groups
    return (
        <PaneBody>
            {failed ? (
                <Banner
                    tone="destructive"
                    actions={[
                        {
                            label: t("common.retry"),
                            busy: vault.isFetching,
                            onSelect: () => void vault.refetch(),
                        },
                    ]}
                >
                    {t("entityUi.providerList.connectionsLoadFailed")}
                </Banner>
            ) : null}
            {/* One label line for the search whatever matches, so typing keeps the focus. */}
            <div className="flex min-w-0 flex-col gap-1">
                <GroupLabel text={first ? undefined : "hidden"} search={search}>
                    {first?.label ?? t("entityUi.providerDrawer.modelProviders")}
                </GroupLabel>
                {first ? (
                    <CatalogGroup label={first.label} rows={first.rows} labelled={false} />
                ) : (
                    <EmptyBlock
                        icon={<MagnifyingGlass aria-hidden />}
                        title={t("entityUi.providerList.noMatchTitle", {query: term})}
                        description={t("entityUi.providerList.noMatchDescription")}
                        action={{label: t("common.clearSearch"), onSelect: () => setQuery("")}}
                    />
                )}
            </div>
            {rest.map((group) => (
                <CatalogGroup key={group.label} label={group.label} rows={group.rows} labelled />
            ))}
        </PaneBody>
    )
}

const CatalogGroup = ({
    label,
    rows,
    labelled,
}: {
    label: string
    rows: readonly CatalogRow[]
    /** False: the label stands over the group already, beside the search. */
    labelled: boolean
}) => {
    const t = useT(settingsProvidersCatalog)
    const children = rows.map((row) => {
        const connect = t("settings.providers.connectName", {name: row.name})
        const mark = <ProviderMark kind={row.kind} />
        if (row.state !== "offered")
            return (
                <ListRow
                    key={row.key}
                    mark={mark}
                    title={row.name}
                    meta={row.meta}
                    onOpen={row.onSelect}
                    end={
                        row.state === "needs-sign-in"
                            ? {
                                  kind: "badge",
                                  badge: {
                                      kind: "status",
                                      tone: "warning",
                                      label: t("settings.providers.needsSignIn"),
                                  },
                              }
                            : undefined
                    }
                />
            )
        return (
            <ListRow
                key={row.key}
                mark={mark}
                title={row.name}
                tooltip={
                    <>
                        {connect}
                        {row.meta ? <span className="block">{row.meta}</span> : null}
                    </>
                }
                onPick={row.onSelect}
                actions={[
                    {
                        key: "connect",
                        label: connect,
                        icon: <Plus aria-hidden />,
                        onSelect: row.onSelect,
                    },
                ]}
            />
        )
    })
    // A connected key shows its masked value on a second line.
    const lines = rows.some((row) => row.state !== "offered" && row.meta) ? 2 : 1
    return labelled ? (
        <ListGroup label={{children: label}} lines={lines}>
            {children}
        </ListGroup>
    ) : (
        <ListGroup aria-label={label} lines={lines}>
            {children}
        </ListGroup>
    )
}
