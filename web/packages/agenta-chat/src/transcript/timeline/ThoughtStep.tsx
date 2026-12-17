import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"

import {useTypewriter} from "../../hooks/useTypewriter"

import {StepIcon} from "./stepIcons"
import {TimelineStep} from "./TimelineStep"

/** Types the text only while it streams; a finished thought is plain text. */
const LiveText = ({text, urgent}: {text: string; urgent: boolean}) => {
    const {text: revealed} = useTypewriter(text, {urgent})
    return <>{revealed}</>
}

/** The agent's own words between the steps: muted prose on the line, with no dot of its own. */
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
        <div className="whitespace-pre-wrap break-words pl-6 text-body text-muted-foreground">
            {streaming ? <LiveText text={words} urgent={urgent} /> : words}
        </div>
    )
    if (!streaming) return prose
    return (
        <>
            <TimelineStep
                icon={<StepIcon icon="brain" />}
                words={t("chat.activity.thinking")}
                dot="running"
            />
            {words ? <div className="pt-1">{prose}</div> : null}
        </>
    )
}
