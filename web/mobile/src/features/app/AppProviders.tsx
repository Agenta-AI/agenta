import type {PropsWithChildren} from "react"

import {AgentActionHost} from "@agenta/entity-ui/agent-actions"
import {EntityModalsProvider} from "@agenta/entity-ui/modals"
import {configureAgentaSdk} from "@agenta/sdk/config"
import {ProjectWatch} from "@agenta/sessions/watch"
import {SessionDeleteHost} from "@agenta/sessions-ui/delete-host"
import {schedulePersistedQueryGc} from "@agenta/shared/api/persist"

import {AgentExportHost} from "@/features/agents/AgentExportHost"
import {Analytics} from "@/features/analytics/Analytics"
import {SessionShareHost} from "@/features/chat/SessionShareHost"
import {isEmbedPath} from "@/features/embed/embedRoute"
import {ensureAuthInit, tryRefreshSession} from "@/lib/auth"
import {getApiUrl} from "@/lib/env"

import {AuthGate} from "./AuthGate"
import {BareProviders} from "./BareProviders"
import {ContextSync} from "./ContextSync"
import {registerExecutionHeaders} from "./executionHeaders"
import {LanguageSync} from "./LanguageSync"
import {PostAuthLoader} from "./PostAuthLoader"

// Module scope, like the desktop _app: __env.js is beforeInteractive, so
// window.__env is already populated when this module first evaluates.
configureAgentaSdk({host: getApiUrl()})
// Install the SuperTokens fetch interceptor before any API call — it is what
// transparently refreshes an expired access token on 401 (desktop parity);
// without it only fetchProjects' explicit retry path could heal a 401.
// Not on the embed widget: it has no login, and its 401s must not refresh a session.
if (typeof window === "undefined" || !isEmbedPath(window.location.pathname)) ensureAuthInit()
// Without it, expired and stale-buster IndexedDB entries are never swept.
schedulePersistedQueryGc()
// Before any page renders, so the first run after a cold load already sends the header.
registerExecutionHeaders()

export const AppProviders = ({children}: PropsWithChildren) => (
    <BareProviders>
        <ContextSync />
        <LanguageSync />
        <Analytics />
        {/* The project's only live revalidation channel — without it every project list
            here waits out its stale time and a remount. */}
        <ProjectWatch refreshSession={tryRefreshSession} />
        <AuthGate />
        {/* useEntityActionDispatch throws without this; the modals stay unmounted
            until something dispatches, so nothing renders differently today. */}
        <EntityModalsProvider>{children}</EntityModalsProvider>
        <PostAuthLoader />
        {/* The chat Share dialog: the tab strip and every session row menu open it. */}
        <SessionShareHost />
        {/* The delete question of a session, from a row menu, the sidebar or a chat title. */}
        <SessionDeleteHost />
        {/* Rename and Archive of an agent, from every agent menu. */}
        <AgentActionHost />
        {/* The Export agent modal: the overview title, the roster menus and the session header open it. */}
        <AgentExportHost />
    </BareProviders>
)
