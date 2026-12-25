import {useT} from "@agenta/i18n"
import chatTurnActivityCatalog from "@agenta/i18n/catalogs/chat.turnActivity"
import {Hourglass} from "@phosphor-icons/react"

/** Compact three-dot pulse for the meta row under the last turn — the run-in-progress signal.
 * Deliberately NOT a Bubble: it shares one line with "Inspect turn" instead of adding a
 * bubble-sized row of its own. */
export const WorkingDots = () => {
    const t = useT(chatTurnActivityCatalog)
    return (
        <span
            role="status"
            aria-label={t("chat.turnActivity.working")}
            className="flex items-center gap-1 px-1 py-0.5"
        >
            <span className="inline-block size-1 motion-safe:animate-pulse rounded-round bg-muted-foreground [animation-duration:1.5s]" />
            <span className="inline-block size-1 motion-safe:animate-pulse rounded-round bg-muted-foreground [animation-delay:0.2s] [animation-duration:1.5s]" />
            <span className="inline-block size-1 motion-safe:animate-pulse rounded-round bg-muted-foreground [animation-delay:0.4s] [animation-duration:1.5s]" />
        </span>
    )
}

/** The WorkingDots slot while the run is PARKED on the user (approval / connect / elicitation).
 * The stream reads "ready" there, so without this the turn looks finished while the queue silently
 * holds new sends. Deliberately static: motion says "the agent is working" — here it's your move. */
export const WaitingForInput = () => {
    const t = useT(chatTurnActivityCatalog)
    return (
        <span
            role="status"
            aria-label={t("chat.turnActivity.waitingLabel")}
            className="flex items-center gap-1.5 px-1 py-0.5 text-meta text-muted-foreground"
        >
            <Hourglass size={12} />
            {t("chat.turnActivity.waiting")}
        </span>
    )
}

/**
 * The empty-turn slot during a COLD start (#6047): what the agent is doing, in words, instead of
 * the wordless three dots that made a 15s boot read as a stalled session.
 *
 * Presentational only — the host supplies `label`. The dots sit at the END of the line
 * so they trail the words like an ellipsis; their pulse is `motion-safe` (MOTION-02).
 */
export const StartupActivity = ({label}: {label: string}) => (
    <span role="status" aria-live="polite" className="flex items-end gap-2 py-0.5">
        <span className="text-body text-muted-foreground">{label}</span>
        <span aria-hidden className="flex items-end gap-1 pb-1">
            <span className="inline-block h-1 w-1 rounded-round bg-muted-foreground motion-safe:animate-pulse [animation-duration:1.5s]" />
            <span className="inline-block h-1 w-1 rounded-round bg-muted-foreground motion-safe:animate-pulse [animation-delay:0.2s] [animation-duration:1.5s]" />
            <span className="inline-block h-1 w-1 rounded-round bg-muted-foreground motion-safe:animate-pulse [animation-delay:0.4s] [animation-duration:1.5s]" />
        </span>
    </span>
)
