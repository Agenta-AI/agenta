/** Settings › Integrations: the project's and the person's connections, then all apps, as a page. */
import {useState, type ReactNode} from "react"

import {
    isConnectionDefault,
    useToolIntegrationDetail,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"
import {useActorName} from "@agenta/entities/shared"
import {formatDate, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import {connectionDisplayName} from "@agenta/shared/utils"
import {
    Banner,
    EmptyBlock,
    IconTile,
    LoadErrorRow,
    RowMenuItems,
    ScopeChip,
    SimpleTooltip,
} from "@agenta/ui/composed"
import {DotsIcon} from "@agenta/ui/icons"
import {ScrollSentinel} from "@agenta/ui/layout"
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from "@agenta/ui/ui"
import {MagnifyingGlassIcon, PlusIcon, StarIcon} from "@phosphor-icons/react"

import {SCOPE_OF_OWNER} from "../../../accounts/OwnerScopeField"
import {useConnectionsHeading} from "../../../accounts/ownerWords"
import type {ConnectionAction} from "../../../gatewayTool/components/ConnectionActionDialog"
import {IntegrationConnectionDetail} from "../../../gatewayTool/components/IntegrationConnectionDetail"
import {ProviderLogo, SubSectionHeader} from "../sectionGroups"

import {CatalogListRow} from "./CatalogListRow"
import {CatalogRowSkeleton} from "./CatalogRowSkeleton"
import {attentionOf, groupKey, type ConnectedEntry} from "./integrationCatalogEntries"
import type {CategorySelection} from "./integrationCatalogFilters"
import {useConnectionVerbs, type ConnectionVerbs} from "./useConnectionVerbs"
import {useIntegrationCatalog} from "./useIntegrationCatalog"

/** Rows in two columns where they fit, one on a phone. */
const ROWS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-x-8 gap-y-2 pt-2"

/** The person's own accounts, before the project's. */
export interface IntegrationCatalogYours {
    /** Under the group when it has no rows, outside a search. */
    empty: ReactNode
    /** Under the group when the read failed; it then replaces `empty`. */
    error?: ReactNode
    /** "Make default" on a working account that is not the default; `defaultLabel` marks it. */
    makeDefault: {
        label: string
        defaultLabel: string
        onMakeDefault: (connection: ToolConnection) => void
    }
}

/** The page's filters, held by its toolbar. */
export interface IntegrationCatalogControls {
    query: string
    category: CategorySelection | null
    /** Which connections show: the person's, the project's, or both. */
    owner: "all" | "user" | "project"
    onClearSearch: () => void
}

export interface IntegrationCatalogPageProps {
    controls: IntegrationCatalogControls
    yours?: IntegrationCatalogYours
    onConnect: (integrationKey: string) => void
    /** The host asks in its own dialog and runs Revoke and Delete. */
    confirmConnectionAction?: (action: ConnectionAction, connection: ToolConnection) => void
    /** Whether this person may revoke or delete the project's connections. */
    canManageProject: boolean
}

interface Detail {
    connection: ToolConnection
    name: string
    logo: string | null
}

export function IntegrationCatalogPage({
    controls,
    yours,
    onConnect,
    confirmConnectionAction,
    canManageProject,
}: IntegrationCatalogPageProps) {
    const t = useT(integrationDrawerCatalog, commonCatalog)
    const heading = useConnectionsHeading()
    const {query, category, owner} = controls
    const catalog = useIntegrationCatalog({query, category})
    const project = useConnectionVerbs({
        canManage: canManageProject,
        onAsk: confirmConnectionAction,
    })
    const own = useConnectionVerbs({canManage: true, onAsk: confirmConnectionAction})
    const [detail, setDetail] = useState<Detail | null>(null)

    const showsUser = Boolean(yours) && owner !== "project"
    const personal = showsUser ? catalog.personal : []
    const connected = owner === "user" ? [] : catalog.connected
    const filtering = query.trim() !== "" || category !== null
    // A failed personal read shows on every tab, the empty note only on Personal.
    const footer = !showsUser
        ? null
        : (yours?.error ??
          (owner === "user" && !filtering && personal.length === 0 ? yours?.empty : null))
    const nothingFound =
        !catalog.loading &&
        !catalog.failed &&
        !catalog.hasNextPage &&
        personal.length + connected.length + catalog.apps.length === 0
    const rows = (entries: ConnectedEntry[], level: "user" | "project") =>
        entries.map((entry) => (
            <PageConnectionRow
                key={`${groupKey(entry.provider, entry.integrationKey)}:${entry.connection.slug}`}
                entry={entry}
                chip={
                    yours && owner === "all" ? (
                        <ScopeChip value={SCOPE_OF_OWNER[level]} />
                    ) : undefined
                }
                verbs={level === "user" ? own.verbs : project.verbs}
                makeDefault={level === "user" ? yours?.makeDefault : undefined}
                onOpen={setDetail}
            />
        ))

    return (
        <div className="flex min-w-0 flex-col gap-8 pt-2 max-md:pt-3">
            {personal.length + connected.length > 0 || footer ? (
                <div className="flex flex-col">
                    <SubSectionHeader
                        label={yours ? heading(owner) : t("entityUi.integrationDrawer.connected")}
                        count={personal.length + connected.length}
                    />
                    <div className={ROWS}>
                        {rows(personal, "user")}
                        {rows(connected, "project")}
                    </div>
                    {footer ? <div className="pt-2">{footer}</div> : null}
                </div>
            ) : null}
            {catalog.failed ? (
                <Banner
                    tone="warning"
                    actions={[
                        {
                            label: t("common.retry"),
                            busy: catalog.retrying,
                            onSelect: catalog.retry,
                        },
                    ]}
                >
                    {t("entityUi.integrationDrawer.appsUnavailable")}
                </Banner>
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
                            ? {label: t("common.clearSearch"), onSelect: controls.onClearSearch}
                            : undefined
                    }
                />
            ) : null}
            {catalog.loading || catalog.apps.length > 0 || catalog.hasNextPage ? (
                <div className="flex flex-col">
                    <SubSectionHeader
                        label={t("entityUi.integrationDrawer.allApps")}
                        count={catalog.appsTotal ?? undefined}
                    />
                    {catalog.loading ? (
                        <CatalogRowSkeleton />
                    ) : (
                        <div className={ROWS}>
                            {catalog.apps.map((app) => (
                                <CatalogListRow
                                    key={app.key}
                                    onClick={() => onConnect(app.key)}
                                    leading={<LogoTile logo={app.logo ?? null} />}
                                    title={app.name}
                                    actionLabel={t("entityUi.integrationDrawer.connectName", {
                                        name: app.name,
                                    })}
                                    action={
                                        <SimpleTooltip
                                            title={t("entityUi.integrationDrawer.connect")}
                                        >
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                className="focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:hover)]:opacity-0"
                                                aria-label={t(
                                                    "entityUi.integrationDrawer.connectName",
                                                    {name: app.name},
                                                )}
                                                onClick={() => onConnect(app.key)}
                                            >
                                                <PlusIcon />
                                            </Button>
                                        </SimpleTooltip>
                                    }
                                >
                                    <RowNote text={app.description} />
                                </CatalogListRow>
                            ))}
                        </div>
                    )}
                    <ScrollSentinel
                        onVisible={catalog.requestMore}
                        hasMore={catalog.hasNextPage && !catalog.pageFailed}
                        isFetching={catalog.isFetchingNextPage}
                    />
                    {catalog.pageFailed ? (
                        <LoadErrorRow
                            text={t("entityUi.integrationDrawer.moreAppsUnavailable")}
                            onRetry={catalog.retry}
                            retrying={catalog.retrying}
                        />
                    ) : catalog.isFetchingNextPage ? (
                        <CatalogRowSkeleton count={2} />
                    ) : null}
                </div>
            ) : null}
            {detail ? (
                <IntegrationConnectionDetail
                    {...detail}
                    onReconnect={() => void project.verbs.refresh(detail.connection)}
                    onClosed={() => setDetail(null)}
                />
            ) : null}
            {project.dialog}
            {own.dialog}
        </div>
    )
}

const LogoTile = ({logo}: {logo: string | null}) => (
    <IconTile size={32} className={logo ? "overflow-hidden" : undefined}>
        <ProviderLogo logo={logo} size={16} />
    </IconTile>
)

/** The one line under a name; the full text stays available on hover. */
const RowNote = ({text}: {text: string | null | undefined}) =>
    text ? (
        <span className="truncate text-meta text-muted-foreground" title={text}>
            {text}
        </span>
    ) : null

/** When a connection was made: "Nov 19", with the year when it is not this year. */
const connectedDate = (value: string | null | undefined): string | null => {
    const at = value ? Date.parse(value) : Number.NaN
    if (Number.isNaN(at)) return null
    const thisYear = new Date(at).getFullYear() === new Date().getFullYear()
    return formatDate(at, {day: "numeric", month: "short", year: thisYear ? undefined : "numeric"})
}

function PageConnectionRow({
    entry,
    chip,
    verbs,
    makeDefault,
    onOpen,
}: {
    entry: ConnectedEntry
    chip?: ReactNode
    verbs: ConnectionVerbs
    makeDefault?: IntegrationCatalogYours["makeDefault"]
    onOpen: (detail: Detail) => void
}) {
    const t = useT(integrationDrawerCatalog)
    const {integration} = useToolIntegrationDetail(entry.integrationKey)
    const {connection} = entry
    const name = integration?.name || entry.integrationKey
    const logo = integration?.logo ?? null
    const label = connectionDisplayName(connection, name)
    const attention = attentionOf(connection)
    const isDefault = isConnectionDefault(connection)
    const connectedBy = useActorName(connection.created_by_id)
    const when = connectedDate(connection.created_at)
    const scheme = connection.data?.auth_scheme
    // What tells same-named connections apart, without ids: the app, the sign-in, when and who.
    const note = [
        label === name ? null : name,
        scheme === "oauth"
            ? "OAuth"
            : scheme === "api_key"
              ? t("entityUi.integrationDrawer.apiKeyScheme")
              : typeof scheme === "string"
                ? scheme
                : null,
        when && connectedBy
            ? t("entityUi.integrationDrawer.connectedByWhen", {name: connectedBy, when})
            : when && t("entityUi.integrationDrawer.connectedWhen", {when}),
    ]
        .filter(Boolean)
        .join(" · ")
    const menu = verbs.menu(connection, label, {
        items:
            makeDefault && !attention && !isDefault
                ? [
                      {
                          key: "make-default",
                          label: makeDefault.label,
                          icon: <StarIcon />,
                          onSelect: () => makeDefault.onMakeDefault(connection),
                      },
                  ]
                : [],
    })
    return (
        <CatalogListRow
            actionLabel={label}
            onClick={() =>
                attention === "pending"
                    ? verbs.finish(connection, name)
                    : onOpen({connection, name, logo})
            }
            leading={<LogoTile logo={logo} />}
            title={label}
            titleSuffix={
                <span className="flex shrink-0 items-center gap-2">
                    {chip}
                    {attention ? (
                        // Beside the name and never truncated, so the problem always shows.
                        <span className="flex shrink-0 items-center gap-1.5 text-label font-medium text-warning">
                            <span aria-hidden className="size-1.5 rounded-round bg-current" />
                            {t(
                                attention === "inactive"
                                    ? "entityUi.integrationDrawer.inactive"
                                    : "entityUi.integrationDrawer.pending",
                            )}
                        </span>
                    ) : makeDefault && isDefault ? (
                        <span className="shrink-0 text-meta font-normal text-muted-foreground">
                            {makeDefault.defaultLabel}
                        </span>
                    ) : null}
                </span>
            }
            action={
                <DropdownMenu>
                    <SimpleTooltip title={menu.label}>
                        <DropdownMenuTrigger asChild>
                            <Button size="icon-sm" variant="ghost" aria-label={menu.label}>
                                <DotsIcon aria-hidden />
                            </Button>
                        </DropdownMenuTrigger>
                    </SimpleTooltip>
                    <DropdownMenuContent align="end">
                        <RowMenuItems items={menu.items} />
                    </DropdownMenuContent>
                </DropdownMenu>
            }
        >
            <RowNote text={note} />
        </CatalogListRow>
    )
}
