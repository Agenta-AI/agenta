import {createElement} from "react"

import {type CatalogKey} from "@agenta/i18n"
import type sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarPage} from "@agenta/navigation/sidebar"
import {MenuItem, MenuPanel} from "@agenta/navigation-ui/sidebar"
import {FlaskIcon, TreeViewIcon} from "@phosphor-icons/react"

import type {DeveloperView} from "../developer/developerViews"

import {PAGE} from "./pageKeys"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"

type SidebarT = (key: CatalogKey<typeof sidebarCatalog>) => string

const EVALUATION: readonly {viewId: string; title: CatalogKey<typeof sidebarCatalog>}[] = [
    {viewId: "testsets", title: "sidebar.page.testSets"},
    {viewId: "evaluators", title: "sidebar.page.evaluators"},
    {viewId: "evaluations", title: "sidebar.page.evaluationRuns"},
    {viewId: "annotation-queues", title: "sidebar.page.annotationQueues"},
]

const viewPage = (
    projectURL: string,
    {id, label, routes, nav}: DeveloperView,
    title = label,
): SidebarPage[] =>
    routes && nav
        ? [
              {
                  key: `developer-view-${id}`,
                  title,
                  icon: createElement(nav.icon, {size: 16}),
                  link: `${projectURL}${routes[0]}`,
                  // A developer page's code must not load on the pages everyone opens.
                  prefetch: false,
              },
          ]
        : []

/** A group's pages, in the menu its one icon opens on the closed sidebar. */
const groupPage = (
    key: string,
    title: string,
    icon: SidebarPage["icon"],
    children: SidebarPage[],
): SidebarPage[] =>
    children.length
        ? [
              {
                  key,
                  title,
                  icon,
                  children,
                  flyout: SIDEBAR_FEATURES.flyouts
                      ? {
                            className: "w-56",
                            content: (
                                <MenuPanel label={title}>
                                    {children.map((page) => (
                                        <MenuItem
                                            key={page.key}
                                            icon={page.icon}
                                            label={page.title}
                                            link={page.link}
                                        />
                                    ))}
                                </MenuPanel>
                            ),
                        }
                      : undefined,
              },
          ]
        : []

/**
 * The pages only a developer sees. Beta developer mode names the main ones; without it, a view the
 * deployment turned on for everyone stands under one "Developer" group.
 */
export const developerPages = (
    projectURL: string,
    views: readonly DeveloperView[],
    developerMode: boolean,
    t: SidebarT,
): SidebarPage[] => {
    if (!developerMode)
        return groupPage(
            "developer-section-developer",
            t("sidebar.page.developer"),
            <FlaskIcon size={16} />,
            views.flatMap((view) => viewPage(projectURL, view)),
        )
    const named = (viewId: string, title: string) =>
        views
            .filter((view) => view.id === viewId)
            .flatMap((view) => viewPage(projectURL, view, title))
    return [
        ...named("prompts", t("sidebar.page.prompts")),
        ...groupPage(
            PAGE.evaluation,
            t("sidebar.page.evaluation"),
            <FlaskIcon size={16} />,
            EVALUATION.flatMap(({viewId, title}) => named(viewId, t(title))),
        ),
        {
            key: PAGE.observability,
            title: t("sidebar.page.observability"),
            icon: <TreeViewIcon size={16} />,
            link: `${projectURL}/observability`,
            prefetch: false,
        },
    ]
}
