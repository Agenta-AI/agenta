import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {notInstalledVersionsAtom} from "@agenta/navigation"
import type {SidebarPage} from "@agenta/navigation/sidebar"
import {
    GlideArea,
    PageRow,
    ProjectMark,
    SidebarIconButton,
    TriggerRow,
    useSidebarView,
} from "@agenta/navigation-ui/sidebar"
import {betaDeveloperModeActiveAtom} from "@agenta/shared/state"
import {GearIcon, PaperPlaneTiltIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useProjectPermission} from "../context/useProjectPermission"
import {useLiveChatEnabled} from "../support/useLiveChatEnabled"

import {CreditsRow} from "./CreditsRow"
import {HelpMenu} from "./HelpMenu"
import {LiveChatButton} from "./LiveChatButton"
import type {SidebarPlace} from "./place"
import {ProjectMenu, useProjectName} from "./ProjectMenu"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {useAppVersion} from "./useAppVersion"

const Version = () => {
    const t = useT(sidebarCatalog)
    const version = useAppVersion()
    const behind = useAtomValue(notInstalledVersionsAtom).length > 0
    if (!version) return null
    return (
        <span className="ag-sb-version pointer-events-none pr-1 text-muted-foreground">
            {behind ? t("sidebar.help.update") : version}
        </span>
    )
}

/**
 * Help and Live chat. At the end of a row Help shows on hover, in the place of the version, and
 * Live chat holds the edge. On the rail both always show, Live chat first. A phone has Help in the
 * project's sheet.
 */
const SupportButtons = ({projectId}: {projectId: string}) => {
    const {collapsed, surface} = useSidebarView()
    const liveChatOn = useLiveChatEnabled(SIDEBAR_FEATURES.liveChat ? projectId : "")
    const liveChat = SIDEBAR_FEATURES.liveChat && liveChatOn ? <LiveChatButton /> : null
    if (collapsed)
        return (
            <>
                {liveChat}
                {SIDEBAR_FEATURES.help ? <HelpMenu side="right" /> : null}
            </>
        )
    return (
        <span data-own-hover="" className="ag-sb-support">
            {SIDEBAR_FEATURES.help && surface !== "phone" ? (
                <span className="ag-sb-help">
                    <HelpMenu side="top" />
                </span>
            ) : null}
            {liveChat}
        </span>
    )
}

/** "Invite a teammate", in beta developer mode, for a person who may invite. */
const useInvitePage = ({projectId, projectURL}: SidebarPlace): SidebarPage | null => {
    const t = useT(sidebarCatalog)
    const on = useAtomValue(betaDeveloperModeActiveAtom) && SIDEBAR_FEATURES.invite
    // No project, no request.
    const allowed = useProjectPermission(on ? projectId : "", "add_new_user_to_workspace")
    if (!on || !allowed) return null
    return {
        key: "invite",
        title: t("sidebar.page.invite"),
        icon: <PaperPlaneTiltIcon size={16} />,
        link: `${projectURL}/settings?tab=workspace&inviteModal=open`,
    }
}

const RailProjectButton = ({place}: {place: SidebarPlace}) => (
    <ProjectMenu
        place={place}
        side="right"
        trigger={
            <SidebarIconButton
                label={useProjectName(place)}
                side="right"
                className="ag-sb-rail-button ag-sb-rail-mark"
            >
                <ProjectMark />
            </SidebarIconButton>
        }
    />
)

/** The rows that stay at the bottom of every sidebar but Settings. */
export const SidebarFooter = ({place}: {place: SidebarPlace}) => {
    const t = useT(sidebarCatalog)
    const {collapsed, surface} = useSidebarView()
    const {projectId, projectURL} = place
    const invite = useInvitePage(place)
    const settings: SidebarPage = {
        key: "settings",
        title: t("sidebar.page.settings"),
        icon: <GearIcon size={16} />,
        link: `${projectURL}/settings`,
        suffix: SIDEBAR_FEATURES.version && surface !== "phone" ? <Version /> : undefined,
        trailing: <SupportButtons projectId={projectId} />,
    }
    const inviteRow = invite ? <PageRow page={invite} current={false} /> : null
    if (collapsed)
        return (
            <GlideArea className="ag-sb-list shrink-0 py-2">
                {inviteRow}
                <SupportButtons projectId={projectId} />
                <PageRow page={settings} current={false} />
                <RailProjectButton place={place} />
            </GlideArea>
        )
    return (
        <div className="ag-sb-foot shrink-0 py-2">
            <CreditsRow projectId={projectId} projectURL={projectURL} />
            <GlideArea className="ag-sb-list">
                {inviteRow}
                <PageRow page={settings} current={false} />
            </GlideArea>
        </div>
    )
}

/** Settings has the project's name at the bottom, and no Settings row. On a phone it has neither. */
export const SettingsFooter = ({place}: {place: SidebarPlace}) => {
    const {collapsed, surface} = useSidebarView()
    const name = useProjectName(place)
    if (surface === "phone") return null
    if (collapsed)
        return (
            <div className="ag-sb-list shrink-0 py-2">
                <SupportButtons projectId={place.projectId} />
                <RailProjectButton place={place} />
            </div>
        )
    return (
        <div className="ag-sb-foot ag-sb-foot-line flex shrink-0 items-center gap-1 py-2 pl-2 pr-2.5">
            <div className="min-w-0 flex-1">
                <ProjectMenu
                    place={place}
                    side="top"
                    trigger={<TriggerRow icon={<ProjectMark />} name={name} arrow="hover" />}
                />
            </div>
            <SupportButtons projectId={place.projectId} />
        </div>
    )
}
