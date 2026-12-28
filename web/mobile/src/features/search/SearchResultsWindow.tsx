import {builderAgentWorkflowIdAtom} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import searchCatalog from "@agenta/i18n/catalogs/shell.search"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    useSessionSearch,
    type SessionSearch,
    type SidebarFailure,
    type SidebarSession,
} from "@agenta/navigation/sidebar"
import {SearchWindow, type SearchResults} from "@agenta/navigation-ui/sidebar"
import {shortcutFaces} from "@agenta/shared/utils"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {SIDEBAR_FEATURES} from "../sidebar/sidebarFeatures"

import type {OpenSearch} from "./searchWindow"
import {useEverythingGroups} from "./useEverythingGroups"
import {useSessionEntries} from "./useSessionEntries"

/** Sessions that match, and the latest ones of the builder. */
const SESSIONS = 8
/** The latest sessions where agents and pages follow them. */
const RECENT_SESSIONS = 4
const NO_SESSIONS: SidebarSession[] = []

interface ScopeOptions {
    projectURL: string
    text: string
    /** The other scope is open: this one asks for nothing. */
    on: boolean
}

interface ScopeResults {
    results: SearchResults
    busy: boolean
}

const useSearchFailure = (search: SessionSearch): SidebarFailure | null => {
    const t = useT(sidebarCatalog)
    if (search.kind !== "failed") return null
    return {text: t("sidebar.searchFailed"), onRetry: search.onRetry, retrying: search.retrying}
}

const sessionsOf = (search: SessionSearch) =>
    search.kind === "ready" ? search.sessions : NO_SESSIONS

/** The builder's sessions by name. */
const useBuilderResults = ({
    projectURL,
    text,
    on,
    onSearchEverything,
}: ScopeOptions & {onSearchEverything: () => void}): ScopeResults => {
    const t = useT(searchCatalog, sidebarCatalog)
    const agentId = useAtomValue(builderAgentWorkflowIdAtom)
    const search = useSessionSearch(text, {
        agentId: agentId ?? undefined,
        limit: SESSIONS,
        enabled: on && agentId !== null,
    })
    const failure = useSearchFailure(search)
    const entries = useSessionEntries(projectURL, sessionsOf(search), {withAgent: false})
    if (failure) return {results: {kind: "failed", ...failure}, busy: false}
    if (search.kind !== "ready") return {results: {kind: "loading"}, busy: false}
    const {word, busy} = search
    if (entries.length) {
        const heading = t(word ? "sidebar.sessions" : "sidebar.heading.recent")
        return {results: {kind: "ready", groups: [{key: "sessions", heading, entries}]}, busy}
    }
    if (!word) return {results: {kind: "none", text: t("sidebar.noSessions")}, busy}
    const next = {
        key: "everything",
        label: t("shell.search.everythingFor", {search: word}),
        icon: <MagnifyingGlassIcon size={16} />,
        onSelect: onSearchEverything,
    }
    return {
        results: {
            kind: "none",
            text: t("shell.search.builderNone", {search: word}),
            next: SIDEBAR_FEATURES.searchEverything ? next : undefined,
        },
        busy,
    }
}

/** Sessions, agents, pages and New agent. */
const useEverythingResults = ({projectURL, text, on}: ScopeOptions): ScopeResults => {
    const t = useT(searchCatalog, sidebarCatalog)
    const typed = text.trim()
    const search = useSessionSearch(text, {
        limit: typed ? SESSIONS : RECENT_SESSIONS,
        enabled: on,
    })
    const failure = useSearchFailure(search) ?? undefined
    const entries = useSessionEntries(projectURL, sessionsOf(search), {withAgent: true})
    const others = useEverythingGroups(projectURL, typed.toLowerCase(), on)
    if (search.kind === "loading") return {results: {kind: "loading"}, busy: false}
    const busy = search.kind === "ready" && search.busy
    const heading = t(typed ? "sidebar.sessions" : "sidebar.heading.recent")
    const groups = [{key: "sessions", heading, entries}, ...others]
    if (groups.some((group) => group.entries.length))
        return {results: {kind: "ready", groups, failure}, busy}
    if (failure) return {results: {kind: "failed", ...failure}, busy}
    // Not "nothing" while the sessions are on their way.
    if (busy) return {results: {kind: "loading"}, busy}
    return {
        results: {kind: "none", text: t("shell.search.nothingMatches", {search: typed})},
        busy,
    }
}

/** The open search: one window, so a step from the builder's sessions to everything keeps the focus. */
export const SearchResultsWindow = ({
    projectURL,
    search: {scope, text},
    onChange,
}: {
    projectURL: string
    search: OpenSearch
    onChange: (search: OpenSearch | null) => void
}) => {
    const t = useT(searchCatalog, sidebarCatalog)
    const router = useRouter()
    const inBuilder = scope === "builder"
    const builder = useBuilderResults({
        projectURL,
        text,
        on: inBuilder,
        onSearchEverything: () => onChange({scope: "everything", text}),
    })
    const everything = useEverythingResults({projectURL, text, on: !inBuilder})
    const {results, busy} = inBuilder ? builder : everything
    const toEverything = SIDEBAR_FEATURES.searchEverything
        ? {
              keys: shortcutFaces({modifiers: ["mod"], key: "K"}),
              label: t("shell.search.everything"),
          }
        : null
    return (
        <SearchWindow
            title={t(inBuilder ? "sidebar.searchSessions" : "shell.search.title")}
            placeholder={t(inBuilder ? "sidebar.searchSessions" : "shell.search.placeholder")}
            text={text}
            onTextChange={(next) => onChange({scope, text: next})}
            results={results}
            busy={busy}
            hint={inBuilder ? toEverything : {keys: ["Esc"], label: t("shell.search.close")}}
            onClose={() => onChange(null)}
            onNavigate={(href) => void router.push(href)}
        />
    )
}
