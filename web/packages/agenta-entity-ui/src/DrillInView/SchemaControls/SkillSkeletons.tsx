/** The loading shapes of the skill views, each with the header of its loaded view. */
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ItemHeroSkeleton, ListGroupSkeleton, ListRowSkeleton} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone, usePaneFeatures, type PaneAction} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {useViewHeader, useViewTitle} from "@agenta/ui/view-stack"
import {FolderIcon, PlusIcon} from "@phosphor-icons/react"

/** The text of an Instructions box while its editor loads. */
export function SkillTextSkeleton() {
    return (
        <div aria-hidden className="flex flex-col gap-3 px-3 pt-4 pb-4">
            <SkeletonBlock className="h-2.5 w-11/12" />
            <SkeletonBlock className="h-2.5 w-5/6" />
            <SkeletonBlock className="h-2.5" />
            <SkeletonBlock className="h-2.5 w-3/5" />
        </div>
    )
}

/** Description, then the Instructions box with its empty tool band. */
export function SkillFieldsSkeleton() {
    return (
        <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex flex-col gap-1.5">
                <span className="flex h-5 items-center">
                    <SkeletonBlock className="h-2.5 w-20" />
                </span>
                <SkeletonBlock shape="soft" className="h-13" />
            </div>
            <div className="flex flex-1 flex-col gap-1.5">
                <span className="flex h-6 items-center">
                    <SkeletonBlock className="h-2.5 w-20" />
                </span>
                <div className="flex min-h-70 flex-1 flex-col rounded-lg border border-solid border-input">
                    <div className="box-border h-10 shrink-0 border-0 border-b border-solid border-border-muted" />
                    <SkillTextSkeleton />
                </div>
            </div>
        </div>
    )
}

/** Files and ··· keep their place, off, while the skill loads. */
export function useSkillLoadingHeader() {
    const t = useT(skillsEditorCatalog, commonCatalog)
    const {fileTree} = usePaneFeatures()
    const phone = useIsPanePhone()
    const loading = t("common.loading")
    const files: PaneAction = {
        key: "files",
        label: t("skills.editor.files"),
        icon: <FolderIcon aria-hidden />,
        display: "icon",
        onSelect: () => undefined,
        disabledReason: loading,
    }
    useViewHeader({
        actions: fileTree ? [files] : [],
        menuDisabledReason: phone ? undefined : loading,
    })
}

/** The skill view. `meta`: a registry skill has the "Used by" line. */
export function SkillViewSkeleton({meta = false}: {meta?: boolean}) {
    const t = useT(commonCatalog)
    useSkillLoadingHeader()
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
            <ListGroupSkeleton rows={1} label />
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
