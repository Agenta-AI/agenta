import {createElement, Fragment, type ReactNode, useCallback, useMemo, useState} from "react"

import {
    builtinModelsOf,
    subscriptionConnectionFor,
    subscriptionIsReady,
    subscriptionProviderFamily,
    subscriptionProviderName,
    type ProviderCatalogEntry,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {builtinModelEndpointsQueryAtom} from "@agenta/entities/workflow"
import {SCOPE_OF_OWNER} from "@agenta/entity-ui/secret"
import {
    builtinModelsView,
    CLOUD_PLATFORMS,
    MODEL_PROVIDERS,
    providerCatalogDescription,
    neverSignedIn,
    providerConnectionView,
    providerIconFor,
    ProviderOwnerChoiceContext,
    ProviderOwnersContext,
    SUBSCRIPTION_HINT,
    SUBSCRIPTION_PRODUCTS,
    subscriptionViewFor,
    subscriptionViewOf,
    type OrganizationConnectionScope,
    type ProviderOwnerChoice,
    type ProviderOwnerScope,
} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import settingsSharedCatalog from "@agenta/i18n/catalogs/settings.shared"
import type {OwnerKind} from "@agenta/shared/types"
import {ScopeChip} from "@agenta/ui/composed"
import {ViewDialogHost, viewRequest, type ViewDef, type ViewRequest} from "@agenta/ui/view-stack"
import {MagnifyingGlass, PencilSimple, Trash, WarningCircle} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {
    SettingsCatalog,
    type SettingsCatalogGroup,
    type SettingsCatalogItem,
} from "../shared/SettingsCatalog"
import {SettingsEmpty} from "../shared/SettingsEmpty"
import {SettingsRowMenu} from "../shared/SettingsRowMenu"

/** What the host needs to render its own confirm chrome; the page owns the removal itself. */
export interface ProviderRemovalState {
    connection: ProviderConnection | null
    open: boolean
    pending: boolean
    error: string | null
    onConfirm: () => void
    onClose: () => void
}

/** Where a providers list gets its rows and what it may do with them. */
export interface ProvidersSource {
    /** Every connection of this owner: the views read them. */
    connections: ProviderConnection[]
    /** The rows of the group. */
    rows: ProviderConnection[]
    loading: boolean
    describe: (connection: ProviderConnection) => string
    /** Whether a row opens: Every row does when absent. */
    canOpen?: (connection: ProviderConnection) => boolean
    /** Edit and delete on each row; a read-only list has neither. */
    manage: boolean
    remove: (connection: ProviderConnection) => Promise<void>
    removeFailed: (failure: unknown, connection: ProviderConnection) => string
    /** A load failure, shown under the group whether or not it has rows. */
    failure?: ReactNode
    /** Set for the organization's connections: the views save to the organization. */
    organization?: OrganizationConnectionScope
    /** Offers the ChatGPT and Claude sign-ins this owner does not hold yet, as rows. */
    offersSubscriptions?: boolean
}

/** One owner's group on the page: the project's, or the organization's. */
export interface ProvidersGroup {
    key: string
    /** Whose rows these are; the chip on each row in a mixed list. */
    owner: OwnerKind
    source: ProvidersSource
}

/** The open view, and the groups whose connections it reads. */
interface OpenView {
    id: number
    request: ViewRequest
    groupKeys: readonly string[]
}

/** A provider's title as shown; the OpenAI-compatible kind's name is translated. */
export const providerTitle = (kind: string, title: string, t: ReturnType<typeof useT>): string =>
    kind === "custom" ? t("settings.providers.customEndpoint") : title

export const ProviderLogo = ({kind}: {kind: string}) =>
    createElement(providerIconFor(kind), {className: "size-4"})

/** The AI providers list: every owner's rows in one Connected list, sign-ins, the catalog. */
export const ProvidersPanel = ({
    groups: ownerGroups,
    projectGroup,
    query = "",
    ownerChoiceFor,
    loading = false,
    ownerChips = false,
    connectedLabel,
    renderRemoveDialog,
}: {
    groups: ProvidersGroup[]
    /** Where a new connection goes; absent, no catalog. */
    projectGroup?: ProvidersGroup
    /** The search: rows whose name holds it. */
    query?: string
    /** "Who can use it" for a new connection of this kind; absent, it is the project's. */
    ownerChoiceFor?: (kind: string) => ProviderOwnerChoice | undefined
    loading?: boolean
    /** Every owner's rows in one Connected list, each with its owner chip (the All tab). */
    ownerChips?: boolean
    /** The Connected heading, named by the owner tab; absent, "Connected". */
    connectedLabel?: string
    renderRemoveDialog?: (state: ProviderRemovalState) => ReactNode
}) => {
    const t = useT(
        commonCatalog,
        settingsProvidersCatalog,
        settingsSharedCatalog,
        providerListCatalog,
    )
    const builtinEndpoints = useAtomValue(builtinModelEndpointsQueryAtom).data
    const builtinModels = useMemo(() => builtinModelsOf(builtinEndpoints), [builtinEndpoints])
    const allGroups = useMemo(
        () =>
            projectGroup && !ownerGroups.some((group) => group.key === projectGroup.key)
                ? [projectGroup, ...ownerGroups]
                : ownerGroups,
        [ownerGroups, projectGroup],
    )
    const [opened, setOpened] = useState<OpenView | null>(null)
    const [pendingRemoval, setPendingRemoval] = useState<{
        groupKey: string
        connection: ProviderConnection
    } | null>(null)
    const [removing, setRemoving] = useState(false)
    const [removeError, setRemoveError] = useState<string | null>(null)

    const canRemoveIn = useCallback(
        (source: ProvidersSource) => source.manage && Boolean(renderRemoveDialog),
        [renderRemoveDialog],
    )

    const openView = useCallback(
        <P,>(view: ViewDef<P>, params: P, groupKeys: readonly string[]) =>
            setOpened({
                id: Date.now(),
                request: viewRequest(view, params, {kind: "project"}),
                groupKeys,
            }),
        [],
    )

    const requestRemoval = useCallback((groupKey: string, connection: ProviderConnection) => {
        setRemoveError(null)
        setPendingRemoval({groupKey, connection})
    }, [])

    const removeConnection = useCallback(async () => {
        if (!pendingRemoval) return
        const source = allGroups.find((group) => group.key === pendingRemoval.groupKey)?.source
        if (!source) return
        setRemoving(true)
        setRemoveError(null)
        try {
            await source.remove(pendingRemoval.connection)
        } catch (failure) {
            setRemoveError(source.removeFailed(failure, pendingRemoval.connection))
        } finally {
            setPendingRemoval(null)
            setRemoving(false)
        }
    }, [pendingRemoval, allGroups])

    const owners = useMemo(
        () =>
            allGroups.flatMap<ProviderOwnerScope>(({key, source}) =>
                !opened?.groupKeys.includes(key)
                    ? []
                    : source.organization
                      ? [
                            {
                                kind: "organization",
                                connections: source.connections,
                                organization: source.organization,
                            },
                        ]
                      : [{kind: "project", connections: source.connections}],
            ),
        [allGroups, opened],
    )

    const term = query.trim().toLowerCase()
    const groups = useMemo<SettingsCatalogGroup[]>(() => {
        const matches = (item: SettingsCatalogItem) =>
            !term || (typeof item.name === "string" && item.name.toLowerCase().includes(term))
        const owned = ownerGroups.map(({key: groupKey, owner, source}) => {
            const badge = ownerChips ? <ScopeChip value={SCOPE_OF_OWNER[owner]} /> : undefined
            const canRemove = canRemoveIn(source)
            const open = (connection: ProviderConnection) => {
                if (connection.subscription) {
                    const {view, params} = subscriptionViewOf(connection)
                    openView(view, params, [groupKey])
                } else {
                    openView(
                        providerConnectionView,
                        {kind: connection.kind, connectionId: connection.id},
                        [groupKey],
                    )
                }
            }
            const held = source.rows
                .filter((connection) => !neverSignedIn(connection))
                .map<SettingsCatalogItem>((connection) => {
                    // A subscription that is not signed in needs attention, not a connected mark.
                    const needsSignIn =
                        !!connection.subscription && !subscriptionIsReady(connection.subscription)
                    return {
                        key: connection.id,
                        logo: <ProviderLogo kind={connection.kind} />,
                        name: connection.name,
                        badge,
                        description: source.describe(connection),
                        status: needsSignIn ? "attention" : "connected",
                        statusLabel: needsSignIn
                            ? t("settings.providers.needsSignIn")
                            : t("common.connected"),
                        onOpen:
                            (source.canOpen?.(connection) ?? true)
                                ? () => open(connection)
                                : undefined,
                        menu: source.manage ? (
                            <SettingsRowMenu
                                label={t("settings.providers.actionsFor", {name: connection.name})}
                                items={[
                                    {
                                        key: "edit",
                                        label: t("common.edit"),
                                        icon: <PencilSimple size={14} />,
                                        hidden: !(source.canOpen?.(connection) ?? true),
                                        onClick: () => open(connection),
                                    },
                                    {type: "divider"},
                                    {
                                        key: "delete",
                                        label: t("common.delete"),
                                        icon: <Trash size={14} />,
                                        danger: true,
                                        hidden: !canRemove,
                                        onClick: () => requestRemoval(groupKey, connection),
                                    },
                                ]}
                            />
                        ) : undefined,
                    }
                })
            // Offered once the list is in, so a held sign-in never shows as one to connect.
            const offered =
                source.offersSubscriptions && !source.loading
                    ? SUBSCRIPTION_PRODUCTS.filter((provider) => {
                          const existing = subscriptionConnectionFor(source.connections, provider)
                          return !existing || neverSignedIn(existing)
                      })
                    : []
            return {
                key: groupKey,
                label: null,
                items: held.filter(matches),
                // Sign-ins this owner may start: not connections, so they list apart.
                offered,
                // A group still loading holds its place with one skeleton row.
                pendingRows: source.loading && !held.length ? 1 : 0,
                footer: source.failure,
            }
        })
        // The deployment's own models: no owner, shown with the project's rows.
        const builtin: SettingsCatalogItem[] =
            builtinModels.length && ownerGroups.some((group) => group.key === projectGroup?.key)
                ? (
                      [
                          {
                              key: "builtin:agenta",
                              logo: <ProviderLogo kind="agenta" />,
                              name: t("entityUi.providerList.agenta"),
                              description: t("entityUi.providerList.builtIn"),
                              status: "connected",
                              statusLabel: t("common.connected"),
                              onOpen: () => openView(builtinModelsView, {}, []),
                          },
                      ] satisfies SettingsCatalogItem[]
                  ).filter(matches)
                : []
        const footers = owned.flatMap((group) =>
            group.footer ? [<Fragment key={`${group.key}:failure`}>{group.footer}</Fragment>] : [],
        )
        // One Connected list: every owner's rows, narrow owners first.
        const items = [...builtin, ...owned.flatMap((group) => group.items)]
        const connected: SettingsCatalogGroup = {
            key: "connected",
            label: connectedLabel ?? t("common.connected"),
            items,
            count: items.length,
            pendingRows: owned.some((group) => group.pendingRows) ? 1 : 0,
            footer: footers.length ? <>{footers}</> : undefined,
        }
        const subscriptionsGroup: SettingsCatalogGroup = {
            key: "subscriptions",
            label: t("settings.providers.subscriptions"),
            // One row per provider; its dialog asks which owner when more than one may start it.
            items: SUBSCRIPTION_PRODUCTS.flatMap<SettingsCatalogItem>((provider) => {
                const groupKeys = owned
                    .filter((group) => group.offered.includes(provider))
                    .map((group) => group.key)
                return groupKeys.length
                    ? [
                          {
                              key: `subscription:${provider}`,
                              logo: <ProviderLogo kind={subscriptionProviderFamily(provider)} />,
                              name: subscriptionProviderName(provider),
                              description: t(SUBSCRIPTION_HINT[provider]),
                              status: "available",
                              statusLabel: t("settings.providers.connectName", {
                                  name: subscriptionProviderName(provider),
                              }),
                              onOpen: () =>
                                  openView(
                                      subscriptionViewFor(provider),
                                      {provider, start: true},
                                      groupKeys,
                                  ),
                          },
                      ]
                    : []
            }).filter(matches),
        }
        if (!projectGroup) return [connected, subscriptionsGroup]
        const catalogRow = (entry: ProviderCatalogEntry): SettingsCatalogItem => ({
            key: entry.kind,
            logo: <ProviderLogo kind={entry.kind} />,
            name: providerTitle(entry.kind, entry.title, t),
            description: providerCatalogDescription(entry, (key) => t(key)),
            status: "available",
            statusLabel: t("settings.providers.connectName", {
                name: providerTitle(entry.kind, entry.title, t),
            }),
            onOpen: projectGroup
                ? () => openView(providerConnectionView, {kind: entry.kind}, [projectGroup.key])
                : undefined,
        })
        return [
            connected,
            subscriptionsGroup,
            {
                key: "model-providers",
                label: t("settings.providers.modelProviders"),
                items: MODEL_PROVIDERS.map(catalogRow).filter(matches),
            },
            {
                key: "cloud-platforms",
                label: t("settings.providers.cloudPlatforms"),
                items: CLOUD_PLATFORMS.map(catalogRow).filter(matches),
            },
        ]
    }, [
        ownerGroups,
        projectGroup,
        ownerChips,
        connectedLabel,
        builtinModels,
        term,
        canRemoveIn,
        requestRemoval,
        openView,
        t,
    ])

    return (
        <div className="ph-no-capture">
            <SettingsCatalog
                groups={groups}
                loading={loading}
                empty={
                    <SettingsEmpty
                        compact
                        icon={<MagnifyingGlass size={18} />}
                        title={t("settings.shared.noMatchTitle")}
                        description={t("settings.shared.noMatchSearchBody")}
                    />
                }
                notice={
                    <>
                        {removeError ? (
                            <span className="flex items-center gap-1 text-meta text-destructive">
                                <WarningCircle size={14} />
                                {removeError}
                            </span>
                        ) : null}
                    </>
                }
            />

            {renderRemoveDialog?.({
                connection: pendingRemoval?.connection ?? null,
                open: !!pendingRemoval,
                pending: removing,
                error: removeError,
                onConfirm: () => void removeConnection(),
                onClose: () => setPendingRemoval(null),
            })}

            <ProviderOwnerChoiceContext.Provider value={ownerChoiceFor ?? null}>
                <ProviderOwnersContext.Provider value={owners}>
                    {opened ? (
                        <ViewDialogHost
                            key={opened.id}
                            request={opened.request}
                            onClosed={() => setOpened(null)}
                        />
                    ) : null}
                </ProviderOwnersContext.Provider>
            </ProviderOwnerChoiceContext.Provider>
        </div>
    )
}
