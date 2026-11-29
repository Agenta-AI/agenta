import type {StatusCode} from "@agenta/entities/trace"
import {useT} from "@agenta/i18n"
import cellsCatalog from "@agenta/i18n/catalogs/observabilityUi.cells"
import {Badge, type BadgeVariant, cn} from "@agenta/ui/ui"
import {CheckCircleIcon, InfoIcon, XCircleIcon} from "@phosphor-icons/react"

export const statusMapper = (status: StatusCode) => {
    switch (status) {
        case "STATUS_CODE_ERROR":
            return {
                label: "failure",
                variant: "destructive" as BadgeVariant,
                icon: <XCircleIcon size={12} />,
            }
        default:
            return {
                label: "success",
                variant: "success" as BadgeVariant,
                icon: <CheckCircleIcon size={12} />,
            }
    }
}

interface Props {
    status?: StatusCode | null
    message?: string | null
    showMore?: boolean
    /** A dot and the word, for the Compact table; otherwise a badge. */
    compact?: boolean
    className?: string
}

export const StatusRenderer = ({
    status,
    message,
    showMore = false,
    compact = false,
    className,
}: Props) => {
    const t = useT(cellsCatalog)
    const {label, variant, icon} = statusMapper(status || "STATUS_CODE_UNSET")
    // `label` is the stored word ("failure"); only the chip shows it in the active language.
    const errorMsg = status === "STATUS_CODE_ERROR" ? message : null
    const word =
        label === "failure"
            ? t("observabilityUi.cells.statusFailure")
            : t("observabilityUi.cells.statusSuccess")

    return (
        <span className="inline-flex min-w-0 items-center gap-2">
            {compact ? (
                <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
                    <span
                        aria-hidden
                        className={cn(
                            "size-2 shrink-0 rounded-round",
                            label === "failure" ? "bg-destructive" : "bg-success",
                        )}
                    />
                    <span
                        className={cn(
                            "truncate",
                            label === "failure" ? "text-destructive" : "text-muted-foreground",
                        )}
                    >
                        {word}
                    </span>
                </span>
            ) : (
                <Badge variant={variant} icon={icon} className={cn("font-mono", className)}>
                    {word}
                </Badge>
            )}
            {showMore && errorMsg ? (
                <span title={errorMsg} className="inline-grid place-items-center">
                    <InfoIcon size={14} />
                </span>
            ) : null}
        </span>
    )
}

export default StatusRenderer
