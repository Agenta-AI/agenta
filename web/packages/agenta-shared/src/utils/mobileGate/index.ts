/**
 * Pure core deciding which app a request gets: the DEVICE gate and the CLASSIC-MODE gate
 * (a cookie, since request-time code cannot read the localStorage preference) each send to `/m`.
 */

import {SESSION_QUERY_PARAM} from "../sessionParam"

export const MOBILE_OPTOUT_COOKIE = "agenta-mobile-optout"
export const MOBILE_OPTIN_COOKIE = "agenta-mobile-optin"
/**
 * Set by the mobile app right before it sends the browser to an OIDC provider,
 * and cleared by /m/auth/callback. Providers only ever redirect to the ONE
 * registered URI (the desktop `/auth/callback/<providerId>`), so this cookie is
 * how the desktop gate knows a landing callback belongs to the mobile app and
 * must be handed to /m — where the OAuth state lives in the same-origin
 * sessionStorage. Short-lived (see MOBILE_AUTH_CALLBACK_MAX_AGE).
 */
export const MOBILE_AUTH_CALLBACK_COOKIE = "agenta-mobile-auth-callback"
/** 10 minutes — matches SuperTokens' own OAuth state expiry. */
export const MOBILE_AUTH_CALLBACK_MAX_AGE = 60 * 10
/**
 * The user's "Classic mode" preference, mirrored from localStorage by both apps so it is
 * readable at request time. `"1"` = classic on (desktop), `"0"` = classic off (`/m`).
 *
 * Absent means UNKNOWN, never "off": the preference is per-browser, so a user who has not
 * loaded either app since this shipped, or who cleared their site data, has no cookie — and
 * bouncing them on a guess would move people who never chose the simplified experience.
 */
export const CLASSIC_MODE_COOKIE = "agenta-classic-mode"

/**
 * Published while Developer Mode opens in `/m` (`"1"`: Developer Mode on, "Use classic app" off), absent
 * otherwise. The middleware reads only cookies, and `agenta-classic-mode` says "0" for a
 * simplified user too, whose `/m` hides the developer views. This cookie is how the gate knows
 * the developer views are there, so a `/w` developer link can go to the `/m` page that shows it.
 */
export const BETA_DEVELOPER_MODE_COOKIE = "agenta-beta-developer-mode"

/** Reserved query param: `view=desktop` | `view=mobile` set the escape cookies. */
export const VIEW_PARAM = "view"
/** 180 days, in seconds. */
export const GATE_COOKIE_MAX_AGE = 60 * 60 * 24 * 180

export interface GateInput {
    /** `nextUrl.pathname`, WITHOUT the app basePath (`/m` already stripped). */
    pathname: string
    /** `nextUrl.search` including the leading `?`, or "". */
    search: string
    method: string
    /** Case-insensitive header getter (NextRequest headers already are). */
    header: (name: string) => string | null
    cookie: (name: string) => string | undefined
}

export type GateDecision =
    | {kind: "pass"}
    | {kind: "redirect"; location: string}
    | {kind: "set-cookie-redirect"; cookie: string; clearCookie: string; location: string}

/** UA fallback for browsers that send no client hints (Safari, Firefox). */
const MOBILE_UA_RE = /Android|iPhone|iPod|iPad|webOS|BlackBerry|IEMobile|Opera Mini|Mobile/i

export function isMobileDevice(header: GateInput["header"]): boolean {
    const hint = header("sec-ch-ua-mobile")
    if (hint === "?1") return true
    if (hint === "?0") return false
    return MOBILE_UA_RE.test(header("user-agent") ?? "")
}

/** Only gate top-level document navigations — never assets, fetches, or POSTs. */
export function isDocumentNavigation(input: Pick<GateInput, "method" | "header">): boolean {
    if (input.method !== "GET" && input.method !== "HEAD") return false
    const dest = input.header("sec-fetch-dest")
    if (dest) return dest === "document"
    return (input.header("accept") ?? "").includes("text/html")
}

/**
 * Desktop routes that must never redirect to /m (design.md documented
 * exceptions). /auth now maps to the mobile sign-in (→ /m/auth), EXCEPT
 * /auth/callback: an OAuth/SSO redirect landing must never be bounced mid-flow,
 * because the redirect URI is fixed at the provider. When the mobile app started
 * the flow (MOBILE_AUTH_CALLBACK_COOKIE) the landing is forwarded to the mirror
 * page under /m instead — see decideDesktopGate. /post-signup and
 * /workspaces/accept stay on the desktop while it runs.
 */
const AUTH_CALLBACK_RE = /^\/auth\/callback(\/|$)/

const AUTH_RE = /^\/auth(\/|$)/

/** The `/m` screen that accepts an invite; the invite itself waits in browser storage. */
const INVITE_ROUTE_RE = /^\/invite\/?$/

/** An emailed invite: `/auth` with a one-time token and its organization. A reset link has neither the path nor the organization. */
export function isInviteLink(pathname: string, search: string): boolean {
    if (!/^\/auth\/?$/.test(pathname)) return false
    const params = new URLSearchParams(search)
    return Boolean(params.get("token") && params.get("organization_id"))
}

/** The reset password page; only `/m` has it. */
const RESET_PASSWORD_ROUTE_RE = /^\/auth\/reset-password\/?$/

/** A SuperTokens password reset link (`website_base_path` + `/reset-password?token=`). */
export function isResetPasswordLink(pathname: string, search: string): boolean {
    if (!RESET_PASSWORD_ROUTE_RE.test(pathname)) return false
    return Boolean(new URLSearchParams(search).get("token"))
}

/**
 * Any other `/auth` link carrying a one-time `token` completes where it landed. The desktop gate
 * forwards invite and reset links before it reaches this check.
 */
export function isTokenBearingAuthLink(pathname: string, search: string): boolean {
    if (!AUTH_RE.test(pathname)) return false
    return Boolean(new URLSearchParams(search).get("token"))
}

/**
 * An `/auth` link carrying `auth_error` completes on desktop, for the same reason as a token: the
 * param IS the payload. `web/oss/src/lib/api/assets/axiosConfig.ts` redirects a 403 here so the
 * user can finish required SSO or social re-authentication, and the desktop auth page reads it.
 */
export function isPolicyAuthLink(pathname: string, search: string): boolean {
    if (!AUTH_RE.test(pathname)) return false
    return Boolean(new URLSearchParams(search).get("auth_error"))
}

const DESKTOP_EXCEPTIONS = [AUTH_CALLBACK_RE, /^\/post-signup(\/|$)/, /^\/workspaces\/accept(\/|$)/]

/**
 * Routes that finish where they landed, whatever any gate would prefer: an OAuth callback, the
 * post-signup survey, an invite acceptance, and any `/auth` link carrying a one-time token or a
 * policy error. The desktop gate forwards an invite link before this list. One list, so the
 * middleware and the client-side redirect cannot disagree.
 */
export function isDesktopOnlyLink(pathname: string, search: string): boolean {
    if (DESKTOP_EXCEPTIONS.some((re) => re.test(pathname))) return true
    return isTokenBearingAuthLink(pathname, search) || isPolicyAuthLink(pathname, search)
}

/** The website "Use it for free" param, also the in-app create surface's pre-selection. */
export const TEMPLATE_QUERY_PARAM = "template"

const PROJECT_PATH_RE = /^\/w\/([^/]+)\/p\/([^/]+)(?:\/(.*))?$/

/**
 * Desktop sub-paths under `/apps` that are NOT an agent id — they must not be read as one.
 * `/apps/archived` is the archived list, `/apps/agent-templates` the template gallery.
 */
const APPS_RESERVED = new Set(["archived", "agent-templates"])

/** Strips leading and trailing `/`. A loop, not a regex: `/\/+$/` backtracks on long `/` runs. */
const trimSlashes = (value: string) => {
    let start = 0
    let end = value.length
    while (start < end && value[start] === "/") start++
    while (end > start && value[end - 1] === "/") end--
    return value.slice(start, end)
}

/** `?template=<key>` when the URL carries a website template link, else "". */
const templateQueryFrom = (search: string): string => {
    const templateKey = new URLSearchParams(search).get(TEMPLATE_QUERY_PARAM)?.trim()
    return templateKey ? `?${TEMPLATE_QUERY_PARAM}=${encodeURIComponent(templateKey)}` : ""
}

export interface MobileRouteOptions {
    /**
     * Developer Mode opens in `/m`: `/m` shows the developer views, so the `/w` pages they rebuild
     * map to them. Off, `/m` has none of them and every app page collapses to the agent screen.
     */
    developerViews?: boolean
}

/**
 * `/w` project pages that a developer view of `/m` rebuilds, as `/m` paths relative to the
 * project, or `null` for a sub-page `/m` has no view for. The one place that lists them: when
 * `/m` moves a view, change it here and in {@link developerAppRoute}.
 */
const developerProjectRoute = (segments: string[]): string | null => {
    const [head, first, second] = segments
    switch (head) {
        case "prompts":
            return first ? null : "/prompts"
        case "evaluations":
            if (!first) return "/evaluations"
            return first === "results" && second && second !== "compare" && !segments[3]
                ? `/evaluations/results/${second}`
                : null
        case "testsets":
            return segments.length > 2 ? null : `/testsets${first ? `/${first}` : ""}`
        case "evaluators":
            return first === "archived" && !second
                ? "/evaluators/archived"
                : first
                  ? null
                  : "/evaluators"
        case "annotations":
            return segments.length > 2 ? null : `/annotations${first ? `/${first}` : ""}`
        default:
            return null
    }
}

/**
 * `/w` app pages (`/apps/<id>/<section>`) as `/m` paths relative to the project: the same
 * `/apps/<id>/<section>` pages, which Developer Mode in `/m` has. Overview and playground tell a
 * prompt app from an agent themselves and send an agent to its own screen. A `switch`, not a lookup by name: `section` is user
 * input. `undefined` means the section has no view of its own; `null`, no `/m` page.
 */
const developerAppRoute = (
    section: string,
    appId: string,
    [kind, evaluationId, extra]: string[],
): string | null | undefined => {
    switch (section) {
        case "overview":
            return `/apps/${appId}/overview`
        case "playground":
            return `/apps/${appId}/playground`
        case "variants":
            return `/apps/${appId}/variants`
        case "deployments":
            return `/apps/${appId}/variants?tab=deployments`
        case "endpoints":
            return `/apps/${appId}/endpoints`
        case "traces":
            return `/apps/${appId}/traces`
        case "evaluations":
            if (!kind) return `/apps/${appId}/evaluations`
            return kind === "results" && evaluationId && evaluationId !== "compare" && !extra
                ? `/evaluations/results/${evaluationId}`
                : null
        default:
            return undefined
    }
}

/**
 * Desktop URL → the `/m` route that shows the same thing, or `null` when `/m` has no such
 * screen (evaluations, test sets, prompts, evaluators, annotations, the registry).
 *
 * Null is a real answer, not a failure: the classic-mode gate leaves those on the desktop app
 * rather than dumping the user somewhere unrelated. The device gate treats it as "/m root",
 * because a phone cannot use those pages either way — see {@link mapDesktopToMobile}.
 *
 * With `developerViews`, the pages the developer views rebuild are not null: see
 * {@link MobileRouteOptions}.
 */
export function mobileRouteFor(
    pathname: string,
    search: string,
    {developerViews = false}: MobileRouteOptions = {},
): string | null {
    // The query is the payload of an `/auth` link (token, policy error, OAuth code): keep it.
    if (AUTH_RE.test(pathname)) {
        const page =
            RESET_PASSWORD_ROUTE_RE.test(pathname) || AUTH_CALLBACK_RE.test(pathname)
                ? pathname
                : "/auth"
        return `/m${page}${search}`
    }

    // An invite opened on the desktop: `/m` takes it through its sign-in, like an emailed invite.
    if (/^\/workspaces\/accept\/?$/.test(pathname)) {
        return new URLSearchParams(search).get("token") ? `/m/auth${search}` : "/m/invite"
    }

    // A website template link (`?template=`) rides along: `/m` opens that template's setup step.
    const templateKey = new URLSearchParams(search).get(TEMPLATE_QUERY_PARAM)?.trim()
    const templateQuery = templateQueryFrom(search)

    // The mobile root resolves last-used workspace/project (same resolution as post-login).
    if (/^\/w(\/[^/]+(\/p\/?)?)?\/?$/.test(pathname)) return `/m/${templateQuery}`

    const match = pathname.match(PROJECT_PATH_RE)
    if (!match) return null

    const [, ws, proj, tail] = match
    const base = `/m/w/${ws}/p/${proj}`
    const rest = trimSlashes(tail ?? "")
    const segments = rest.split("/")
    const [head, first, second] = segments
    const params = new URLSearchParams(search)

    // The project root and /apps are both the home screen.
    if (!head || head === "apps") {
        if (head !== "apps" || !first) {
            return templateKey ? `${base}/agents/new${templateQuery}` : `${base}/apps`
        }

        if (first === "agent-templates") {
            return second ? `${base}/templates/${second}` : `${base}/templates`
        }
        if (APPS_RESERVED.has(first)) return null

        // `/m` has no playground route for an agent: a session's page IS the playground, and
        // `?agent=` names the agent for a session whose turns cannot yet.
        const sessionId = params.get(SESSION_QUERY_PARAM)
        if (second === "playground" && sessionId) {
            return `${base}/sessions/${encodeURIComponent(sessionId)}?agent=${first}`
        }
        if (developerViews) {
            const appRoute = developerAppRoute(
                second || "overview",
                encodeURIComponent(first),
                segments.slice(3),
            )
            // A section with no view of its own (sessions, ...) still lands on the app's screen.
            // The playground's own selection rides along: both apps read `?revisions=`.
            const revisions = second === "playground" ? params.get("revisions") : null
            const deployments = second === "variants" && params.get("tab") === "deployments"
            const selection = revisions
                ? `?revisions=${encodeURIComponent(revisions)}`
                : deployments
                  ? "?tab=deployments"
                  : ""
            if (appRoute !== undefined) return appRoute ? `${base}${appRoute}${selection}` : null
        }
        // Every other app-scoped desktop page (playground, overview, sessions, deployments…)
        // collapses to the agent's own screen — the only agent surface `/m` has.
        return `${base}/agents/${first}`
    }

    if (head === "agents") {
        if (!first) return `${base}/agents`
        return first === "archived" ? null : `${base}/agents/${first}`
    }

    if (head === "sessions") {
        return first ? `${base}/sessions/${encodeURIComponent(first)}` : `${base}/sessions`
    }

    if (head === "observability" && !first) {
        // ?session={id} is the observability drawer's own param (web/oss/src/state/url/session.ts),
        // distinct from SESSION_QUERY_PARAM — land in that session's chat.
        const drawerSession = params.get("session")
        if (drawerSession) return `${base}/sessions/${encodeURIComponent(drawerSession)}`
        // `/m` opens the trace drawer from the same `trace` and `span` params (SDK trace links).
        const drawer = new URLSearchParams()
        for (const key of ["trace", "span"]) {
            const value = params.get(key)
            if (value) drawer.set(key, value)
        }
        const drawerQuery = drawer.toString()
        return `${base}/observability${drawerQuery ? `?${drawerQuery}` : ""}`
    }

    if (head === "settings" && !first) {
        // `/m` Settings reads the same `tab` keys and falls back for one it does not have.
        const tab = params.get("tab")
        // The pack picker opens from Billing on the desktop and from Credits in `/m`.
        if (tab === "billing" && params.get("buy_credits") === "1") {
            return `${base}/settings?tab=credits&buy_credits=1`
        }
        return tab ? `${base}/settings?tab=${encodeURIComponent(tab)}` : `${base}/settings`
    }

    if (developerViews) {
        const route = developerProjectRoute(segments)
        if (route) return `${base}${route}`
    }

    return null
}

/**
 * Desktop URL → mobile equivalent for the DEVICE gate, which is total: a phone gets `/m` even
 * for a page `/m` does not mirror, because the desktop page is unusable there regardless.
 */
export function mapDesktopToMobile(
    pathname: string,
    search: string,
    options?: MobileRouteOptions,
): string {
    // The `/m` root still opens a website template link (`/?template=`) on its setup step.
    return mobileRouteFor(pathname, search, options) ?? `/m/${templateQueryFrom(search)}`
}

/** `/m` app pages with the same path in `/w`. */
const APP_PAGES = new Set([
    "overview",
    "playground",
    "variants",
    "endpoints",
    "evaluations",
    "traces",
])

/**
 * Mobile URL (basePath already stripped) → the desktop route showing the same thing, or `null`
 * when nothing better than the desktop root applies.
 *
 * The inverse of {@link mobileRouteFor}, and the destination when a user turns Classic mode back
 * on from inside `/m` — landing them on the desktop equivalent of the page they were reading,
 * rather than at the top of the app.
 */
export function desktopRouteFor(pathname: string, search = ""): string | null {
    if (/^\/auth(\/|$)/.test(pathname)) return "/auth"

    const match = pathname.match(PROJECT_PATH_RE)
    if (!match) return null

    const [, ws, proj, tail] = match
    const base = `/w/${ws}/p/${proj}`
    const rest = trimSlashes(tail ?? "")
    const [head, first, second] = rest.split("/")
    const params = new URLSearchParams(search)

    if (!head || head === "apps") {
        if (!first) return `${base}/apps`
        if (first === "archived") return second ? null : `${base}/apps/archived`
        // The app pages are the same path on both sides; Registry keeps its Deployments tab.
        if (!APP_PAGES.has(second ?? "") || rest.split("/")[3]) return null
        const deployments = second === "variants" && params.get("tab") === "deployments"
        return `${base}/apps/${first}/${second}${deployments ? "?tab=deployments" : ""}`
    }

    // The developer views `/m` rebuilt. Project pages that take the app as `?app=` are app pages
    // on the desktop; without the app there is no desktop page to name.
    // `?app=` is decoded user input: encode it into one path segment, and refuse the dot
    // segments `encodeURIComponent` leaves alone.
    const rawAppId = params.get("app")
    const appId =
        rawAppId && rawAppId !== "." && rawAppId !== ".." ? encodeURIComponent(rawAppId) : null
    if (head === "variants" && !first) return appId ? `${base}/apps/${appId}/variants` : null
    if (head === "endpoints" && !first) return appId ? `${base}/apps/${appId}/endpoints` : null
    if (head === "evaluations" && !first) {
        return appId ? `${base}/apps/${appId}/evaluations` : `${base}/evaluations`
    }
    if (head === "evaluations" && first === "results" && second && !rest.split("/")[3]) {
        return `${base}/evaluations/results/${second}`
    }
    if (head === "prompts" && !first) return `${base}/prompts`
    if (head === "testsets" && !second) return `${base}/testsets${first ? `/${first}` : ""}`
    if (head === "evaluators" && !second && (!first || first === "archived")) {
        return `${base}/evaluators${first ? `/${first}` : ""}`
    }
    if (head === "annotations" && !second) return `${base}/annotations${first ? `/${first}` : ""}`

    if (head === "agents") return first ? `${base}/apps/${first}/playground` : `${base}/agents`

    if (head === "templates") {
        return first ? `${base}/apps/agent-templates/${first}` : `${base}/apps/agent-templates`
    }

    if (head === "sessions") {
        if (!first) return `${base}/sessions`
        // A session opens as a tab on its agent's playground; `?agent=` is the only place the
        // mobile URL names that agent. Without it, the observability drawer still shows the
        // session — it needs no agent to open one.
        const agentId = new URLSearchParams(search).get("agent")
        return agentId
            ? `${base}/apps/${encodeURIComponent(agentId)}/playground?${SESSION_QUERY_PARAM}=${encodeURIComponent(first)}`
            : `${base}/observability?session=${encodeURIComponent(first)}`
    }

    if (head === "observability" && !first && appId) return `${base}/apps/${appId}/traces`

    if ((head === "observability" || head === "settings") && !first) return `${base}/${head}`

    return null
}

/** The same map for the Classic mode return from /m, which must always name somewhere to go. */
export function mapMobileToDesktop(pathname: string, search = ""): string {
    return desktopRouteFor(pathname, search) ?? "/w"
}

function stripViewParam(pathname: string, search: string): string {
    const params = new URLSearchParams(search)
    params.delete(VIEW_PARAM)
    const qs = params.toString()
    return qs ? `${pathname}?${qs}` : pathname
}

/**
 * SuperTokens' cookie-mode session cookies that reach a page request (both on path `/`). Either
 * one means a session exists; the gate never validates it, the app does that after it loads.
 */
const SESSION_COOKIES = ["sAccessToken", "sFrontToken"]

/**
 * Where a signed-out visitor with no Classic mode preference signs in, or `null` to stay.
 *
 * Only the entry points move: bare `/w` (where `/` redirects) and `/auth`. A deep link keeps the
 * desktop sign-in, which returns the user to it (`?redirectToPath=`); `/m`'s sign-in always lands
 * on its home screen. A website template link goes to the `/m` root, which keeps the key across
 * sign-in; `/m/auth` would drop it.
 */
const signedOutEntryRoute = (pathname: string, search: string): string | null => {
    if (/^\/w\/?$/.test(pathname)) {
        const templateQuery = templateQueryFrom(search)
        return templateQuery ? `/m/${templateQuery}` : "/m/auth"
    }
    if (AUTH_RE.test(pathname) && !new URLSearchParams(search).has("redirectToPath")) {
        return "/m/auth"
    }
    return null
}

const gateOptions = (input: GateInput): MobileRouteOptions => ({
    developerViews: input.cookie(BETA_DEVELOPER_MODE_COOKIE) === "1",
})

/** Forward gate: runs in the DESKTOP apps. Sees no /m traffic behind Traefik. */
export function decideDesktopGate(input: GateInput): GateDecision {
    try {
        // `?view=desktop` outranks everything below, including the callback handback: it is the
        // user saying "keep me here", and it must still win now that the callback check runs
        // before the flag.
        const wantsDesktop = new URLSearchParams(input.search).get(VIEW_PARAM) === "desktop"

        // A provider redirect the MOBILE app started has to reach /m. The cookie is an explicit intent set by /m moments earlier,
        // not a device heuristic, and the OAuth state lives in /m's same-origin sessionStorage.
        // Gating this would strand a mobile SSO sign-in on the desktop route, where the state it
        // needs does not exist.
        if (
            !wantsDesktop &&
            isDocumentNavigation(input) &&
            AUTH_CALLBACK_RE.test(input.pathname) &&
            input.cookie(MOBILE_AUTH_CALLBACK_COOKIE)
        ) {
            return {kind: "redirect", location: `/m${input.pathname}${input.search}`}
        }

        if (!isDocumentNavigation(input)) return {kind: "pass"}

        // Escape hatch: "View desktop site" links carry ?view=desktop. It opts out of BOTH
        // reasons to bounce — a user asking to stay here does not care which one sent them.
        if (wantsDesktop) {
            return {
                kind: "set-cookie-redirect",
                cookie: MOBILE_OPTOUT_COOKIE,
                clearCookie: MOBILE_OPTIN_COOKIE,
                location: stripViewParam(input.pathname, input.search),
            }
        }

        // Before the opt-out and Classic mode: invites join through /m, and the link lives 7 days.
        if (isInviteLink(input.pathname, input.search)) {
            return {kind: "redirect", location: `/m/auth${input.search}`}
        }
        // Same for a password reset link: only /m has the page that takes the token.
        if (isResetPasswordLink(input.pathname, input.search)) {
            return {kind: "redirect", location: `/m/auth/reset-password${input.search}`}
        }

        // The mobile-started callback is handled above, before the flag.
        if (isDesktopOnlyLink(input.pathname, input.search)) return {kind: "pass"}
        if (input.cookie(MOBILE_OPTOUT_COOKIE)) return {kind: "pass"}

        // Classic mode ON is the user asking for the desktop app in as many words, through a
        // switch that exists to bring them here. It outranks the device heuristic, which is only
        // ever a guess about what they want. Without this the two fight and /m wins every time:
        // the switch sends them to /w, the device check sends them back, and on a phone there is
        // no way out of `/m` at all.
        const wantsClassic = input.cookie(CLASSIC_MODE_COOKIE) === "1"

        // Device: a phone gets /m for anything, mapped or not.
        if (!wantsClassic && isMobileDevice(input.header)) {
            return {
                kind: "redirect",
                location: mapDesktopToMobile(input.pathname, input.search, gateOptions(input)),
            }
        }

        // Signed out, no preference: the cookie is only written after a sign-in, so without
        // this a new visitor signs up on the desktop app and never sees /m's onboarding.
        if (
            !input.cookie(CLASSIC_MODE_COOKIE) &&
            !SESSION_COOKIES.some((name) => input.cookie(name))
        ) {
            const location = signedOutEntryRoute(input.pathname, input.search)
            if (location) return {kind: "redirect", location}
        }

        // Preference: Classic mode off means live in /m — but only for pages /m actually has.
        if (input.cookie(CLASSIC_MODE_COOKIE) === "0") {
            const location = mobileRouteFor(input.pathname, input.search, gateOptions(input))
            if (location) return {kind: "redirect", location}
        }

        return {kind: "pass"}
    } catch {
        // Design rule: the gate never hard-fails — ambiguity falls through.
        return {kind: "pass"}
    }
}

/**
 * Reverse direction: runs in the MOBILE app. Sees only /m traffic behind Traefik.
 *
 * It never looks at the device: a desktop browser may open /m. It only returns a user who
 * turned Classic mode on to the desktop app.
 */
export function decideMobileGate(input: GateInput): GateDecision {
    try {
        if (!isDocumentNavigation(input)) return {kind: "pass"}

        // Escape hatch: "Open mobile version" links carry ?view=mobile.
        if (new URLSearchParams(input.search).get(VIEW_PARAM) === "mobile") {
            return {
                kind: "set-cookie-redirect",
                cookie: MOBILE_OPTIN_COOKIE,
                clearCookie: MOBILE_OPTOUT_COOKIE,
                location: stripViewParam(input.pathname, input.search),
            }
        }

        // An OAuth landing completes wherever it lands — bouncing it drops the
        // one-time code and strands the flow.
        if (AUTH_CALLBACK_RE.test(input.pathname)) return {kind: "pass"}
        // Same for an invite or a reset link: the desktop route for either would drop the token.
        if (
            INVITE_ROUTE_RE.test(input.pathname) ||
            isInviteLink(input.pathname, input.search) ||
            RESET_PASSWORD_ROUTE_RE.test(input.pathname)
        ) {
            return {kind: "pass"}
        }
        if (input.cookie(MOBILE_OPTIN_COOKIE)) return {kind: "pass"}

        // The desktop gate ranks Classic mode above the device heuristic (`wantsClassic`), so a
        // user who asked for the full app is returned to it, phone included.
        if (input.cookie(CLASSIC_MODE_COOKIE) === "1") {
            return {kind: "redirect", location: mapMobileToDesktop(input.pathname, input.search)}
        }
        return {kind: "pass"}
    } catch {
        return {kind: "pass"}
    }
}
