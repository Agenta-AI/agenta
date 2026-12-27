import {useMemo} from "react"

import {
    workflowDetailQueryAtomFamily,
    workflowLatestRevisionIdAtomFamily,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarPage, SidebarScope, SidebarSection} from "@agenta/navigation/sidebar"
import {
    DesktopIcon,
    FlaskIcon,
    GitBranchIcon,
    RocketIcon,
    TreeViewIcon,
} from "@phosphor-icons/react"
import {atom, useAtomValue} from "jotai"

import {useEnabledDeveloperViews} from "../developer/developerViewAccess"
import {lastMainRailPathAtom} from "../nav/appRoute"
import {evaluatorPlaygroundHref} from "../playground/playgroundUrl"

import {AppSwitcher} from "./AppSwitcher"
import {InnerHeader} from "./InnerHeader"
import {sidebarPlace} from "./place"
import {SidebarFooter} from "./SidebarFooter"

const NO_REVISION = atom<string | null>(null)

/** The sidebar of one prompt app or evaluator, in beta developer mode. */
export const createAppScope = (
    workspaceId: string,
    projectId: string,
    appId: string,
): SidebarScope => {
    const place = sidebarPlace(workspaceId, projectId)
    const {projectURL} = place
    const appURL = `${projectURL}/apps/${encodeURIComponent(appId)}`

    const useSections = (): SidebarSection[] => {
        const t = useT(sidebarCatalog)
        const views = useEnabledDeveloperViews()
        const app = useAtomValue(workflowDetailQueryAtomFamily(appId)).data
        const evaluator = Boolean(app?.flags?.is_evaluator)
        const revisionId = useAtomValue(
            evaluator ? workflowLatestRevisionIdAtomFamily(appId) : NO_REVISION,
        )
        return useMemo(() => {
            const on = (viewId: string) => views.some((view) => view.id === viewId)
            const page = (
                key: string,
                title: string,
                icon: SidebarPage["icon"],
                link: string,
            ): SidebarPage => ({key, title, icon, link, prefetch: false})
            // An evaluator is not deployed, and it has a playground of its own.
            const playground = evaluator
                ? revisionId
                    ? evaluatorPlaygroundHref(projectURL, revisionId)
                    : `${projectURL}/evaluators`
                : `${appURL}/playground`
            const items = [
                on("app-overview") &&
                    page(
                        "app-overview",
                        t("sidebar.apps.overview"),
                        <DesktopIcon size={16} />,
                        `${appURL}/overview`,
                    ),
                on(evaluator ? "evaluator-playground" : "playground") &&
                    page(
                        "app-playground",
                        t("sidebar.apps.playground"),
                        <RocketIcon size={16} />,
                        playground,
                    ),
                on("variants") &&
                    !evaluator &&
                    page(
                        "app-registry",
                        t("sidebar.apps.registry"),
                        <GitBranchIcon size={16} />,
                        `${appURL}/variants`,
                    ),
                on("evaluations") &&
                    page(
                        "app-evaluations",
                        t("sidebar.apps.evaluations"),
                        <FlaskIcon size={16} />,
                        `${appURL}/evaluations`,
                    ),
                page(
                    "app-observability",
                    t("sidebar.page.observability"),
                    <TreeViewIcon size={16} />,
                    `${appURL}/traces`,
                ),
            ]
            return [
                {
                    kind: "pages",
                    key: "app",
                    items: items.filter((item): item is SidebarPage => item !== false),
                },
            ]
        }, [evaluator, revisionId, t, views])
    }

    const Header = () => {
        const t = useT(sidebarCatalog)
        const link = useAtomValue(lastMainRailPathAtom) ?? `${projectURL}/prompts`
        return (
            <InnerHeader back={{label: t("sidebar.page.home"), link}}>
                <AppSwitcher projectURL={projectURL} appId={appId} />
            </InnerHeader>
        )
    }

    return {
        id: `app:${appId}`,
        useSelection: () => ({mode: "route"}),
        useSections,
        header: Header,
        footer: () => <SidebarFooter place={place} />,
    }
}
