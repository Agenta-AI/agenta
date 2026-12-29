import {useEffect, useMemo, useState} from "react"

import {
    isConnectionActive,
    triggerIntegrationsSearchAtom,
    useTriggerCatalogIntegrations,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import triggerConnectCatalog from "@agenta/i18n/catalogs/entityUi.triggerConnect"
import {
    EmptyBlock,
    GroupLabel,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorRow,
    PART,
    SearchInput,
} from "@agenta/ui/composed"
import {MagnifyingGlassIcon as MagnifyingGlass} from "@agenta/ui/icons"
import {PaneBody} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"

import {AppIcon} from "../pickers/AppIcon"
import {appLabel} from "../pickers/connectedApps"
import type {EventSelection} from "../pickers/EventPickerPanel"
import {useLoadAtEnd} from "../useLoadAtEnd"

import {triggerAppView, type TriggerAppViewParams} from "./triggerCatalogViews"

const TriggerCatalogViewBody = ({
    target,
    nav,
}: ViewProps<Record<string, never>, EventSelection>) => {
    const t = useT(triggerConnectCatalog, automationsEditorCatalog)
    useViewTitle(t("entityUi.triggerConnect.addAppTrigger"))
    const catalog = useTriggerCatalogIntegrations()
    const {integrations, requestMore} = catalog
    const connections = useTriggerConnectionsQuery()
    const [search, setSearch] = useAppSearch()

    // The app view leaves first; then this one hands the event on.
    const [picked, setPicked] = useState<EventSelection | null>(null)
    useEffect(() => {
        if (picked) nav.finish(picked)
        // `nav` is new when the view gets its place back; the pick runs once.
    }, [picked])
    const openApp = (params: TriggerAppViewParams) =>
        void nav.push?.(triggerAppView, params, target, setPicked)

    const catalogByKey = useMemo(
        () => new Map(integrations.map((integration) => [integration.key, integration])),
        [integrations],
    )
    const accounts = connections.connections.filter(
        (connection) => connection.id && isConnectionActive(connection),
    )
    const perApp = new Map<string, number>()
    for (const {integration_key: key} of accounts) perApp.set(key, (perApp.get(key) ?? 0) + 1)

    const term = search.trim().toLowerCase()
    const apps = integrations.filter(
        ({name, key}) => !perApp.has(key) && `${name} ${key}`.toLowerCase().includes(term),
    )
    const more = catalog.hasNextPage && !catalog.failed
    const end = useLoadAtEnd(more && !catalog.isFetchingNextPage, requestMore)
    const hasConnections = connections.isLoading || connections.failed || accounts.length > 0
    const newApps = hasConnections
        ? t("entityUi.triggerConnect.connectNew")
        : t("automations.editor.connectApp")

    return (
        <PaneBody>
            {hasConnections ? (
                <ListGroup label={{children: t("entityUi.triggerConnect.yourConnections")}}>
                    {connections.failed ? (
                        <LoadErrorRow
                            text={t("entityUi.triggerConnect.loadConnectionsFailed")}
                            onRetry={() => void connections.refetch()}
                            retrying={connections.retrying}
                        />
                    ) : connections.isLoading ? (
                        [0, 1, 2].map((index) => <ListRowSkeleton key={index} index={index} />)
                    ) : (
                        accounts.map((connection) => {
                            const app = catalogByKey.get(connection.integration_key)
                            const name = appLabel(connection, app?.name)
                            const logo = app?.logo ?? null
                            return (
                                <ListRow
                                    key={connection.id}
                                    mark={<AppIcon size={24} logo={logo} label={name} />}
                                    title={name}
                                    // Two accounts of one app: which one it is.
                                    end={
                                        (perApp.get(connection.integration_key) ?? 0) > 1
                                            ? {
                                                  kind: "value",
                                                  text: connection.name || connection.slug || "",
                                              }
                                            : undefined
                                    }
                                    onOpen={() =>
                                        openApp({
                                            integration: {
                                                key: connection.integration_key,
                                                name,
                                                logo,
                                            },
                                            connectionId: connection.id ?? undefined,
                                        })
                                    }
                                />
                            )
                        })
                    )}
                </ListGroup>
            ) : null}
            {/* Until the connections are read, any app can be a connected one. */}
            {connections.isLoading ? null : (
                <div className="flex min-w-0 flex-col gap-4">
                    <div className={cn("flex min-w-0 flex-col", PART.labelGap)}>
                        <GroupLabel>{newApps}</GroupLabel>
                        <SearchInput
                            value={search}
                            onValueChange={setSearch}
                            placeholder={t("entityUi.triggerConnect.searchIntegrations")}
                            aria-label={t("entityUi.triggerConnect.searchIntegrations")}
                            loading={catalog.isFetchingNextPage && Boolean(term)}
                        />
                    </div>
                    {!apps.length && !catalog.isLoading && !catalog.failed && !more ? (
                        <EmptyBlock
                            icon={<MagnifyingGlass />}
                            title={t("entityUi.triggerConnect.noAppsMatch", {query: search.trim()})}
                            description={t("entityUi.triggerConnect.tryAnotherName")}
                            action={{clearSearch: () => setSearch("")}}
                        />
                    ) : (
                        <ListGroup aria-label={newApps}>
                            {apps.map((app) => (
                                <ListRow
                                    key={app.key}
                                    mark={<AppIcon size={24} logo={app.logo} label={app.name} />}
                                    title={app.name}
                                    tooltip={app.description ?? undefined}
                                    onOpen={() =>
                                        openApp({
                                            integration: {
                                                key: app.key,
                                                name: app.name,
                                                logo: app.logo ?? null,
                                            },
                                        })
                                    }
                                />
                            ))}
                            {catalog.failed ? (
                                <LoadErrorRow
                                    text={t("entityUi.triggerConnect.loadAppsFailed")}
                                    onRetry={() => void catalog.retry()}
                                    retrying={catalog.retrying}
                                />
                            ) : catalog.isLoading ? (
                                [0, 1, 2, 3, 4, 5].map((index) => (
                                    <ListRowSkeleton key={index} index={index} />
                                ))
                            ) : more ? (
                                <div ref={end} data-group-row="">
                                    <ListRowSkeleton index={1} />
                                </div>
                            ) : null}
                        </ListGroup>
                    )}
                </div>
            )}
        </PaneBody>
    )
}

/** The rows follow the search at once; the server reads it 200ms later. */
const useAppSearch = () => {
    const [search, setSearch] = useState("")
    const setQuery = useSetAtom(triggerIntegrationsSearchAtom)
    useEffect(() => {
        const timer = setTimeout(() => setQuery(search.trim()), 200)
        return () => clearTimeout(timer)
    }, [search, setQuery])
    // The catalog also names the connected apps elsewhere: leave it whole.
    useEffect(() => () => setQuery(""), [setQuery])
    return [search, setSearch] as const
}

export default TriggerCatalogViewBody
