import {useId, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowUp, PencilSimple, Stop, WarningCircle} from "@phosphor-icons/react"

import type {TurnFailure} from "../model/turnSignal"

/** What did not happen, as one red line. Its reason is a hover, a focus or a tap away. */
export const SlotError = ({failure, align}: {failure: TurnFailure; align: "start" | "end"}) => {
    const t = useT(chatTranscriptCatalog)
    const reasonId = useId()
    const [open, setOpen] = useState(false)
    const lineRef = useRef<HTMLDivElement>(null)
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
                        onClick={() => {
                            // The message is sent again as a new turn: the list takes the focus.
                            const list =
                                lineRef.current?.closest<HTMLElement>(".ag-turn")?.parentElement
                            if (list) {
                                list.tabIndex = -1
                                list.style.outline = "none"
                                list.focus({preventScroll: true})
                            }
                            failure.onRetry?.()
                        }}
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
                            {t(
                                failure.what === "send"
                                    ? "chat.transcript.failedToSend"
                                    : "chat.transcript.failedToStop",
                            )}
                        </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align={align} sideOffset={4} className="max-w-68">
                        {failure.reason}
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            <span id={reasonId} className="sr-only">
                {failure.reason}
            </span>
            {align === "start" ? actions : null}
        </div>
    )
}
