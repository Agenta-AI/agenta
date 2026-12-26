import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListGroupSkeleton} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"

import {ContentRail} from "@/components/ContentRail"

/** The question of a new chat and its one line, on their own lines. */
const IntroLines = () => (
    <>
        <span className="flex h-5 items-center">
            <SkeletonBlock className="h-3 w-52" />
        </span>
        <span className="mt-1 flex h-5 items-center">
            <SkeletonBlock className="h-3 w-36" />
        </span>
    </>
)

/** A new chat of the pane: the question, the ready requests and the recent chats. */
const PaneShape = () => (
    <ContentRail className="flex flex-col gap-4 pt-14">
        <div className="flex flex-col items-center pb-5">
            <IntroLines />
        </div>
        <ListGroupSkeleton label rows={4} mark={false} />
        <ListGroupSkeleton label rows={3} mark={false} end="short" />
    </ContentRail>
)

/** A new chat of the Builder page: the question under the hero's box, in the middle. */
const PageShape = () => (
    <ContentRail className="flex grow flex-col pt-6 pb-4">
        <div className="m-auto flex flex-col items-center">
            <div className="mb-1.5 h-59" />
            <IntroLines />
        </div>
    </ContentRail>
)

const CHIP_WIDTHS = ["w-37", "w-32", "w-31"] as const

/** The row of `ActionChipRow`: the quick actions, and "More ideas" at the right end. */
const ChipsShape = () => (
    <div className="shrink-0 px-4 pb-2">
        <ContentRail className="flex gap-1 overflow-hidden">
            {CHIP_WIDTHS.map((width) => (
                <SkeletonBlock key={width} className={`h-6 shrink-0 rounded-md ${width}`} />
            ))}
            <SkeletonBlock className="ml-auto h-6 w-21 shrink-0 rounded-md" />
        </ContentRail>
    </div>
)

/** A builder chat before it is known, in the shape of a new chat. */
export const BuilderChatLoading = ({
    place = "pane",
    composer,
}: {
    place?: "pane" | "page"
    /** `BuilderComposerLoading`, or `LazyBuilderComposer` while the code loads. */
    composer: ReactNode
}) => {
    const t = useT(builderPanelCatalog)
    return (
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <div
                role="status"
                aria-busy
                aria-label={t("builder.panel.loading")}
                className="flex min-h-0 flex-1 flex-col overflow-hidden px-4"
            >
                {place === "page" ? <PageShape /> : <PaneShape />}
            </div>
            {place === "page" ? <ChipsShape /> : null}
            {composer}
        </div>
    )
}
