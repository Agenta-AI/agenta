import {useState, type ComponentProps} from "react"

import {loadWithText, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    ALL_RELEASES_LINK,
    notInstalledVersionsAtom,
    releaseListAtom,
    SUPPORT_URLS,
    updateSizeAtom,
} from "@agenta/navigation"
import {
    MenuCaption,
    MenuItem,
    MenuPanel,
    MenuSeparator,
    SidebarIconButton,
    SidebarMenu,
    useSidebarView,
} from "@agenta/navigation-ui/sidebar"
import {BookOpenIcon} from "@agenta/ui/icons"
import {Badge} from "@agenta/ui/ui"
import {
    ArrowSquareOutIcon,
    ChatCircleIcon,
    CubeIcon,
    GiftIcon,
    InfoIcon,
    KeyboardIcon,
    MegaphoneSimpleIcon,
    QuestionIcon,
    WarningIcon,
} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"
import dynamic from "next/dynamic"

import {useReleaseNotices} from "../education/useReleaseNotices"
import {whatsNewAtom} from "../education/whatsNewAtom"

import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {useAppVersion} from "./useAppVersion"

const KeyboardShortcutsSheet = dynamic(
    () => loadWithText(() => import("@agenta/ui/shortcuts")).then((m) => m.KeyboardShortcutsSheet),
    {ssr: false},
)

const RECENT_RELEASES = 2

const UpdateRow = () => {
    const t = useT(sidebarCatalog)
    const newest = useAtomValue(notInstalledVersionsAtom).at(0)
    const size = useAtomValue(updateSizeAtom)
    const openRelease = useSetAtom(whatsNewAtom)
    if (!newest) return null
    return (
        <>
            <MenuItem
                icon={<GiftIcon size={16} />}
                label={
                    <span className="flex items-center gap-2">
                        {t("sidebar.help.updateNow")}
                        {size === "security" ? (
                            <Badge variant="destructive">{t("sidebar.help.securityFix")}</Badge>
                        ) : null}
                    </span>
                }
                onSelect={() => openRelease({releaseId: newest.release.id})}
            />
            <MenuSeparator />
        </>
    )
}

const Releases = () => {
    const t = useT(sidebarCatalog)
    const version = useAppVersion()
    const releases = useAtomValue(releaseListAtom)
    const openRelease = useSetAtom(whatsNewAtom)
    const {notices, dismiss} = useReleaseNotices()
    return (
        <>
            <MenuSeparator />
            <MenuCaption>{t("sidebar.help.whatsNew")}</MenuCaption>
            {notices.map(({id, title, link, severity}) => (
                <MenuItem
                    key={id}
                    icon={
                        severity === "warning" ? <WarningIcon size={16} /> : <InfoIcon size={16} />
                    }
                    label={title}
                    link={link}
                    onSelect={() => dismiss(id)}
                />
            ))}
            {releases.slice(0, RECENT_RELEASES).map((release) => (
                <MenuItem
                    key={release.id}
                    icon={<MegaphoneSimpleIcon size={16} />}
                    label={release.features[0]?.title ?? release.id}
                    onSelect={() => openRelease({releaseId: release.id})}
                />
            ))}
            <MenuItem
                icon={<CubeIcon size={16} />}
                label={t("sidebar.help.allReleases")}
                end={
                    <span className="ag-sb-item-value font-normal text-muted-foreground">
                        {version}
                    </span>
                }
                link={ALL_RELEASES_LINK}
            />
        </>
    )
}

/** The documentation, the ways to ask, the shortcuts and what is new. A phone has no shortcuts. */
export const HelpPanel = ({onShortcuts}: {onShortcuts?: () => void}) => {
    const t = useT(sidebarCatalog)
    return (
        <MenuPanel label={t("sidebar.help.title")}>
            {SIDEBAR_FEATURES.whatsNew ? <UpdateRow /> : null}
            <MenuItem
                icon={<BookOpenIcon size={16} />}
                label={t("sidebar.help.documentation")}
                link={SUPPORT_URLS.docs}
            />
            <MenuItem
                icon={<ArrowSquareOutIcon size={16} />}
                label={t("sidebar.help.github")}
                link={SUPPORT_URLS.github}
            />
            <MenuItem
                icon={<ChatCircleIcon size={16} />}
                label={t("sidebar.help.slack")}
                link={SUPPORT_URLS.slack}
            />
            {onShortcuts ? (
                <MenuItem
                    icon={<KeyboardIcon size={16} />}
                    label={t("sidebar.help.shortcuts")}
                    onSelect={onShortcuts}
                />
            ) : null}
            {SIDEBAR_FEATURES.whatsNew ? <Releases /> : null}
        </MenuPanel>
    )
}

/** Help in the footer. On a phone the project's sheet has it. */
export const HelpMenu = ({side}: {side: ComponentProps<typeof SidebarMenu>["side"]}) => {
    const t = useT(sidebarCatalog)
    const {collapsed} = useSidebarView()
    const [open, setOpen] = useState(false)
    const [shortcuts, setShortcuts] = useState<"unused" | "open" | "closed">("unused")
    const title = t("sidebar.help.title")
    return (
        <>
            <SidebarMenu
                open={open}
                onOpenChange={setOpen}
                title={title}
                side={side}
                align="end"
                sideOffset={side === "top" ? 14 : undefined}
                trigger={
                    <SidebarIconButton
                        label={title}
                        side={collapsed ? "right" : "top"}
                        className={collapsed ? "ag-sb-rail-button" : undefined}
                    >
                        <QuestionIcon />
                    </SidebarIconButton>
                }
            >
                <HelpPanel onShortcuts={() => setShortcuts("open")} />
            </SidebarMenu>
            {shortcuts === "unused" ? null : (
                <KeyboardShortcutsSheet
                    open={shortcuts === "open"}
                    onOpenChange={(next) => setShortcuts(next ? "open" : "closed")}
                />
            )}
        </>
    )
}
