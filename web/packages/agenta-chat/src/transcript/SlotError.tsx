import {useId, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {PencilSimpleIcon as PencilSimple} from "@agenta/ui/icons"
import {useIsPhone} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowUp, Stop, WarningCircle} from "@phosphor-icons/react"

import type {TurnFailure} from "../model/turnSignal"

/**
 * What did not happen, as one red line. Its reason is a hover, a focus or a tap away; a phone has no
 * tooltip, so there the line says it in a few words and has one way out.
 */
export const SlotError = ({failure, align}: {failure: TurnFailure; align: "start" | "end"}) => {
    const t = useT(chatTranscriptCatalog)
    const reasonId = useId()
    const [open, setOpen] = useState(false)
    const lineRef = useRef<HTMLDivElement>(null)
    const phone = useIsPhone()
    const label = t(
        failure.what === "send" ? "chat.transcript.failedToSend" : "chat.transcript.failedToStop",
    )
    const again = () => {
        // The message is sent again as a new turn: the list takes the focus.
        const list = lineRef.current?.closest<HTMLElement>(".ag-turn")?.parentElement
        if (list) {
            list.tabIndex = -1
            list.style.outline = "none"
            list.focus({preventScroll: true})
        }
        failure.onRetry?.()
    }
    if (phone) {
        const way = failure.onRetry
            ? {
                  label: t(
                      failure.what === "send"
                          ? "chat.transcript.retry"
                          : "chat.transcript.stopAgain",
                  ),
                  onClick: again,
              }
            : failure.onEdit
              ? {label: t("chat.transcript.edit"), onClick: failure.onEdit}
              : null
        return (
            <div
                ref={lineRef}
                role="alert"
                className="flex min-h-6 min-w-0 items-start gap-1 text-meta font-medium text-destructive"
            >
                <WarningCircle aria-hidden size={14} className="mt-[5px] shrink-0" />
                {/* A long reason wraps: nothing else on a phone shows the rest of it. */}
                <span className={cn("my-[3px] line-clamp-4 min-w-0 wrap-anywhere", LIFT.meta)}>
                    {label}
                    <span aria-hidden className="ml-1.5 font-normal text-muted-foreground">
                        {failure.reason.brief}
                    </span>
                </span>
                <span className="sr-only">{failure.reason.text}</span>
                {way ? (
                    <button
                        type="button"
                        onClick={way.onClick}
                        // The padding at the foot centres the words by eye; the tap area is 44px.
                        className="focus-ring relative ml-1 h-6 shrink-0 cursor-pointer rounded-sm border-0 bg-transparent px-1.5 pt-0 pb-[1.7px] font-[inherit] text-foreground after:absolute after:-inset-x-1 after:-inset-y-2.5 active:bg-accent"
                    >
                        {way.label}
                    </button>
                ) : null}
            </div>
        )
    }
    const actions =
        failure.onEdit || failure.onRetry ? (
            <span className="ag-slot-reveal flex items-center gap-0.5">
                {failure.onEdit ? (
                    <ChatActionIconButton
                        label={t("chat.transcript.editMessage")}
                        icon={<PencilSimple size={14} />}
                        onClick={failure.onEdit}
                    />
                ) : null}
                {failure.onRetry ? (
                    <ChatActionIconButton
                        // The same message goes out again, or the same stop: not ↻, which runs the agent.
                        label={t(
                            failure.what === "send"
                                ? "chat.transcript.sendAgain"
                                : "chat.transcript.stopAgain",
                        )}
                        icon={failure.what === "send" ? <ArrowUp size={14} /> : <Stop size={14} />}
                        onClick={again}
                    />
                ) : null}
            </span>
        ) : null
    return (
        // The alert is the line, not the words: inside a button it takes the button's name away.
        <div ref={lineRef} role="alert" className="group/slot flex h-6 items-center gap-2">
            {align === "end" ? actions : null}
            <TooltipProvider>
                <Tooltip open={open} onOpenChange={setOpen}>
                    <TooltipTrigger asChild>
                        <button
                            type="button"
                            aria-describedby={reasonId}
                            // Touch has no hover: a tap opens the reason and keeps it.
                            onClick={(event) => {
                                event.preventDefault()
                                setOpen(true)
                            }}
                            className="focus-ring flex h-6 cursor-default items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-meta font-medium text-destructive"
                        >
                            <WarningCircle aria-hidden size={14} />
                            <span className={LIFT.meta}>{label}</span>
                        </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align={align} sideOffset={4} className="max-w-68">
                        {failure.reason.text}
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            <span id={reasonId} className="sr-only">
                {failure.reason.text}
            </span>
            {align === "start" ? actions : null}
        </div>
    )
}
