import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListGroupSkeleton} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"

import {ContentRail} from "@/components/ContentRail"

import {COMPOSER_INSET} from "../../chat/composerInset"

/** A builder chat before it is known, in the shape of a new chat. */
export const BuilderChatLoading = ({
    actions = "groups",
    composer,
}: {
    actions?: "groups" | "chips"
    /** The composer (`BuilderComposerLoading`); its empty box while the code of the chat loads. */
    composer?: ReactNode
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
                        // Only the ready requests: a person with no chats has no second list.
                        <ListGroupSkeleton label rows={4} mark={false} />
                    ) : (
                        <div className="mt-auto flex gap-2 overflow-hidden">
                            <SkeletonBlock className="h-7 w-36 shrink-0" />
                            <SkeletonBlock className="h-7 w-32 shrink-0" />
                            <SkeletonBlock className="h-7 w-32 shrink-0" />
                        </div>
                    )}
                </ContentRail>
            </div>
            {composer ?? (
                <div aria-hidden className={COMPOSER_INSET}>
                    <ContentRail>
                        <div className="ag-composer-shell h-20.5 rounded-lg bg-background" />
                    </ContentRail>
                </div>
            )}
        </div>
    )
}
