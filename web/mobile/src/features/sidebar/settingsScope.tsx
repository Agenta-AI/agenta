import {useMemo} from "react"

import {useT, type CatalogKey} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {
    SidebarPage,
    SidebarScope,
    SidebarSection,
    SidebarSelection,
    SidebarView,
} from "@agenta/navigation/sidebar"
import {
    getSettingsSidebarIcon,
    getSettingsSidebarTabs,
    isSettingsTabKey,
    SETTINGS_SCOPES,
    type SettingsScopeKey,
    type SettingsTabKey,
} from "@agenta/settings"
import {SignOutIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {isProjectPath, projectSwitchUrl} from "@/lib/context"
import {withMobileSettingsLabels} from "@/lib/integrationsCopy"

import {useLogout} from "../auth/useLogout"
import {lastNonSettingsPathAtom} from "../nav/lastNonSettingsPath"
import {settingsTabQuery} from "../settings/settingsTabQuery"
import {
    AVAILABLE_SETTINGS_TABS,
    isDrivePagePath,
    useActiveSettingsTab,
    useMobileSettingsAccess,
    usePendingSettingsTabs,
} from "../settings/settingsTabs"

import {InnerHeader} from "./InnerHeader"
import {sidebarPlace} from "./place"
import {SettingsFooter} from "./SidebarFooter"

/** The names the sidebar writes in its own words. */
const TITLES: Partial<Record<SettingsTabKey, CatalogKey<typeof sidebarCatalog>>> = {
    account: "sidebar.settings.profile",
    apiKeys: "sidebar.settings.apiKeys",
    mcpEndpoints: "sidebar.settings.mcps",
}

const LOG_OUT = "log-out"

/** A phone has the account first: its project sheet has no account of its own. */
const PHONE_SCOPES = [
    ...SETTINGS_SCOPES.filter(({key}) => key === "personal"),
    ...SETTINGS_SCOPES.filter(({key}) => key !== "personal"),
]

/** Settings takes the sidebar over: its pages in four groups. */
export const createSettingsScope = (workspaceId: string, projectId: string): SidebarScope => {
    const place = sidebarPlace(workspaceId, projectId)
    const {projectURL} = place
    const settingsURL = `${projectURL}/settings`

    const useSelection = (): SidebarSelection => {
        const router = useRouter()
        const logout = useLogout()
        return {
            mode: "controlled",
            selectedKey: useActiveSettingsTab(),
            onSelect: (key) => {
                if (key === LOG_OUT) return void logout()
                if (!isSettingsTabKey(key)) return
                // A drive has a page of its own, so a tab is a page change from there.
                if (isDrivePagePath(router.pathname)) {
                    void router.push(`${settingsURL}?tab=${key}`)
                    return
                }
                void router.replace(
                    {pathname: router.pathname, query: settingsTabQuery(router.query, key)},
                    undefined,
                    {shallow: true},
                )
            },
        }
    }

    const useSections = ({surface}: SidebarView): SidebarSection[] => {
        const t = useT(sidebarCatalog)
        const tNav = useT(navigationCatalog)
        const access = useMobileSettingsAccess()
        const pending = usePendingSettingsTabs()
        return useMemo(() => {
            const pages = new Map<SettingsScopeKey, SidebarPage[]>()
            for (const {key, scope, title, isHidden} of withMobileSettingsLabels(
                getSettingsSidebarTabs(access),
                tNav,
            )) {
                const waits = pending.has(key)
                if (!AVAILABLE_SETTINGS_TABS.includes(key) || (isHidden && !waits)) continue
                const words = TITLES[key]
                const page: SidebarPage = {
                    key,
                    title: words ? t(words) : title,
                    icon: getSettingsSidebarIcon(key),
                    link: `${settingsURL}?tab=${key}`,
                    pending: waits,
                }
                pages.set(scope, [...(pages.get(scope) ?? []), page])
            }
            const phone = surface === "phone"
            if (phone)
                pages.set("personal", [
                    ...(pages.get("personal") ?? []),
                    {
                        key: LOG_OUT,
                        title: t("sidebar.project.logout"),
                        icon: <SignOutIcon size={16} />,
                        danger: true,
                    },
                ])
            return (phone ? PHONE_SCOPES : SETTINGS_SCOPES).flatMap(
                ({key, titleKey}): SidebarSection[] => {
                    const items = pages.get(key)
                    if (!items) return []
                    const title =
                        key === "personal" ? t("sidebar.settings.account") : tNav(titleKey)
                    return [{kind: "pages", key: `settings-${key}`, title, items}]
                },
            )
        }, [access, pending, surface, t, tNav])
    }

    const Header = () => {
        const t = useT(sidebarCatalog)
        const lastPath = useAtomValue(lastNonSettingsPathAtom)
        const link = !lastPath
            ? `${projectURL}/apps`
            : isProjectPath(lastPath)
              ? projectSwitchUrl(lastPath, {workspaceId, projectId})
              : lastPath
        return (
            <InnerHeader
                back={{label: t("sidebar.page.home"), link}}
                title={t("sidebar.page.settings")}
            />
        )
    }

    return {
        id: "settings",
        useSelection,
        useSections,
        header: Header,
        footer: () => <SettingsFooter place={place} />,
    }
}
