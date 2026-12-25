import {useRef, type ComponentProps, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {Button} from "@agenta/ui/ui"

/** One chip of the row: a pick fills the composer. */
export const ActionChip = (props: ComponentProps<typeof Button>) => (
    <Button variant="secondary" size="sm" className="shrink-0" {...props} />
)

/**
 * The chips over the composer of a new builder chat: one row that scrolls sideways, with "More
 * ideas" always in view at its end. A narrow chat column wraps them instead.
 */
export const ActionChipRow = ({
    children,
    onMoreIdeas,
    "data-testid": testId,
}: {
    children: ReactNode
    onMoreIdeas: () => void
    "data-testid": string
}) => {
    const t = useT(builderPageCatalog)
    const row = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(row, {axis: "x"})
    return (
        <div
            className="flex items-center gap-2 @max-[390px]/builder-chat:flex-wrap"
            data-testid={testId}
        >
            <div
                ref={row}
                className="ag-scroll-fade-x -m-1 flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @max-[390px]/builder-chat:contents"
            >
                {children}
            </div>
            <ActionChip onClick={onMoreIdeas}>{t("builder.page.moreIdeas")}</ActionChip>
        </div>
    )
}
