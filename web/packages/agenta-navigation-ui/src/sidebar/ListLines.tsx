import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarFailure} from "@agenta/navigation/sidebar"
import {LoadingButton} from "@agenta/ui/composed"
import {cn, SkeletonBlock} from "@agenta/ui/ui"

const LINE = "flex min-h-7 items-center gap-2 text-body-sm text-muted-foreground"

/** One quiet sentence where rows would be. */
export const NoteLine = ({text, className}: {text: string; className?: string}) => (
    <p className={cn("m-0 px-4", LINE, className)}>{text}</p>
)

/** What did not load, with Retry at the end of the line. */
export const FailureLine = ({
    text,
    onRetry,
    retrying,
    className,
}: SidebarFailure & {className?: string}) => {
    const t = useT(sidebarCatalog)
    return (
        <div role="alert" className={cn("px-4", LINE, className)}>
            <span className="min-w-0 flex-1">{text}</span>
            <LoadingButton
                variant="ghost"
                size="xs"
                loading={retrying}
                onClick={onRetry}
                className="ag-sb-tap -mr-1.5 shrink-0"
            >
                {t("sidebar.retry")}
            </LoadingButton>
        </div>
    )
}

const FIRST_LOAD = [
    {heading: "w-20", rows: ["w-36", "w-28", "w-40"]},
    {heading: "w-24", rows: ["w-32", "w-36"]},
]

/** A list on its way, in the shape of the list: headings and rows of their real height. */
export const LoadingList = () => {
    const t = useT(sidebarCatalog)
    return (
        <div role="status" aria-label={t("sidebar.loading")} className="ag-sb-wait">
            {FIRST_LOAD.map((group) => (
                <div key={group.heading} className="ag-sb-group">
                    <div className="mx-4 mb-0.5 flex h-[var(--sb-heading)] items-center">
                        <SkeletonBlock active className={cn("h-3 rounded-xs", group.heading)} />
                    </div>
                    <LoadingRows widths={group.rows} />
                </div>
            ))}
        </div>
    )
}

/** The next rows of a list that already shows some. */
export const LoadingRows = ({widths = ["w-36", "w-28", "w-40"]}: {widths?: readonly string[]}) => (
    <div className="ag-sb-list">
        {widths.map((width) => (
            <div key={width} className="mx-4 flex h-[var(--sb-row)] items-center">
                <SkeletonBlock active className={cn("h-3 rounded-xs", width)} />
            </div>
        ))}
    </div>
)
