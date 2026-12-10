import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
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
        <div
            role="alert"
            className="ag-enter mx-1 mt-1 flex items-center gap-2 rounded-sm bg-destructive/10 py-1 pl-2 pr-1 text-meta text-destructive"
        >
            <WarningCircle aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{message}</span>
            {onRetry ? (
                <button
                    type="button"
                    onClick={onRetry}
                    disabled={retryHeld}
                    title={retryHeld ? retryHeldReason : undefined}
                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-2 font-medium text-destructive transition-colors duration-fast hover:bg-destructive/10 focus-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                >
                    <ArrowClockwise size={12} aria-hidden />
                    {t("chat.chatComposer.tryAgain")}
                </button>
            ) : null}
            <button
                type="button"
                onClick={onDismiss}
                aria-label={t("chat.chatComposer.dismiss")}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-destructive transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring"
            >
                <X size={12} aria-hidden />
            </button>
        </div>
    )
}
