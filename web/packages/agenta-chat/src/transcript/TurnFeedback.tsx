import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {AutosizeTextarea} from "@agenta/ui/composed"
import {useIsTouch} from "@agenta/ui/hooks"
import {ThumbsDownIcon as ThumbsDown, ThumbsUpIcon as ThumbsUp} from "@agenta/ui/icons"
import {useIsPhone} from "@agenta/ui/phone"
import {LIFT} from "@agenta/ui/styles"
import {Button, cn, MenuSheet, Popover, PopoverAnchor, PopoverContent} from "@agenta/ui/ui"
import {useAtomValue, useSetAtom} from "jotai"

import {
    commentTurnAtom,
    rateTurnAtom,
    refetchSessionChatFeedbackAtom,
    turnChatFeedbackAtom,
    type ChatFeedbackRating,
} from "../state/chatFeedback"

const RATINGS = ["good", "bad"] as const satisfies readonly ChatFeedbackRating[]

const LABELS = {
    good: "chat.turnFooter.goodAnswer",
    bad: "chat.turnFooter.badAnswer",
} as const satisfies Record<ChatFeedbackRating, string>

const PROMPTS = {
    good: "chat.turnFooter.whatWorked",
    bad: "chat.turnFooter.whatBetter",
} as const satisfies Record<ChatFeedbackRating, string>

const ICONS = {good: ThumbsUp, bad: ThumbsDown} as const

/** The thumbs of an answer, and the note that a click opens. */
export const TurnFeedback = ({sessionId, turnId}: {sessionId: string; turnId: string}) => {
    const t = useT(chatTurnFooterCatalog)
    const {feedback, ready, loadFailed, saving} = useAtomValue(
        turnChatFeedbackAtom(sessionId, turnId),
    )
    const rate = useSetAtom(rateTurnAtom)
    const saveComment = useSetAtom(commentTurnAtom)
    const reload = useSetAtom(refetchSessionChatFeedbackAtom)
    const phone = useIsPhone()
    const touch = useIsTouch()
    const sheet = phone && touch
    const fieldRef = useRef<HTMLTextAreaElement>(null)
    /** The thumb whose note is open. */
    const [noteFor, setNoteFor] = useState<ChatFeedbackRating | null>(null)
    /** The thumb that opened the note: the focus goes back to it. */
    const lineRef = useRef<HTMLSpanElement>(null)
    const openedBy = useRef<ChatFeedbackRating>("good")
    const onCloseAutoFocus = (event: Event) => {
        event.preventDefault()
        const at = RATINGS.indexOf(openedBy.current)
        lineRef.current?.querySelectorAll("button").item(at)?.focus()
    }
    const [draft, setDraft] = useState("")
    const [failed, setFailed] = useState(false)

    const onRate = async (rating: ChatFeedbackRating) => {
        // Not `disabled`: a button that turns off under the focus drops it.
        if (saving) return
        // After a failed read a click reads again instead of saving over it.
        if (loadFailed) return reload(sessionId)
        openedBy.current = rating
        const removing = feedback?.rating === rating
        setFailed(false)
        setDraft(removing ? "" : (feedback?.comment ?? ""))
        setNoteFor(removing ? null : rating)
        if (await rate({sessionId, turnId, rating})) return
        setNoteFor(rating)
        setFailed(true)
    }
    const onSend = async () => {
        setFailed(false)
        if (await saveComment({sessionId, turnId, comment: draft.trim()})) return setNoteFor(null)
        // The words stay, so the person can send them again.
        setFailed(true)
    }

    const note = noteFor ? (
        <div className="flex flex-col gap-2">
            <span className="text-label text-foreground">{t("chat.turnFooter.whyPrompt")}</span>
            <AutosizeTextarea
                ref={fieldRef}
                className="in-data-[phone-scale]:text-body-lg"
                autoSize={{minRows: 3, maxRows: 8}}
                aria-label={t("chat.turnFooter.whyPrompt")}
                placeholder={t(PROMPTS[noteFor])}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
            />
            <div className="flex items-center justify-end gap-2">
                {failed ? (
                    <span
                        role="alert"
                        className={cn("mr-auto text-meta text-destructive", LIFT.meta)}
                    >
                        {t("chat.turnFooter.saveFailed")}
                    </span>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => setNoteFor(null)}>
                    {t("chat.turnFooter.skip")}
                </Button>
                <Button size="sm" disabled={!draft.trim() || saving} onClick={() => void onSend()}>
                    {t("chat.turnFooter.send")}
                </Button>
            </div>
        </div>
    ) : null

    const thumb = (rating: ChatFeedbackRating) => {
        const on = feedback?.rating === rating
        const Icon = ICONS[rating]
        return (
            <ChatActionIconButton
                label={t(LABELS[rating])}
                icon={
                    <span key={String(on)} className={cn("flex", on && "ag-pop")}>
                        <Icon size={14} weight={on ? "fill" : "regular"} />
                    </span>
                }
                onClick={() => void onRate(rating)}
                pressed={on}
                disabled={!ready && !loadFailed}
                tooltipText={on ? feedback?.comment : undefined}
            />
        )
    }

    return (
        <>
            {/* The note sits in a portal, so the line must stay while it is open. */}
            <span
                ref={lineRef}
                className="flex items-center gap-0.5 @max-[340px]:gap-0 @max-[340px]:-space-x-1"
                data-turn-toolbar-hold={noteFor || saving ? "" : undefined}
            >
                {RATINGS.map((rating) =>
                    sheet ? (
                        <span key={rating} className="flex">
                            {thumb(rating)}
                        </span>
                    ) : (
                        <Popover
                            key={rating}
                            open={noteFor === rating}
                            onOpenChange={(open) => (open ? undefined : setNoteFor(null))}
                        >
                            <PopoverAnchor asChild>
                                <span className="flex">{thumb(rating)}</span>
                            </PopoverAnchor>
                            <PopoverContent
                                align="start"
                                sideOffset={4}
                                collisionPadding={12}
                                className="w-80 max-w-[calc(100vw-24px)] p-3"
                                aria-label={t("chat.turnFooter.whyPrompt")}
                                onCloseAutoFocus={onCloseAutoFocus}
                                onOpenAutoFocus={(event) => {
                                    event.preventDefault()
                                    fieldRef.current?.focus()
                                }}
                            >
                                {note}
                            </PopoverContent>
                        </Popover>
                    ),
                )}
            </span>
            {sheet ? (
                <MenuSheet
                    open={noteFor !== null}
                    onOpenChange={(open) => (open ? undefined : setNoteFor(null))}
                    title={t("chat.turnFooter.whyPrompt")}
                    onCloseAutoFocus={onCloseAutoFocus}
                    className="px-4"
                >
                    {note}
                </MenuSheet>
            ) : null}
        </>
    )
}
