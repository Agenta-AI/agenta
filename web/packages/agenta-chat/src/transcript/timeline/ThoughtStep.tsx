import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"

import {useTypewriter} from "../../hooks/useTypewriter"

import {StepIcon} from "./stepIcons"
import {StepDot, TimelineStep} from "./TimelineStep"

/** Types the text only while it streams; a finished thought is plain text. */
const LiveText = ({text, urgent}: {text: string; urgent: boolean}) => {
    const {text: revealed} = useTypewriter(text, {urgent})
    return <>{revealed}</>
}

/** The agent's own words between the steps: muted prose, a step on the line like any other. */
export const ThoughtStep = ({
    text,
    streaming,
    urgent,
}: {
    text: string
    streaming: boolean
    /** Reveal faster: a later part is already arriving. */
    urgent: boolean
}) => {
    const t = useT(chatActivityCatalog)
    const words = text.trim()
    const prose = (
        <div className="min-w-0 whitespace-pre-wrap break-words text-body text-muted-foreground">
            {streaming ? <LiveText text={words} urgent={urgent} /> : words}
        </div>
    )
    if (!streaming)
        return (
            <>
                <StepDot />
                <div className="flex min-w-0 gap-2 pt-px">
                    <span
                        aria-hidden
                        className="flex h-5.5 w-4 shrink-0 items-center text-muted-foreground [&_svg]:size-4"
                    >
                        <StepIcon icon="brain" />
                    </span>
                    {prose}
                </div>
            </>
        )
    return (
        <>
            <TimelineStep
                icon={<StepIcon icon="brain" />}
                words={t("chat.activity.thinking")}
                dot="running"
            />
            {words ? <div className="pl-6 pt-1">{prose}</div> : null}
        </>
    )
}
