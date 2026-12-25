/** The data of an integration list: the connections and apps a search and a category leave. */
import {useEffect, useMemo} from "react"

import {
    toolIntegrationDetailQueryFamily,
    toolIntegrationsSearchAtom,
    usePersonalToolConnections,
    useToolCatalogIntegrations,
    useToolConnectionsQuery,
} from "@agenta/entities/gatewayTool"
import {atom, useAtomValue, useSetAtom} from "jotai"

import {connectionEntries, type ConnectedEntry} from "./integrationCatalogEntries"
import {
    catalogSections,
    filterConnectedGroups,
    type CategorySelection,
} from "./integrationCatalogFilters"

const SEARCH_DELAY_MS = 250
/** Below this length the server does not search, so the loaded rows are narrowed here. */
const SERVER_SEARCH_LENGTH = 3

export function useIntegrationCatalog({
    query,
    category,
}: {
    query: string
    category: CategorySelection | null
}) {
    const needle = query.trim()
    const setSearch = useSetAtom(toolIntegrationsSearchAtom)
    const {setCategory, ...catalog} = useToolCatalogIntegrations()
    const project = useToolConnectionsQuery()
    const {connections} = project
    const {connections: personalConnections} = usePersonalToolConnections()

    useEffect(() => {
        const timer = setTimeout(() => setSearch(needle), SEARCH_DELAY_MS)
        return () => clearTimeout(timer)
    }, [needle, setSearch])
    const categoryId = category?.id ?? null
    useEffect(() => setCategory(categoryId), [categoryId, setCategory])
    // Both filters live in atoms the other catalog surfaces share; the next one starts empty.
    useEffect(
        () => () => {
            setSearch("")
            setCategory(null)
        },
        [setSearch, setCategory],
    )

    const projectEntries = useMemo(() => connectionEntries(connections), [connections])
    const personalEntries = useMemo(
        () => connectionEntries(personalConnections ?? []),
        [personalConnections],
    )

    // Keyed by the joined keys: a new atom on every render would subscribe again and loop.
    const keys = [
        ...new Set([...projectEntries, ...personalEntries].map((entry) => entry.integrationKey)),
    ]
        .sort()
        .join("\n")
    const detailsAtom = useMemo(
        () =>
            atom((get) =>
                (keys ? keys.split("\n") : []).map((key) => ({
                    key,
                    integration: get(toolIntegrationDetailQueryFamily(key)).data?.integration,
                })),
            ),
        [keys],
    )
    const details = useAtomValue(detailsAtom)
    const known = useMemo(() => {
        const categoriesByIntegration = new Map<string, readonly string[]>()
        const namesByIntegration = new Map<string, string>()
        for (const {key, integration} of details) {
            if (!integration) continue
            categoriesByIntegration.set(key, integration.categories ?? [])
            if (integration.name) namesByIntegration.set(key, integration.name)
        }
        return {categoriesByIntegration, namesByIntegration}
    }, [details])

    const {integrations} = catalog
    const {connected, connectable} = useMemo(
        () => catalogSections({integrations, groups: projectEntries, query, category, ...known}),
        [integrations, projectEntries, query, category, known],
    )
    const narrowed = needle.length > 0 && needle.length < SERVER_SEARCH_LENGTH
    const apps = useMemo(() => {
        if (!narrowed) return connectable
        const text = needle.toLowerCase()
        return connectable.filter((app) =>
            [app.name, app.description].some((value) => value?.toLowerCase().includes(text)),
        )
    }, [connectable, narrowed, needle])
    const personal = useMemo<ConnectedEntry[]>(
        () => filterConnectedGroups({groups: personalEntries, query, category, ...known}),
        [personalEntries, query, category, known],
    )

    const empty = integrations.length === 0
    return {
        connections,
        personalConnections,
        connectionsLoading: project.isLoading && !project.failed,
        /** The project's connections did not load. */
        connectionsRead: {
            failed: project.failed,
            retrying: project.retrying,
            retry: () => void project.refetch(),
        },
        /** The project's connections and the person's own, after the filters. */
        connected,
        personal,
        /** All apps, after the filters. */
        apps,
        /** Null while the shown rows are only a part of what the server counts. */
        appsTotal: narrowed || catalog.isLoading ? null : (catalog.total ?? apps.length),
        loading: catalog.isLoading && !catalog.failed,
        /** A failed read says so and offers Retry, never "no apps match" (STATE-03). */
        failed: catalog.failed && empty,
        /** The apps end early: the next page did not load. */
        pageFailed: catalog.failed && !empty,
        retrying: catalog.retrying,
        retry: () => void catalog.retry(),
        fetching: catalog.isFetching,
        hasNextPage: catalog.hasNextPage,
        isFetchingNextPage: catalog.isFetchingNextPage,
        requestMore: catalog.requestMore,
    }
}
