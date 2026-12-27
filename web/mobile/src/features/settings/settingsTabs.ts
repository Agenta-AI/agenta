import {useMemo} from "react"

import type {SettingsAccess, SettingsTabKey} from "@agenta/settings"
import {
    isBillingEnabled,
    isMcpGatewayEnabled,
    isToolsEnabled,
    isWalletsEnabled,
} from "@agenta/shared/api"
import {useRouter} from "next/router"

import {useProjectPermissionState} from "../context/useProjectPermission"
import {useWalletSummary} from "../wallet/useWalletSummary"

import {useInstanceLicense} from "./useInstanceLicense"
import {useOrganizationOwner} from "./useOrganizationOwner"

/** Tabs this app has a page for. The rest are listed nowhere rather than dead-ending. */
export const AVAILABLE_SETTINGS_TABS: SettingsTabKey[] = [
    "llms",
    "tools",
    "secrets",
    "mcpEndpoints",
    "channels",
    "drives",
    "apiKeys",
    "serviceAccounts",
    "webhooks",
    "analytics",
    "credits",
    "billing",
    "workspace",
    "organizationGeneral",
    "projects",
    "organization",
    "auditLog",
    "license",
    "account",
    "preferences",
]

/** What the reader's role reaches here, with the waiting state of each check. */
interface RoleReach {
    projectId: string
    /** May read trace content, which the Analytics tab is made of. */
    analytics: {allowed: boolean; pending: boolean}
    /** Owns the organization, which Access & Security needs. */
    owner: {isOwner: boolean; pending: boolean}
    /** May list the project's service accounts. */
    serviceAccounts: {allowed: boolean; pending: boolean}
}

/** Read the role checks once, from the route, for the tab list and the tab guard alike. */
const useRoleReach = (): RoleReach => {
    const router = useRouter()
    const projectId = typeof router.query.project_id === "string" ? router.query.project_id : ""
    const workspaceId =
        typeof router.query.workspace_id === "string" ? router.query.workspace_id : ""
    return {
        projectId,
        analytics: useProjectPermissionState(projectId, "view_spans"),
        owner: useOrganizationOwner(workspaceId),
        serviceAccounts: useProjectPermissionState(projectId, "view_service_accounts"),
    }
}

/**
 * Read-only host for most tabs: it renders lists but brings none of the create/edit dialogs,
 * so those write affordances stay off. Tools and MCP servers are the exceptions — their
 * sections moved to `@agenta/settings-ui` and carry their own dialogs, so this app renders
 * the same surface the desktop does. Edition comes from the same env the desktop reads. Flags that
 * name a role's reach (Analytics, Access & Security) come from the backend check, so a reader never
 * opens a page whose every request the API would refuse; the rest are optimistic view flags.
 */
const useSettingsAccess = ({
    projectId,
    analytics,
    owner,
    serviceAccounts,
}: RoleReach): SettingsAccess => {
    // Feature gates come from the shared helpers the desktop uses, so a tab cannot be visible
    // here and hidden there.
    const billingEnabled = isBillingEnabled()
    const toolsEnabled = isToolsEnabled()
    const mcpGatewayEnabled = isMcpGatewayEnabled()
    const walletsEnabled = isWalletsEnabled()
    const walletEnforced = useWalletSummary(projectId, {poll: false}).data?.mode === "enforce"
    const {isInstanceAdmin} = useInstanceLicense(projectId)

    return useMemo(
        () => ({
            // Names the tab "Plan & billing" rather than "Usage" — this surface can change a
            // subscription, not only report against one.
            billingEnabled,
            canShowMcpEndpoints: mcpGatewayEnabled,
            canShowTools: toolsEnabled,
            canViewServiceAccounts: serviceAccounts.allowed,
            canViewEvents: true,
            // The API always runs the enterprise code path; the plan decides the features.
            isEE: true,
            // Analytics reads trace content, which a role without `view_spans` cannot read.
            canViewAnalytics: analytics.allowed,
            // Every role reads the plan and its limits; the controls on that page gate themselves.
            canViewBilling: true,
            // Access & Security changes organization flags, which only the owner may do.
            isOwner: owner.isOwner,
            walletsEnabled,
            walletEnforced,
            // The License tab is listed only for the instance admin; the API decides who that is.
            isInstanceAdmin,
        }),
        [
            analytics.allowed,
            serviceAccounts.allowed,
            billingEnabled,
            owner.isOwner,
            toolsEnabled,
            mcpGatewayEnabled,
            walletsEnabled,
            walletEnforced,
            isInstanceAdmin,
        ],
    )
}

/** The settings tabs this reader may see, for the tab list. */
export const useMobileSettingsAccess = (): SettingsAccess => useSettingsAccess(useRoleReach())

/** The tabs whose role check has not answered: whether they show is not known yet. */
export const usePendingSettingsTabs = (): ReadonlySet<SettingsTabKey> => {
    const {analytics, owner, serviceAccounts} = useRoleReach()
    return useMemo(
        () =>
            new Set<SettingsTabKey>([
                ...(analytics.pending ? (["analytics"] as const) : []),
                ...(serviceAccounts.pending ? (["serviceAccounts"] as const) : []),
                ...(owner.pending ? (["organization"] as const) : []),
            ]),
        [analytics.pending, owner.pending, serviceAccounts.pending],
    )
}

/** The route of one drive's page, which the Settings nav shows under Drives. */
export const isDrivePagePath = (pathname: string) => pathname.endsWith("/drives/[drive_slug]")

/** Where Settings opens with no `?tab=`, and where a tab this app cannot show falls back to. */
export const DEFAULT_MOBILE_SETTINGS_TAB: SettingsTabKey = "llms"

/**
 * The open tab, from `?tab=`. Anything this app cannot render — or that this deployment gates
 * off — falls back to AI providers.
 *
 * The value is read from `asPath`, not `router.query`: the Pages Router leaves `query` empty
 * until it is ready, so a deep link to a tab rendered the fallback for a frame first.
 */
export const useActiveSettingsTab = (): SettingsTabKey => {
    const router = useRouter()
    const reach = useRoleReach()
    const access = useSettingsAccess(reach)

    // A drive's own page sits under Drives.
    if (isDrivePagePath(router.pathname)) return "drives"

    const fromQuery = typeof router.query.tab === "string" ? router.query.tab : null
    const fromPath = router.asPath.split("?")[1]
        ? new URLSearchParams(router.asPath.split("?")[1]).get("tab")
        : null
    const asked = fromQuery ?? fromPath
    // The wallet's debug tab folded into Credits; old links land there.
    const requested = asked === "walletUsage" ? "credits" : asked

    if (!AVAILABLE_SETTINGS_TABS.includes(requested as SettingsTabKey))
        return DEFAULT_MOBILE_SETTINGS_TAB
    if (requested === "tools" && !access.canShowTools) return DEFAULT_MOBILE_SETTINGS_TAB
    // Analytics reads trace content: a role without it would see an empty page of refusals. The
    // tab holds while the check is in flight, so a reader who may open it is never bounced.
    if (requested === "analytics" && !access.canViewAnalytics && !reach.analytics.pending)
        return DEFAULT_MOBILE_SETTINGS_TAB
    if (
        requested === "serviceAccounts" &&
        !access.canViewServiceAccounts &&
        !reach.serviceAccounts.pending
    )
        return DEFAULT_MOBILE_SETTINGS_TAB
    // Access & Security belongs to the organization owner; it holds while ownership is unknown.
    if (requested === "organization" && !access.isOwner && !reach.owner.pending)
        return DEFAULT_MOBILE_SETTINGS_TAB
    if (requested === "credits" && !access.walletsEnabled) return DEFAULT_MOBILE_SETTINGS_TAB
    // A deployment serving no MCP gateway refuses every route behind this tab, so a deep
    // link to it would render a surface whose every action fails.
    if (requested === "mcpEndpoints" && !access.canShowMcpEndpoints)
        return DEFAULT_MOBILE_SETTINGS_TAB
    // Open to every reader without billing, so an activation link tells a reader who is not the
    // instance admin why nothing happened; the page itself holds no data for them.
    if (requested === "license" && access.billingEnabled) return DEFAULT_MOBILE_SETTINGS_TAB
    return requested as SettingsTabKey
}
