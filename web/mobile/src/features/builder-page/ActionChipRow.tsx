import {useRef, type ComponentProps, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {Button} from "@agenta/ui/ui"

import {cn} from "@/lib/utils"

/** One chip of the row: a pick fills the composer. */
export const ActionChip = (props: ComponentProps<typeof Button>) => (
    <Button
        variant="secondary"
        size="sm"
        // In the narrowest chat column the quick actions still take two lines.
        className="shrink-0 @max-[350px]/builder-chat:px-1.5 @max-[350px]/builder-chat:text-meta"
        {...props}
    />
)

/**
 * The chips over the composer of a new builder chat; "More ideas" always stays in view. In a narrow
 * column short chips wrap, and long ones keep one scrolling line over "More ideas".
 */
export const ActionChipRow = ({
    children,
    onMoreIdeas,
    long = false,
    "data-testid": testId,
}: {
    children: ReactNode
    onMoreIdeas: () => void
    /** Whole sentences, which do not fit side by side in a narrow column. */
    long?: boolean
    "data-testid": string
}) => {
    const t = useT(builderPageCatalog)
    const row = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(row, {axis: "x"})
    return (
        <div
            className="flex items-center gap-2 @max-[390px]/builder-chat:flex-wrap @max-[350px]/builder-chat:gap-1.5"
            data-testid={testId}
        >
            <div
                ref={row}
                className={cn(
                    "ag-scroll-fade-x -m-1 flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                    long
                        ? "@max-[390px]/builder-chat:basis-full"
                        : "@max-[390px]/builder-chat:contents",
                )}
            >
                {children}
            </div>
            <ActionChip onClick={onMoreIdeas}>{t("builder.page.moreIdeas")}</ActionChip>
        </div>
    )
}
