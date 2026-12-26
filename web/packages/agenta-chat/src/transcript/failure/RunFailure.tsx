import {CardRow} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {CHAT_PROSE} from "../../assets"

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
                        <ArrowSquareOut size={12} />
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
                <p role="alert" className="m-0 text-body text-muted-foreground">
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
                        {view.quote}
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
