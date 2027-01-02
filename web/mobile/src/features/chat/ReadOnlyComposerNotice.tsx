import type {ReactNode} from "react"

import {useIsPhone} from "@agenta/ui/phone"
import {Button, LiftSurface} from "@agenta/ui/ui"
import {LockSimple, WarningCircle} from "@phosphor-icons/react"

import {ContentRail} from "@/components/ContentRail"

/**
 * Replaces the composer for a reader who cannot send; dashed and muted so it never reads as a
 * field. One icon, why in muted, what to do in foreground, and an action only when there is one.
 */
export const ReadOnlyComposerNotice = ({
    text,
    ask,
    draft,
    warning = false,
    action,
}: {
    text: string
    ask?: string | null
    /** The words the reader could not send; they stay readable beside the action. */
    draft?: string
    /** Access could not load: a warning, not a lock. */
    warning?: boolean
    action?: {label: string; icon: ReactNode; onClick: () => void} | null
}) => {
    const phone = useIsPhone()
    const button = action ? (
        <Button size="sm" variant="outline" className="shrink-0" onClick={action.onClick}>
            {action.icon}
            {action.label}
        </Button>
    ) : null
    const Icon = warning ? WarningCircle : LockSimple
    return (
        <LiftSurface phone={phone}>
            <div className="bg-background shrink-0 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
                <ContentRail>
                    <div
                        role="note"
                        data-testid="read-only-composer"
                        data-composer-inset=""
                        // 84px: the composer's rest height, so the chat does not jump.
                        className="ag-enter border-border-strong/50 bg-foreground/4 flex min-h-21 flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-6 py-3 text-center"
                    >
                        <p className="text-muted-foreground m-0 flex items-start gap-2 text-left text-body [text-wrap:pretty] in-data-[phone-scale]:leading-5.5">
                            {/* Down to the middle of the first line, as the eye sees it. */}
                            <Icon
                                size={14}
                                aria-hidden
                                className="mt-1 shrink-0 [translate:0_0.55px] in-data-[phone-scale]:[translate:0_0.25px]"
                            />
                            <span className="min-w-0">
                                {text}
                                {ask ? <span className="text-foreground"> {ask}</span> : null}
                            </span>
                        </p>
                        {draft ? (
                            <span className="flex w-full min-w-0 items-center justify-center gap-3">
                                <span className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words text-left text-label text-foreground">
                                    {draft}
                                </span>
                                {button}
                            </span>
                        ) : (
                            button
                        )}
                    </div>
                </ContentRail>
            </div>
        </LiftSurface>
    )
}
