/** The registry list of the agent's "Add skills" view: the agent's skills, then all the others. */
import {useMemo, useState} from "react"

import type {AddSkillsBodyProps} from "@agenta/editor/drill-in"
import {AddSkillsListSkeleton} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {firstReadFailed} from "@agenta/shared/utils"
import {skillsResolveDataAtom, skillsResolveQueryAtom} from "@agenta/skills/state"
import {SkillMark} from "@agenta/ui/agent-icon"
import {Banner, EmptyBlock, ListGroup, ListRow, PART, SearchInput} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {Button, cn} from "@agenta/ui/ui"
import {useViewHeader} from "@agenta/ui/view-stack"
import {CompassIcon, MagnifyingGlassIcon, PlusIcon, TrashIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {filterSkillOptions, pickerEmbedEntry, toPickerItem} from "./pickerOptions"
import {skillTitle} from "./skillTitle"
import type {SkillListItem} from "./types"

/** The last row of a group has no neighbour to take its focus: the other group does. */
const focusOtherGroup = () => {
    const group = document.activeElement?.closest("[data-slot=list-group]")
    const list = group?.parentElement
    if (!group || !list) return
    const next = [...list.querySelectorAll<HTMLElement>("[data-group-row] button")].find(
        (each) => !group.contains(each) && !each.closest("[inert]"),
    )
    ;(next ?? list.querySelector("input"))?.focus()
}

export function AddSkillsBody({addedSlugs, onAdd, onRemove, onNewSkill}: AddSkillsBodyProps) {
    const t = useT(skillsAgentCatalog, skillsEditorCatalog, commonCatalog)
    const phone = useIsPanePhone()
    // The unfiltered registry: the Skills page search must not narrow this list.
    const query = useAtomValue(skillsResolveQueryAtom)
    const registry = useAtomValue(skillsResolveDataAtom)
    const [search, setSearch] = useState("")
    // The registry as first loaded: a skill made after that (a new skill) goes on top.
    const [known, setKnown] = useState<Set<string> | null>(null)
    if (known === null && !query.isPending) {
        setKnown(
            new Set(registry.flatMap((item) => (item.workflow_slug ? [item.workflow_slug] : []))),
        )
    }

    const options = useMemo<SkillListItem[]>(() => {
        const added = new Map(addedSlugs.map((slug) => [slug, {}]))
        const rank = (slug: string) => (known && !known.has(slug) ? 0 : 1)
        return registry
            .filter((item) => !item.archived)
            .map((item) =>
                toPickerItem(
                    item,
                    item.origin && !item.origin.detached ? "imported" : "project",
                    added,
                ),
            )
            .filter((item): item is SkillListItem => item !== null)
            .sort((a, b) => rank(a.slug) - rank(b.slug))
    }, [addedSlugs, known, registry])
    const visible = useMemo(() => filterSkillOptions(options, search), [options, search])
    const onAgent = visible.filter((option) => option.added)
    const others = visible.filter((option) => !option.added)

    useViewHeader({
        actions: phone
            ? []
            : [
                  {
                      key: "new",
                      label: t("skills.agent.new"),
                      icon: <PlusIcon aria-hidden />,
                      display: "button",
                      onSelect: onNewSkill,
                  },
              ],
    })

    const newButton = phone ? (
        <Button variant="outline" onClick={onNewSkill} className={cn("w-full", PART.touch)}>
            <PlusIcon aria-hidden />
            {t("skills.agent.newSkill")}
        </Button>
    ) : null

    const failed = query.isError || firstReadFailed(query)
    if (query.isPending && !failed)
        return (
            <PaneBody>
                <div
                    role="status"
                    aria-label={t("common.loading")}
                    className="flex min-w-0 flex-col gap-4"
                >
                    <AddSkillsListSkeleton />
                </div>
            </PaneBody>
        )
    if (failed && registry.length === 0)
        return (
            <PaneBody>
                <Banner
                    tone="destructive"
                    actions={[
                        {
                            label: t("common.retry"),
                            onSelect: () => void query.refetch(),
                            busy: query.isFetching,
                        },
                    ]}
                >
                    {t("skills.agent.loadFailed")}
                </Banner>
                {newButton}
            </PaneBody>
        )
    if (options.length === 0)
        return (
            <PaneBody>
                <EmptyBlock
                    icon={<CompassIcon />}
                    title={t("skills.agent.noSkills")}
                    description={t("skills.agent.noSkillsHint")}
                />
                {newButton}
            </PaneBody>
        )

    const searchField = {
        value: search,
        onChange: setSearch,
        placeholder: t("skills.agent.search"),
    }
    const addedRows = onAgent.map((option) => {
        const name = skillTitle(option)
        return (
            <ListRow
                key={option.id}
                mark={<SkillMark size={24} />}
                title={name}
                meta={option.description?.trim() || undefined}
                actions={[
                    {
                        key: "remove",
                        label: t("skills.editor.removeNamed", {name}),
                        icon: <TrashIcon aria-hidden />,
                        onSelect: () => {
                            if (onAgent.length === 1) focusOtherGroup()
                            onRemove(option.slug)
                        },
                    },
                ]}
            />
        )
    })
    const otherRows = others.map((option) => {
        const name = skillTitle(option)
        const add = () => {
            if (others.length === 1) focusOtherGroup()
            onAdd(pickerEmbedEntry(option, "latest"))
        }
        return (
            <ListRow
                key={option.id}
                mark={<SkillMark size={24} />}
                title={name}
                meta={option.description?.trim() || undefined}
                onPick={add}
                actions={[
                    {
                        key: "add",
                        label: t("skills.agent.addNamed", {name}),
                        icon: <PlusIcon aria-hidden />,
                        onSelect: add,
                    },
                ]}
            />
        )
    })
    const added = {key: "added", label: t("skills.agent.addedGroup"), rows: addedRows}
    const all = {key: "all", label: t("skills.agent.allSkills"), rows: otherRows}
    // The search field keeps its group, and its focus, when the search hides the added skills.
    const searchAt = options.some((option) => option.added) ? 0 : 1
    const groups = searchAt === 0 && addedRows.length === 0 ? [all, added] : [added, all]

    return (
        <PaneBody>
            {phone ? (
                <>
                    <SearchInput
                        value={search}
                        onValueChange={setSearch}
                        placeholder={searchField.placeholder}
                        aria-label={searchField.placeholder}
                    />
                    {newButton}
                </>
            ) : null}
            {groups.map((group, index) => (
                <ListGroup
                    key={index}
                    foldKey={`${group.key}:${search}`}
                    variant={visible.length ? "bordered" : "flat"}
                    label={{
                        children: group.label,
                        search: index === searchAt && !phone ? searchField : undefined,
                    }}
                >
                    {visible.length || index !== searchAt ? (
                        group.rows
                    ) : (
                        <EmptyBlock
                            icon={<MagnifyingGlassIcon />}
                            title={t("skills.agent.noMatch")}
                            description={t("skills.agent.noMatchHint")}
                            action={{
                                label: t("common.clearSearch"),
                                onSelect: () => setSearch(""),
                            }}
                        />
                    )}
                </ListGroup>
            ))}
        </PaneBody>
    )
}
