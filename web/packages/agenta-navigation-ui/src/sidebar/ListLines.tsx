import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarFailure} from "@agenta/navigation/sidebar"
import {LoadingButton} from "@agenta/ui/composed"
import {cn, SkeletonBlock} from "@agenta/ui/ui"

const LINE = "flex min-h-7 items-center gap-1 text-body-sm text-muted-foreground"

/** One quiet sentence where rows would be. */
export const NoteLine = ({text, className}: {text: string; className?: string}) => (
    <p
        role="status"
        className={cn("ag-sb-note ag-sb-fade m-0 px-[var(--sb-edge)]", LINE, className)}
    >
        {text}
    </p>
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
        <div
            role="alert"
            className={cn("ag-sb-failure ag-sb-fade px-[var(--sb-edge)]", LINE, className)}
        >
            <span className="min-w-0 flex-1">{text}</span>
            <LoadingButton
                variant="ghost"
                size="xs"
                loading={retrying}
                onClick={onRetry}
                className="ag-sb-tap -mr-1.5 shrink-0 px-1.5 text-body-sm font-medium text-foreground"
            >
                {t("sidebar.retry")}
            </LoadingButton>
        </div>
    )
}

const FIRST_LOAD = [
    {heading: "w-22", rows: ["w-[62%]", "w-[46%]", "w-[54%]"]},
    {heading: "w-16", rows: ["w-[38%]", "w-[58%]", "w-[50%]"]},
]

/** A list on its way, in the shape of the list: headings and rows of their real height. */
export const LoadingList = ({icons}: {icons: boolean}) => {
    const t = useT(sidebarCatalog)
    return (
        <div role="status" aria-label={t("sidebar.loading")} className="ag-sb-wait">
            {FIRST_LOAD.map((group) => (
                <div key={group.heading} className="ag-sb-group">
                    <div className="mx-[var(--sb-edge)] mb-[var(--sb-gap)] flex h-[var(--sb-row)] items-center gap-[var(--sb-icon-gap)]">
                        {icons ? (
                            <SkeletonBlock
                                active
                                className="size-[var(--sb-icon)] shrink-0 rounded-sm"
                            />
                        ) : null}
                        <SkeletonBlock active className={cn("h-2 rounded-xs", group.heading)} />
                    </div>
                    <LoadingRows widths={group.rows} />
                </div>
            ))}
        </div>
    )
}

/** The next rows of a list that already shows some. */
export const LoadingRows = ({widths = FIRST_LOAD[0].rows}: {widths?: readonly string[]}) => (
    <div className="ag-sb-list">
        {widths.map((width) => (
            <div key={width} className="mx-[var(--sb-edge)] flex h-[var(--sb-row)] items-center">
                <SkeletonBlock active className={cn("h-3 rounded-xs", width)} />
            </div>
        ))}
    </div>
)
