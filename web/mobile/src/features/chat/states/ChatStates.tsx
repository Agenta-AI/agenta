import {useT} from "@agenta/i18n"
import chatMobileScreenCatalog from "@agenta/i18n/catalogs/chat.mobileScreen"
import {SkeletonBlock} from "@agenta/ui/ui"

import {ContentRail} from "@/components/ContentRail"
import {cn} from "@/lib/utils"

/**
 * The transcript's placeholder, drawn on the real turns' geometry so the conversation lands on
 * top of it without a shift. Pinned to the bottom, where the newest turn is what the load reveals.
 */

/** A text-body line: a 12px bar in a 22px box, so N lines stack at the real line pitch. */
const Line = ({className}: {className: string}) => (
    <span className="flex h-5.5 items-center">
        <SkeletonBlock active className={cn("h-3", className)} />
    </span>
)

const Paragraph = ({widths}: {widths: string[]}) => (
    <div className="flex flex-col">
        {widths.map((width, i) => (
            <Line key={i} className={width} />
        ))}
    </div>
)

const UserTurn = ({width}: {width: string}) => (
    // The bubble, then its 24px slot.
    <div className="flex min-w-0 justify-end pb-8">
        <SkeletonBlock
            active
            shape="soft"
            className={cn("h-9.5 max-w-[88%] @lg:max-w-[80%]", width)}
        />
    </div>
)

/** The "Worked for 27s ›" row: a 24px row with a short label. */
const WorkedRow = () => (
    <div className="flex h-6 items-center">
        <SkeletonBlock active className="h-3 w-28" />
    </div>
)

const AssistantTurn = ({paragraphs}: {paragraphs: string[][]}) => (
    <div className="flex w-full min-w-0 flex-col gap-2 pb-12">
        <WorkedRow />
        {paragraphs.map((widths, i) => (
            <Paragraph key={i} widths={widths} />
        ))}
    </div>
)

export const ChatLoading = () => {
    const t = useT(chatMobileScreenCatalog)
    return (
        <div className="flex grow flex-col px-4">
            <ContentRail
                className="@container flex grow flex-col justify-end pt-6 pb-[calc(1rem+env(safe-area-inset-bottom))]"
                aria-busy
                aria-label={t("chat.mobileScreen.loadingConversation")}
            >
                <UserTurn width="w-105" />
                <AssistantTurn
                    paragraphs={[
                        ["w-full", "w-[92%]", "w-[58%]"],
                        ["w-[96%]", "w-[40%]"],
                    ]}
                />
                <UserTurn width="w-65" />
                <AssistantTurn paragraphs={[["w-full", "w-[88%]", "w-[71%]", "w-[33%]"]]} />
            </ContentRail>
        </div>
    )
}
