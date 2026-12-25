import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListGroupSkeleton} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"

import {ContentRail} from "@/components/ContentRail"

/**
 * A builder chat before it is known, in the shape of a new chat: the intro, then the pane's groups
 * or the page's chips, then the composer.
 */
export const BuilderChatLoading = ({actions = "groups"}: {actions?: "groups" | "chips"}) => {
    const t = useT(builderPanelCatalog)
    return (
        <div
            role="status"
            aria-busy
            aria-label={t("builder.panel.loading")}
            className="flex h-full min-h-0 flex-col overflow-hidden px-4"
        >
            <ContentRail className="flex grow flex-col gap-4 pt-16">
                <div className="flex flex-col items-center pb-6">
                    <span className="flex h-5.5 items-center">
                        <SkeletonBlock className="h-3 w-52" />
                    </span>
                    <span className="mt-1 flex h-5 items-center">
                        <SkeletonBlock className="h-3 w-36" />
                    </span>
                </div>
                {actions === "groups" ? (
                    <>
                        <ListGroupSkeleton label rows={4} mark={false} />
                        <ListGroupSkeleton label rows={3} mark={false} end />
                    </>
                ) : (
                    <div className="mt-auto flex gap-2 overflow-hidden">
                        <SkeletonBlock className="h-7 w-36 shrink-0" />
                        <SkeletonBlock className="h-7 w-32 shrink-0" />
                        <SkeletonBlock className="h-7 w-32 shrink-0" />
                    </div>
                )}
            </ContentRail>
            <ContentRail className="shrink-0 pb-4">
                <SkeletonBlock shape="soft" className="h-28 w-full" />
            </ContentRail>
        </div>
    )
}
