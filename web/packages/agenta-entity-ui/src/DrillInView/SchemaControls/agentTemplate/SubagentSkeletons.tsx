/** The loading shapes of the subagent views. Apart from their bodies, so the root does not load those. */
import {useT} from "@agenta/i18n"
import addSubagentCatalog from "@agenta/i18n/catalogs/entityUi.addSubagent"
import subagentViewsCatalog from "@agenta/i18n/catalogs/entityUi.subagentViews"
import {GroupLabel, ItemHeroSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {Field, SkeletonBlock} from "@agenta/ui/ui"

/** "On this agent" under its label, then "All agents". */
export const SubagentGroupsSkeleton = () => (
    <div className="flex flex-col gap-4">
        <ListGroupSkeleton rows={3} />
        <ListGroupSkeleton rows={3} label />
    </div>
)

const noChange = () => undefined

/** "Add subagents" while its code loads: the search field holds its place, and does nothing yet. */
export const AddSubagentSkeleton = () => {
    const t = useT(addSubagentCatalog)
    return (
        <PaneBody>
            <div inert className="flex min-w-0 flex-col gap-1">
                <GroupLabel
                    text="loading"
                    search={{
                        value: "",
                        onChange: noChange,
                        placeholder: t("entityUi.addSubagent.searchAgents"),
                    }}
                >
                    {t("entityUi.addSubagent.allAgents")}
                </GroupLabel>
                <SubagentGroupsSkeleton />
            </div>
        </PaneBody>
    )
}

export const SubagentDetailSkeleton = () => (
    <>
        <ListGroupSkeleton rows={1} label />
        <ListGroupSkeleton rows={1} label preview />
        <ListGroupSkeleton rows={1} label />
        <ListGroupSkeleton rows={1} label />
    </>
)

export const SubagentViewSkeleton = () => {
    const t = useT(subagentViewsCatalog)
    return (
        <PaneBody>
            {useIsPanePhone() ? null : <ItemHeroSkeleton meta={false} />}
            <Field
                label={t("entityUi.subagentViews.description")}
                tooltip={t("entityUi.subagentViews.descriptionHint")}
            >
                <SkeletonBlock shape="soft" className="h-13.5" />
            </Field>
            <SubagentDetailSkeleton />
        </PaneBody>
    )
}
