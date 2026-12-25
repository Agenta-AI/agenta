/** The loading shapes of the skill views, each with the header of its loaded view. */
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {
    FieldSkeleton,
    ItemHeroSkeleton,
    ListGroupSkeleton,
    ListRowSkeleton,
} from "@agenta/ui/composed"
import {DotsIcon} from "@agenta/ui/icons"
import {PaneBody, useIsPanePhone, usePaneFeatures, type PaneAction} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {useViewHeader, useViewTitle} from "@agenta/ui/view-stack"
import {FolderIcon, PlusIcon} from "@phosphor-icons/react"

import {MarkdownBodySkeleton, MarkdownToolbarSkeleton} from "./DrawerSkeletons"

/** Description, then the Instructions box with its tools. */
export function SkillFieldsSkeleton() {
    return (
        <div className="flex min-w-0 flex-1 flex-col gap-4">
            <FieldSkeleton control="area" />
            <div className="flex flex-1 flex-col gap-1">
                <span className="flex h-5 items-center">
                    <SkeletonBlock className="h-3 w-20" />
                </span>
                <div className="flex min-h-70 flex-1 flex-col rounded-control border border-solid border-input">
                    <div className="flex min-h-10 items-center overflow-hidden border-0 border-b border-solid border-border-muted px-2">
                        <MarkdownToolbarSkeleton />
                    </div>
                    <MarkdownBodySkeleton />
                </div>
            </div>
        </div>
    )
}

/** Files and ··· keep their place, off, while the skill loads. */
function useLoadingHeader() {
    const t = useT(skillsEditorCatalog, commonCatalog, uiControlsCatalog)
    const {fileTree} = usePaneFeatures()
    const phone = useIsPanePhone()
    const off = {
        display: "icon" as const,
        onSelect: () => undefined,
        disabledReason: t("common.loading"),
    }
    const actions: PaneAction[] = []
    if (fileTree)
        actions.push({
            ...off,
            key: "files",
            label: t("skills.editor.files"),
            icon: <FolderIcon aria-hidden />,
        })
    if (!phone)
        actions.push({
            ...off,
            key: "more",
            label: t("ui.controls.moreActions"),
            icon: <DotsIcon aria-hidden />,
        })
    useViewHeader({actions})
}

/** The skill view. `meta`: a registry skill has the "Used by" line. */
export function SkillViewSkeleton({meta = false}: {meta?: boolean}) {
    const t = useT(commonCatalog)
    useLoadingHeader()
    // A phone shows a skill to read only: its name is in the bar.
    const phone = useIsPanePhone()
    return (
        <PaneBody>
            <div
                role="status"
                aria-label={t("common.loading")}
                className="flex min-w-0 flex-1 flex-col gap-4"
            >
                {phone ? null : <ItemHeroSkeleton meta={meta} />}
                <SkillFieldsSkeleton />
            </div>
        </PaneBody>
    )
}

/** "Add skills": the search on the first label, Added, then All skills. */
export function AddSkillsListSkeleton() {
    return (
        <>
            <ListGroupSkeleton rows={1} label="add" />
            <ListGroupSkeleton rows={3} label />
        </>
    )
}

export function AddSkillsSkeleton() {
    const t = useT(skillsAgentCatalog, commonCatalog)
    useViewTitle(t("skills.agent.addTitle"))
    const phone = useIsPanePhone()
    useViewHeader({
        actions: phone
            ? []
            : [
                  {
                      key: "new",
                      label: t("skills.agent.new"),
                      icon: <PlusIcon aria-hidden />,
                      display: "button",
                      onSelect: () => undefined,
                      disabledReason: t("common.loading"),
                  },
              ],
    })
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
}

/** "New skill": one two-line row for each way to start. */
export function NewSkillSkeleton() {
    const t = useT(skillsAgentCatalog, commonCatalog)
    useViewTitle(t("skills.agent.newSkill"))
    const {createWithAi} = usePaneFeatures()
    return (
        <PaneBody>
            <div
                role="status"
                aria-label={t("common.loading")}
                className="flex min-w-0 flex-col divide-x-0 divide-y divide-solid divide-border-muted rounded-lg border border-solid border-border"
            >
                {Array.from({length: createWithAi ? 4 : 3}, (_, index) => (
                    <ListRowSkeleton key={index} index={index} lines={2} />
                ))}
            </div>
        </PaneBody>
    )
}
