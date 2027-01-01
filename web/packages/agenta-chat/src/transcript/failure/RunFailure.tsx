import {CardRow} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {CHAT_PROSE, PHONE_MESSAGE} from "../../assets"

import type {RunFailureView, RunRecovery, RunRecoveryTarget} from "./describeRunFailure"

const RecoveryCard = ({
    recovery: {icon: Glyph, title, description, cta, target},
    onRecover,
}: {
    recovery: RunRecovery
    onRecover: (target: RunRecoveryTarget) => void
}) => (
    <CardRow
        icon={<Glyph />}
        title={title}
        detail={description}
        end={
            target.kind === "external" ? (
                <Button size="sm" variant="ghost" asChild>
                    <a href={target.href} target="_blank" rel="noopener noreferrer">
                        {cta}
                        {/* In a box of its own: it follows the words, so it stays 12px on a phone. */}
                        <span className="flex in-data-[phone-scale]:mt-0!">
                            <ArrowSquareOut size={12} />
                        </span>
                    </a>
                </Button>
            ) : (
                <Button size="sm" variant="ghost" onClick={() => onRecover(target)}>
                    {cta}
                </Button>
            )
        }
    />
)

/** On a phone a key at the end of the quote goes to the next line whole. */
const Quote = ({words}: {words: string}) => {
    const key = /sk-\S+$/.exec(words)
    if (!key) return words
    return (
        <>
            {words.slice(0, key.index)}
            <span className="in-data-[phone-scale]:inline-block in-data-[phone-scale]:max-w-full in-data-[phone-scale]:align-top">
                {key[0]}
            </span>
        </>
    )
}

/** What a failed run came to: the words, the provider's own, then at most two ways out. */
export const RunFailure = ({
    view,
    onRecover,
    afterAnswer = false,
}: {
    view: RunFailureView
    onRecover: (target: RunRecoveryTarget) => void
    /** Under part of an answer the failure must not read as more of it: one muted line. */
    afterAnswer?: boolean
}) => {
    const [lead, ...rest] = view.paragraphs
    const cards = view.recoveries.map((recovery) => (
        <RecoveryCard key={recovery.title} recovery={recovery} onRecover={onRecover} />
    ))
    if (afterAnswer)
        return (
            <>
                <p role="alert" className={`m-0 text-body text-muted-foreground ${PHONE_MESSAGE}`}>
                    {view.paragraphs.join(" ")}
                </p>
                {cards}
            </>
        )
    return (
        <>
            <div className={CHAT_PROSE}>
                <p>{lead}</p>
                {view.quote ? (
                    <p className={"border-l-2 border-border pl-3 !text-muted-foreground"}>
                        <Quote words={view.quote} />
                    </p>
                ) : null}
                {rest.map((paragraph, at) => (
                    <p key={at}>{paragraph}</p>
                ))}
            </div>
            {cards}
        </>
    )
}
