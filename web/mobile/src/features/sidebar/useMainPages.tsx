import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarPage} from "@agenta/navigation/sidebar"
import {betaDeveloperModeActiveAtom} from "@agenta/shared/state"
import {
    ChatsIcon,
    PuzzlePieceIcon,
    HouseIcon,
    ClockClockwiseIcon,
    RobotIcon,
    SparkleIcon,
    SquaresFourIcon,
} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {showBuilderSidebar} from "../builder-page/builderSidebarState"
import {useEnabledDeveloperViews} from "../developer/developerViewAccess"

import {developerPages} from "./developerPages"
import {AgentsPanel, NewAgentMenu} from "./NewAgentMenu"
import {PAGE} from "./pageKeys"
import {SessionsFlyout} from "./SessionsFlyout"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"

export interface MainPages {
    /** Every page the person arranges, in its default order. */
    pages: SidebarPage[]
    /** The pages that start in "More". */
    defaultHidden: ReadonlySet<string>
    developerKeys: ReadonlySet<string>
}

/** The pages of the main sidebar. */
export const useMainPages = (projectURL: string): MainPages => {
    const t = useT(sidebarCatalog)
    const views = useEnabledDeveloperViews()
    const developerMode = useAtomValue(betaDeveloperModeActiveAtom)
    return useMemo(() => {
        const {builder, flyouts, newAgent, sessions} = SIDEBAR_FEATURES
        const developer = developerPages(projectURL, views, developerMode, t)
        const developerKeys = new Set(developer.map((page) => page.key))
        const pages: SidebarPage[] = [
            {
                key: PAGE.home,
                title: t("sidebar.page.home"),
                icon: <HouseIcon size={16} />,
                link: `${projectURL}/apps`,
            },
            ...(builder
                ? [
                      {
                          key: PAGE.builder,
                          title: t("sidebar.page.builder"),
                          icon: <SparkleIcon size={16} />,
                          link: `${projectURL}/builder`,
                          // The builder has a sidebar of its own, also when its page is open.
                          onClick: showBuilderSidebar,
                      },
                  ]
                : []),
            {
                key: PAGE.agents,
                title: t("sidebar.page.agents"),
                icon: <RobotIcon size={16} />,
                link: `${projectURL}/agents`,
                action: newAgent ? <NewAgentMenu projectURL={projectURL} /> : undefined,
                flyout: flyouts
                    ? {className: "w-80", content: <AgentsPanel projectURL={projectURL} />}
                    : undefined,
            },
            {
                key: PAGE.sessions,
                title: t("sidebar.sessions"),
                icon: <ChatsIcon size={16} />,
                link: `${projectURL}/sessions`,
                flyout:
                    flyouts && sessions
                        ? {className: "w-56", content: <SessionsFlyout projectURL={projectURL} />}
                        : undefined,
            },
            {
                key: PAGE.automations,
                title: t("sidebar.page.automations"),
                icon: <ClockClockwiseIcon size={16} />,
                link: `${projectURL}/automations`,
            },
            {
                key: PAGE.skills,
                title: t("sidebar.page.skills"),
                icon: <PuzzlePieceIcon size={16} />,
                link: `${projectURL}/skills`,
            },
            {
                key: PAGE.templates,
                title: t("sidebar.page.templates"),
                icon: <SquaresFourIcon size={16} />,
                link: `${projectURL}/templates`,
            },
            ...developer,
        ]
        return {
            pages,
            defaultHidden: new Set<string>([PAGE.templates, ...developerKeys]),
            developerKeys,
        }
    }, [developerMode, projectURL, t, views])
}
