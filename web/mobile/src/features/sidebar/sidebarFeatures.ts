/**
 * Every part of the sidebar that can be switched off, in one place. A part that is off is not
 * drawn and its data is not read.
 */
export const SIDEBAR_FEATURES: Readonly<
    Record<
        | "agentHeadingActions"
        | "builder"
        | "builderSearch"
        | "credits"
        | "flyouts"
        | "help"
        | "invite"
        | "liveChat"
        | "moreMenu"
        | "newAgent"
        | "reorder"
        | "searchEverything"
        | "sessionFilter"
        | "sessionTree"
        | "sessions"
        | "theme"
        | "version"
        | "whatsNew",
        boolean
    >
> = {
    /** "New session" and "Open" on an agent's heading. */
    agentHeadingActions: true,
    /** The Builder: its page row, and its place in the headings and the filter. */
    builder: true,
    /** The search over the builder's sessions. */
    builderSearch: true,
    /** The credits row over Settings. */
    credits: true,
    /** The menus of the closed sidebar that open on hover. */
    flyouts: true,
    help: true,
    /** "Invite a teammate", in beta developer mode. */
    invite: true,
    liveChat: true,
    /** "More", and with it moving, hiding and resetting pages. */
    moreMenu: true,
    /** "+" on the Agents row. */
    newAgent: true,
    /** Moving pages, headings and sessions by drag or with Alt and the arrow keys. */
    reorder: true,
    /** ⌘K: sessions, agents and pages in one search. */
    searchEverything: true,
    sessionFilter: true,
    /** Sessions under the session that started them; off, they stand in the list like the others. */
    sessionTree: true,
    /** The session list under the pages and on the icon rail. The Sessions page stays. */
    sessions: true,
    /** The theme choice in the project menu. */
    theme: true,
    version: true,
    /** The releases and the update notice in the help menu. */
    whatsNew: true,
}
