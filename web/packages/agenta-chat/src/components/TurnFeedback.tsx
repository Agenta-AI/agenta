import {useState} from "react"

import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {AutosizeTextarea} from "@agenta/ui/composed"
import {Button, Popover, PopoverAnchor, PopoverContent} from "@agenta/ui/ui"
import {ThumbsDown, ThumbsUp} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {
    type ChatFeedbackRating,
    commentTurnAtom,
    rateTurnAtom,
    refetchSessionChatFeedbackAtom,
    turnChatFeedbackAtom,
} from "../state/chatFeedback"

/** Thumbs up and down on one answer, with an optional comment box after a rating. */
export const TurnFeedback = ({sessionId, turnId}: {sessionId: string; turnId: string}) => {
    const t = useT(chatTurnFooterCatalog)
    const {feedback, ready, loadFailed, saving} = useAtomValue(
        turnChatFeedbackAtom(sessionId, turnId),
    )
    const rate = useSetAtom(rateTurnAtom)
    const saveComment = useSetAtom(commentTurnAtom)
    const reload = useSetAtom(refetchSessionChatFeedbackAtom)
    const [open, setOpen] = useState(false)
    const [draft, setDraft] = useState("")
    const [failed, setFailed] = useState(false)

    const handleRate = async (rating: ChatFeedbackRating) => {
        // After a failed load a click loads the feedback again instead of saving.
        if (loadFailed) return reload(sessionId)
        const removing = feedback?.rating === rating
        setFailed(false)
        setDraft(removing ? "" : (feedback?.comment ?? ""))
        setOpen(!removing)
        if (!(await rate({sessionId, turnId, rating}))) {
            setOpen(false)
            setFailed(true)
        }
    }

    const handleSend = async () => {
        setOpen(false)
        setFailed(false)
        if (await saveComment({sessionId, turnId, comment: draft.trim()})) return
        // The draft stays, so the person can send it again.
        setFailed(true)
        setOpen(true)
    }

    const thumb = (rating: ChatFeedbackRating) => {
        const on = feedback?.rating === rating
        const Icon = rating === "good" ? ThumbsUp : ThumbsDown
        return (
            <ChatActionIconButton
                label={
                    rating === "good"
                        ? t("chat.turnFooter.goodAnswer")
                        : t("chat.turnFooter.badAnswer")
                }
                icon={<Icon size={14} weight={on ? "fill" : "regular"} />}
                onClick={() => void handleRate(rating)}
                pressed={on}
                disabled={(!ready && !loadFailed) || saving}
                // A filled thumb shows the saved comment.
                tooltipText={on ? feedback?.comment : undefined}
            />
        )
    }

    return (
        <>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverAnchor asChild>
                    <span
                        className="inline-flex items-center gap-1"
                        // The comment box is portaled out of the action row, so the row's hover and
                        // focus reveal would hide the thumbs while it is open; this keeps them.
                        data-turn-toolbar-hold={open || saving || failed ? "" : undefined}
                    >
                        {thumb("good")}
                        {thumb("bad")}
                    </span>
                </PopoverAnchor>
                <PopoverContent
                    align="end"
                    className="flex w-popover-md flex-col gap-2 p-3"
                    aria-label={t("chat.turnFooter.whyPrompt")}
                >
                    <div className="text-xs font-medium text-foreground">
                        {t("chat.turnFooter.whyPrompt")}
                    </div>
                    <AutosizeTextarea
                        autoFocus
                        autoSize={{minRows: 3, maxRows: 8}}
                        aria-label={t("chat.turnFooter.whyPrompt")}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                    />
                    <div className="flex justify-end gap-2">
                        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                            {t("chat.turnFooter.skip")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={!draft.trim() || saving}
                            onClick={() => void handleSend()}
                        >
                            {t("chat.turnFooter.send")}
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
            {failed ? (
                <span role="alert" className="text-meta text-destructive">
                    {t("chat.turnFooter.saveFailed")}
                </span>
            ) : null}
        </>
    )
}
