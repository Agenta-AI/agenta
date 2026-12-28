import {useMemo} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    isHumanEvaluator,
    nonArchivedEvaluatorsAtom,
    promptWorkflowsListQueryStateAtom,
    type Workflow,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import searchCatalog from "@agenta/i18n/catalogs/shell.search"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SearchEntry, SearchGroup} from "@agenta/navigation-ui/sidebar"
import {getSettingsSidebarTabs} from "@agenta/settings"
import {betaDeveloperModeActiveAtom} from "@agenta/shared/state"
import {GavelIcon, GearIcon, PlusIcon, TextboxIcon, type Icon} from "@phosphor-icons/react"
import {atom, useAtomValue} from "jotai"

import {agentEntryHref} from "@/features/agents/agentEntry"
import {AVAILABLE_SETTINGS_TABS, useMobileSettingsAccess} from "@/features/settings/settingsTabs"
import {withMobileSettingsLabels} from "@/lib/integrationsCopy"

import {playgroundHref} from "../playground/playgroundUrl"
import {AgentPlainIcon} from "../sidebar/AgentTile"
import {useMainPages} from "../sidebar/useMainPages"

/** Before anything is typed: enough to reach for, not a list. */
const RECENT_AGENTS = 3
/** Matches per group; the list scrolls past this anyway. */
const MATCHES = 8

const NO_WORKFLOWS = atom<readonly Workflow[]>([])
const NO_PROMPTS = atom({data: [] as Workflow[]})

/**
 * What the search for everything finds beside the sessions, by group: agents, pages and New agent.
 * `word` is in lower case. The settings answer to a word only. In beta developer mode the prompts
 * and evaluators do too, and load only then.
 */
export const useEverythingGroups = (
    projectURL: string,
    word: string,
    on: boolean,
): SearchGroup[] => {
    const t = useT(searchCatalog, sidebarCatalog, navigationCatalog)
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data
    const {pages} = useMainPages(projectURL)
    const access = useMobileSettingsAccess()
    const findWorkflows = useAtomValue(betaDeveloperModeActiveAtom) && on && word !== ""
    const prompts = useAtomValue(
        findWorkflows ? promptWorkflowsListQueryStateAtom : NO_PROMPTS,
    ).data
    const evaluators = useAtomValue(findWorkflows ? nonArchivedEvaluatorsAtom : NO_WORKFLOWS)

    return useMemo((): SearchGroup[] => {
        const matches = (label: string) => label.toLowerCase().includes(word)
        const goTo = (page: string) => t("shell.search.goTo", {page})
        const workflowEntries = (
            workflows: readonly Workflow[],
            kind: string,
            Glyph: Icon,
            hrefOf: (workflow: Workflow) => string,
        ) =>
            workflows
                .map(
                    (workflow): SearchEntry => ({
                        key: workflow.id,
                        label: workflow.name || workflow.slug || kind,
                        icon: <Glyph size={16} />,
                        note: kind,
                        href: hrefOf(workflow),
                    }),
                )
                .filter((entry) => matches(entry.label))
                .slice(0, MATCHES)

        const pageEntries = [
            ...pages
                .flatMap((page) => page.children ?? [page])
                .map(
                    ({key, title, icon, link}): SearchEntry => ({
                        key,
                        label: goTo(title),
                        icon,
                        href: link,
                    }),
                ),
            {
                key: "settings",
                label: goTo(t("sidebar.page.settings")),
                icon: <GearIcon size={16} />,
                href: `${projectURL}/settings`,
            },
            ...(word
                ? withMobileSettingsLabels(getSettingsSidebarTabs(access))
                      .filter((tab) => !tab.isHidden && AVAILABLE_SETTINGS_TABS.includes(tab.key))
                      .map(
                          (tab): SearchEntry => ({
                              key: `settings-${tab.key}`,
                              label: goTo(tab.title),
                              icon: <GearIcon size={16} />,
                              note: t("sidebar.page.settings"),
                              href: `${projectURL}/settings?tab=${tab.key}`,
                          }),
                      )
                : []),
        ]
        const newAgent: SearchEntry = {
            key: "new-agent",
            label: t("sidebar.newAgent"),
            icon: <PlusIcon size={16} />,
            href: `${projectURL}/agents/new`,
        }
        return [
            {
                key: "agents",
                heading: t("sidebar.page.agents"),
                entries: agents
                    .map(
                        ({id, name}): SearchEntry => ({
                            key: id,
                            label: name?.trim() || t("sidebar.heading.agent"),
                            icon: <AgentPlainIcon agentId={id} />,
                            href: agentEntryHref(projectURL, id),
                        }),
                    )
                    .filter((entry) => matches(entry.label))
                    .slice(0, word ? MATCHES : RECENT_AGENTS),
            },
            {
                key: "prompts",
                heading: t("shell.search.groupPrompts"),
                entries: workflowEntries(
                    prompts,
                    t("navigation.items.promptKind"),
                    TextboxIcon,
                    (prompt) => playgroundHref(projectURL, prompt.id),
                ),
            },
            {
                key: "evaluators",
                heading: t("shell.search.groupEvaluators"),
                // No page per evaluator yet: it opens its tab of the Evaluators list.
                entries: workflowEntries(
                    evaluators,
                    t("navigation.items.evaluatorKind"),
                    GavelIcon,
                    (evaluator) =>
                        `${projectURL}/evaluators?tab=${isHumanEvaluator(evaluator) ? "human" : "automatic"}`,
                ),
            },
            {
                key: "pages",
                heading: t("shell.search.groupPages"),
                entries: pageEntries.filter((entry) => matches(entry.label)),
            },
            {
                key: "create",
                heading: t("shell.search.groupCreate"),
                entries: [newAgent].filter((entry) => matches(entry.label)),
            },
        ]
    }, [access, agents, evaluators, pages, projectURL, prompts, t, word])
}
