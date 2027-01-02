import {PHONE_MESSAGE} from "@agenta/chat/assets"
import ChatMarkdown from "@agenta/chat/markdown"
import type {TranscriptFeatures, TranscriptParts} from "@agenta/chat/transcript"

import {markdownIcons, chatProseClassName} from "../chat/AssistantMarkdown"

import {EmbedFileList} from "./EmbedFileList"

/** What a visitor gets: the words and the run's steps. The rest is the owner's. */
export const EMBED_FEATURES: Partial<TranscriptFeatures> = {
    metaLine: false,
    feedback: false,
    quoteReply: false,
    childSessions: false,
    changeCards: false,
    imageCards: false,
    fileHoverCard: false,
    suggestions: false,
}

/** Module scope: the turns keep one identity. */
export const EMBED_PARTS: TranscriptParts = {
    Answer: ({text, streaming}) => (
        <ChatMarkdown
            baseClassName={chatProseClassName}
            content={text}
            streaming={streaming}
            icons={markdownIcons}
        />
    ),
    UserText: ({text}) => (
        <ChatMarkdown baseClassName={chatProseClassName} content={text} streaming={false} />
    ),
    RunFailure: ({failure}) => (
        <p role="alert" className={`m-0 text-body text-muted-foreground ${PHONE_MESSAGE}`}>
            {failure.text}
        </p>
    ),
    AgentChanges: () => null,
    Files: EmbedFileList,
}
