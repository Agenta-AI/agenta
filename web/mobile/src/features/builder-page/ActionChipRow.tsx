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
 * The chips over the composer of a new builder chat; "More ideas" always stays in view. In a narrow
 * column they wrap; in the narrowest they keep one scrolling line over "More ideas".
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
                className="ag-scroll-fade-x -m-1 flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @max-[390px]/builder-chat:@min-[341px]/builder-chat:contents @max-[340px]/builder-chat:basis-full"
            >
                {children}
            </div>
            <ActionChip onClick={onMoreIdeas}>{t("builder.page.moreIdeas")}</ActionChip>
        </div>
    )
}
