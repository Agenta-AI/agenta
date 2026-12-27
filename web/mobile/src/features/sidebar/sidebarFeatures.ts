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
    /** The Builder page row. */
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
    sessionFilter: true,
    /** Sessions under the session that started them. */
    sessionTree: true,
    /** The session list under the pages. The Sessions page stays. */
    sessions: true,
    /** The theme choice in the project menu. */
    theme: true,
    version: true,
    /** The releases in the help menu. */
    whatsNew: true,
}
