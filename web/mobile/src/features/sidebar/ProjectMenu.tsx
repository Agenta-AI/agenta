import {useMemo, useState, type ComponentProps, type ReactElement} from "react"

import {loadWithText, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    MenuBack,
    MenuCaption,
    MenuItem,
    MenuPanel,
    MenuSegments,
    MenuSeparator,
    SidebarMenu,
    SwitchList,
    type SwitchEntry,
    type SwitchState,
} from "@agenta/navigation-ui/sidebar"
import {CaretRightIcon, FolderSimpleIcon} from "@agenta/ui/icons"
import {themeIcon, useThemeMode, useThemeOptions} from "@agenta/ui/theme"
import {BuildingsIcon, PlusIcon, SignOutIcon} from "@phosphor-icons/react"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import {useLogout} from "../auth/useLogout"
import {useOrganizationProjects} from "../nav/useOrganizationProjects"
import {switchSettingsContext} from "../settings/switchContext"

import type {SidebarPlace} from "./place"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"

/** Opens from a menu row, so its code and text load on first use. */
const CreateProjectDialog = dynamic(
    () => loadWithText(() => import("./CreateProjectDialog")).then((m) => m.CreateProjectDialog),
    {ssr: false},
)

/** The menu stands 4px clear of the bar its name is in. */
const MENU_GAP: Partial<Record<string, number>> = {top: 12, bottom: 6}

type Panel =
    | {
          kind: "projects"
          organization: string | null
          /** Back from the organizations. */ returned: boolean
      }
    | {kind: "organizations"}
const HOME_PANEL: Panel = {kind: "projects", organization: null, returned: false}

const ThemeChoice = () => {
    const t = useT(sidebarCatalog)
    const {themeMode, setMode} = useThemeMode()
    const options = useThemeOptions()
    return (
        <MenuSegments
            icon={themeIcon(themeMode, 16)}
            label={t("sidebar.project.theme")}
            value={themeMode}
            options={options.map(({mode, label}) => ({
                value: mode,
                label,
                icon: themeIcon(mode, 12),
            }))}
            onChange={setMode}
        />
    )
}

/** The project's name, for the rows and buttons that open the menu. */
export const useProjectName = ({workspaceId, projectId}: SidebarPlace) => {
    const t = useT(sidebarCatalog)
    const {currentProject} = useOrganizationProjects(workspaceId, projectId)
    return currentProject?.project_name ?? t("sidebar.project.select")
}

/** The project, organization, theme and account menu, from the header, the footer or the rail. */
export const ProjectMenu = ({
    place,
    trigger,
    side,
}: {
    place: SidebarPlace
    trigger: ReactElement
    side: ComponentProps<typeof SidebarMenu>["side"]
}) => {
    const t = useT(sidebarCatalog)
    const {workspaceId, projectId} = place
    const router = useRouter()
    const logout = useLogout()
    const {query, groups, currentGroup} = useOrganizationProjects(workspaceId, projectId)
    const [open, setOpen] = useState(false)
    const [panel, setPanel] = useState<Panel>(HOME_PANEL)
    const [creating, setCreating] = useState(false)
    const [createUsed, setCreateUsed] = useState(false)
    const projectName = useProjectName(place)

    const onOpenChange = (next: boolean) => {
        setOpen(next)
        if (next) setPanel(HOME_PANEL)
    }
    const back = (organization: string | null = null) =>
        setPanel({kind: "projects", organization, returned: true})

    const organization =
        (panel.kind === "projects" && groups.find((group) => group.key === panel.organization)) ||
        currentGroup
    const toState = useMemo(
        () =>
            (entries: SwitchEntry[]): SwitchState => {
                if (query.isPending) return {kind: "loading"}
                // A failed refresh keeps the names that were there.
                if (!groups.length && (query.isError || query.data.kind !== "ok"))
                    return {
                        kind: "failed",
                        text: t("sidebar.project.failed"),
                        onRetry: () => void query.refetch(),
                        retrying: query.isFetching,
                    }
                return {kind: "ready", entries}
            },
        [groups.length, query, t],
    )

    const organizations = (
        <MenuPanel
            key="organizations"
            label={t("sidebar.project.organizations")}
            className="ag-sb-slide-end"
        >
            <SwitchList
                state={toState(
                    groups.map((group) => ({
                        key: group.key,
                        name: group.organizationName,
                        icon: <BuildingsIcon size={16} />,
                        current: group.key === currentGroup?.key,
                        onSelect: () => back(group.key),
                    })),
                )}
                keepOpen
                header={
                    <MenuBack label={t("sidebar.project.organizations")} onBack={() => back()} />
                }
                texts={{
                    search: t("sidebar.project.searchOrganizations"),
                    empty: t("sidebar.project.failed"),
                    noMatch: (search) => t("sidebar.project.noOrganizationMatch", {search}),
                }}
            />
        </MenuPanel>
    )
    const projects = (
        <MenuPanel
            key="projects"
            label={projectName}
            className={
                panel.kind === "projects" && panel.returned ? "ag-sb-slide-start" : undefined
            }
        >
            <SwitchList
                key={organization?.key}
                state={toState(
                    (organization?.projects ?? []).map((project) => ({
                        key: project.project_id,
                        name: project.project_name ?? "",
                        icon: <FolderSimpleIcon size={16} />,
                        current: project.project_id === projectId,
                        onSelect: () => {
                            if (project.project_id === projectId) return
                            switchSettingsContext(router, {
                                workspaceId: project.workspace_id,
                                projectId: project.project_id,
                            })
                        },
                    })),
                )}
                header={
                    <>
                        {organization ? (
                            <>
                                <MenuItem
                                    icon={<BuildingsIcon size={16} />}
                                    label={organization.organizationName}
                                    end={
                                        <CaretRightIcon
                                            size={14}
                                            className="text-muted-foreground"
                                        />
                                    }
                                    keepOpen
                                    onSelect={() => setPanel({kind: "organizations"})}
                                />
                                <MenuSeparator />
                            </>
                        ) : null}
                        <MenuCaption>{t("sidebar.project.projects")}</MenuCaption>
                    </>
                }
                texts={{
                    search: t("sidebar.project.search"),
                    empty: t("sidebar.project.none"),
                    noMatch: (search) => t("sidebar.project.noMatch", {search}),
                }}
            />
            <MenuSeparator />
            <MenuItem
                icon={<PlusIcon size={16} />}
                label={t("sidebar.project.new")}
                onSelect={() => {
                    setCreateUsed(true)
                    setCreating(true)
                }}
            />
            {SIDEBAR_FEATURES.theme ? <ThemeChoice /> : null}
            <MenuSeparator />
            <MenuItem
                icon={<SignOutIcon size={16} />}
                label={t("sidebar.project.logout")}
                danger
                onSelect={() => void logout()}
            />
        </MenuPanel>
    )

    return (
        <>
            <SidebarMenu
                open={open}
                onOpenChange={onOpenChange}
                title={
                    panel.kind === "organizations"
                        ? t("sidebar.project.organizations")
                        : projectName
                }
                onBack={panel.kind === "organizations" ? () => back() : undefined}
                trigger={trigger}
                side={side}
                sideOffset={side && MENU_GAP[side]}
            >
                {panel.kind === "organizations" ? organizations : projects}
            </SidebarMenu>
            {createUsed ? (
                <CreateProjectDialog place={place} open={creating} onOpenChange={setCreating} />
            ) : null}
        </>
    )
}
