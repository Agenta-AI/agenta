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
    texts,
    streaming,
    urgent,
}: {
    /** Thoughts with no step between them, in order. */
    texts: readonly string[]
    streaming: boolean
    /** Reveal faster: a later part is already arriving. */
    urgent: boolean
}) => {
    const t = useT(chatActivityCatalog)
    // Open while it streams and closed once it is done, until the reader decides.
    const [chosen, setChosen] = useState<boolean | null>(null)
    const open = chosen ?? streaming
    return (
        <TimelineStep
            icon={<StepIcon icon="brain" />}
            words={t(
                streaming
                    ? "chat.activity.thinking"
                    : texts.length > 1
                      ? "chat.activity.thoughts"
                      : "chat.activity.thought",
            )}
            dot={streaming ? "running" : "done"}
            toggle={{open, onToggle: () => setChosen(!open)}}
        >
            {texts.map((text, at) => (
                <p
                    key={at}
                    className="m-0 min-w-0 whitespace-pre-wrap break-words text-body text-muted-foreground in-data-[phone-scale]:leading-5.5"
                >
                    {streaming && at === texts.length - 1 ? (
                        <LiveText text={text.trim()} urgent={urgent} />
                    ) : (
                        text.trim()
                    )}
                </p>
            ))}
        </TimelineStep>
    )
}
