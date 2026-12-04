import {useT} from "@agenta/i18n"
import chatSuggestedRepliesCatalog from "@agenta/i18n/catalogs/chat.suggestedReplies"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, MENU_ITEM, cn} from "@agenta/ui/ui"
import {ArrowBendDownRight, X} from "@phosphor-icons/react"
import {MotionConfig, motion} from "motion/react"

import {SESSION_EXIT_FADE} from "../assets/exitFade"
import {SESSION_SPRING} from "../assets/motion"

export interface SuggestedRepliesCardProps {
    replies: readonly string[]
    onReply: (reply: string) => void
    onDismiss: () => void
    className?: string
}

// A 4px rise and a fade, still at rest (MOTION-01, MOTION-02).
const REVEAL = {
    initial: {opacity: 0, y: 4},
    animate: {opacity: 1, y: 0},
    exit: {opacity: 0, y: 4, transition: SESSION_EXIT_FADE},
}

// Quiet rows, not buttons: the composer's Send stays the one primary action (ACT-01).
const ROW = cn(MENU_ITEM, "focus-ring w-fit max-w-full text-left hover:bg-accent")

export const SuggestedRepliesCard = ({
    replies,
    onReply,
    onDismiss,
    className,
}: SuggestedRepliesCardProps) => {
    const t = useT(chatSuggestedRepliesCatalog)
    return (
        <MotionConfig reducedMotion="user" transition={SESSION_SPRING}>
            <motion.div
                role="group"
                aria-label={t("chat.suggestedReplies.label")}
                initial="initial"
                animate="animate"
                exit="exit"
                variants={REVEAL}
                // The fill hangs outside the answer's line by the row's padding (ALIGN-01).
                className={cn("relative -mx-2 flex flex-col pr-8", className)}
            >
                {replies.map((reply, at) => (
                    // The model may repeat a reply; the position is the stable key.
                    <button key={at} type="button" className={ROW} onClick={() => onReply(reply)}>
                        <ArrowBendDownRight />
                        <span className="min-w-0 break-words">{reply}</span>
                    </button>
                ))}
                {/* Last in the DOM so Tab reaches the replies first; drawn by the first row. */}
                <SimpleTooltip title={t("chat.suggestedReplies.dismiss")}>
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        className="absolute right-1 top-1"
                        onClick={onDismiss}
                        aria-label={t("chat.suggestedReplies.dismiss")}
                    >
                        <X />
                    </Button>
                </SimpleTooltip>
            </motion.div>
        </MotionConfig>
    )
}
