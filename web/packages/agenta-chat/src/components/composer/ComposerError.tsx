import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Alert} from "@agenta/ui/ui"
import {ArrowClockwise, WarningCircle, X} from "@phosphor-icons/react"

export interface ComposerErrorState {
    message: string
    /** Offer Try again, which sends the kept draft through the composer's own Send. */
    retry?: boolean
    onDismiss: () => void
}

/** The banner inside the composer: a refused send or a denied microphone. The draft stays. */
export function ComposerError({
    message,
    onRetry,
    retryHeld = false,
    retryHeldReason,
    onDismiss,
}: {
    message: string
    onRetry?: () => void
    /** Send is held (a failed file, an upload in flight); Try again waits with it. */
    retryHeld?: boolean
    retryHeldReason?: string
    onDismiss: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    return (
        // The board's inset banner: 4px in, a 10% destructive fill; the shell border stays neutral.
        <Alert
            type="error"
            banner
            showIcon
            icon={<WarningCircle />}
            message={message}
            className="ag-enter m-1 mb-0 w-auto items-center gap-2 rounded-sm bg-destructive/10 py-1 pl-2 pr-1 [&_[data-slot=alert-icon]]:h-4 [&_[data-slot=alert-icon]_svg]:size-3.5 [&_[data-slot=alert-title]]:text-meta [&_[data-slot=alert-title]]:font-normal"
            action={
                <>
                    {onRetry ? (
                        // The span keeps the "why" tooltip reachable on a held button.
                        <SimpleTooltip title={retryHeld ? retryHeldReason : undefined}>
                            <span className="inline-flex">
                                <button
                                    type="button"
                                    onClick={onRetry}
                                    disabled={retryHeld}
                                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-2 text-meta font-medium text-destructive transition-colors duration-fast hover:bg-destructive/10 focus-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                                >
                                    <ArrowClockwise size={12} aria-hidden />
                                    {t("chat.chatComposer.tryAgain")}
                                </button>
                            </span>
                        </SimpleTooltip>
                    ) : null}
                    <SimpleTooltip title={t("chat.chatComposer.dismiss")}>
                        <button
                            type="button"
                            onClick={onDismiss}
                            aria-label={t("chat.chatComposer.dismiss")}
                            className="-ml-2 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-destructive transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring"
                        >
                            <X size={12} aria-hidden />
                        </button>
                    </SimpleTooltip>
                </>
            }
        />
    )
}
