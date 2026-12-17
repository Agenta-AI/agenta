import {useState} from "react"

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

/** The agent's own words between the steps: a row like any other, which opens the words. */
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
    const [open, setOpen] = useState(false)
    const words = text.trim()
    return (
        <TimelineStep
            icon={<StepIcon icon="brain" />}
            words={t(streaming ? "chat.activity.thinking" : "chat.activity.thoughts")}
            dot={streaming ? "running" : "done"}
            toggle={words ? {open, onToggle: () => setOpen(!open)} : undefined}
        >
            <div className="min-w-0 whitespace-pre-wrap break-words text-body text-muted-foreground">
                {streaming ? <LiveText text={words} urgent={urgent} /> : words}
            </div>
        </TimelineStep>
    )
}
