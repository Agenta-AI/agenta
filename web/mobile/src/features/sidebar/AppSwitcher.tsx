import {useState} from "react"

import {
    appWorkflowsListQueryAtom,
    evaluatorsListQueryAtom,
    nonDeterministicEvaluatorsAtom,
    promptWorkflowsListQueryStateAtom,
    workflowDetailQueryAtomFamily,
    type Workflow,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    matchesText,
    MENU_SEARCH_FROM,
    MenuCaption,
    MenuFailure,
    MenuItem,
    MenuLoading,
    MenuNote,
    MenuPanel,
    MenuScroll,
    MenuSearch,
    SidebarIconButton,
    SidebarMenu,
    TriggerRow,
    useSidebarView,
} from "@agenta/navigation-ui/sidebar"
import {GavelIcon, TextboxIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {appSwitchHref} from "./appSwitchHref"

const nameOf = ({name, slug, id}: Workflow) => name || slug || id
const byLatest = (a: Workflow, b: Workflow) =>
    (Date.parse(b.updated_at ?? b.created_at ?? "") || 0) -
    (Date.parse(a.updated_at ?? a.created_at ?? "") || 0)

/** The prompts, then the evaluators with pages of their own. Both lists load with the menu. */
const AppList = ({projectURL, appId}: {projectURL: string; appId: string}) => {
    const t = useT(sidebarCatalog)
    const router = useRouter()
    const [search, setSearch] = useState("")
    const prompts = useAtomValue(promptWorkflowsListQueryStateAtom)
    const {refetch: refetchPrompts} = useAtomValue(appWorkflowsListQueryAtom)
    const evaluatorsQuery = useAtomValue(evaluatorsListQueryAtom)
    const evaluators = useAtomValue(nonDeterministicEvaluatorsAtom)

    const promptsCaption = <MenuCaption>{t("sidebar.page.prompts")}</MenuCaption>
    const evaluatorsCaption = <MenuCaption>{t("sidebar.page.evaluators")}</MenuCaption>
    if (prompts.isPending || evaluatorsQuery.isPending)
        return (
            <>
                {promptsCaption}
                <MenuLoading rows={2} lead="icon" />
                {evaluatorsCaption}
                <MenuLoading rows={1} lead="icon" />
            </>
        )
    if (prompts.isError || evaluatorsQuery.isError)
        return (
            <MenuFailure
                text={t("sidebar.apps.failed")}
                onRetry={() => {
                    void refetchPrompts()
                    void evaluatorsQuery.refetch()
                }}
                retrying={Boolean(prompts.isFetching) || evaluatorsQuery.isFetching}
            />
        )
    const count = prompts.data.length + evaluators.length
    if (!count) return <MenuNote>{t("sidebar.apps.none")}</MenuNote>

    const many = count > MENU_SEARCH_FROM
    const pick = (list: readonly Workflow[]) =>
        list.filter((app) => !many || matchesText(nameOf(app), search)).sort(byLatest)
    const row = (app: Workflow, evaluator: boolean) => (
        <MenuItem
            key={app.id}
            icon={evaluator ? <GavelIcon size={16} /> : <TextboxIcon size={16} />}
            label={nameOf(app)}
            checked={app.id === appId}
            link={appSwitchHref({
                projectURL,
                pathname: router.pathname,
                query: router.query,
                appId: app.id,
                toEvaluator: evaluator,
            })}
        />
    )
    const shownPrompts = pick(prompts.data)
    const shownEvaluators = pick(evaluators)
    return (
        <>
            {many ? (
                <MenuSearch label={t("sidebar.apps.search")} value={search} onChange={setSearch} />
            ) : null}
            {shownPrompts.length + shownEvaluators.length ? (
                <MenuScroll long={many}>
                    {shownPrompts.length ? promptsCaption : null}
                    {shownPrompts.map((app) => row(app, false))}
                    {shownEvaluators.length ? evaluatorsCaption : null}
                    {shownEvaluators.map((app) => row(app, true))}
                </MenuScroll>
            ) : (
                <MenuNote>{t("sidebar.apps.noMatch", {search: search.trim()})}</MenuNote>
            )}
        </>
    )
}

/** The name of the open app over its pages. A press opens the others. */
export const AppSwitcher = ({projectURL, appId}: {projectURL: string; appId: string}) => {
    const t = useT(sidebarCatalog)
    const {collapsed} = useSidebarView()
    const [open, setOpen] = useState(false)
    const app = useAtomValue(workflowDetailQueryAtomFamily(appId)).data
    const name = app ? nameOf(app) : ""
    const icon = app?.flags?.is_evaluator ? <GavelIcon size={16} /> : <TextboxIcon size={16} />
    return (
        <SidebarMenu
            open={open}
            onOpenChange={setOpen}
            title={name}
            side={collapsed ? "right" : "bottom"}
            matchTrigger={!collapsed}
            trigger={
                collapsed ? (
                    <SidebarIconButton label={name} side="right" className="ag-sb-rail-button">
                        {icon}
                    </SidebarIconButton>
                ) : (
                    <TriggerRow
                        icon={icon}
                        name={name}
                        arrow="always"
                        aria-label={`${name}, ${t("sidebar.apps.switch")}`}
                    />
                )
            }
        >
            <MenuPanel label={t("sidebar.apps.switch")}>
                <AppList projectURL={projectURL} appId={appId} />
            </MenuPanel>
        </SidebarMenu>
    )
}
