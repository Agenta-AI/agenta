import {useMemo} from "react"

import {CHAT_PROSE} from "@agenta/chat/assets"
import ChatMarkdown from "@agenta/chat/markdown"
import {useTranscriptHost} from "@agenta/chat/transcript"
import {chatFileResolver, chatReplyFileResolver} from "@agenta/entity-ui/drive"
import {CheckIcon, CopyIcon} from "@phosphor-icons/react"
import type {IconMap} from "streamdown"

import {useBuilderPane} from "../builder-page/builderPaneContext"

import {useEntityMentionLinks} from "./entity-mentions/useEntityMentionLinks"

/** The chat's prose, for the other screens that show an agent's words. */
export const chatProseClassName = CHAT_PROSE

/** The app's own icons on the fence's copy control. Module scope: one identity across tokens. */
export const markdownIcons: Partial<IconMap> = {CopyIcon, CheckIcon}

/** A markdown link to a path, not to the web, opens the file in the Files pane (#6659). Module
 * scope so the renderer's resolver context keeps a stable identity across streamed tokens. */
export const useDriveLinkResolver = () => chatFileResolver

/** On the builder page, a chat link to an agent of its project opens the agent in the pane. */
const useBuilderPaneLinks = <T extends object>(resolver: T) => {
    const pane = useBuilderPane()
    return useMemo(
        () => (pane ? {...resolver, openLink: pane.openLink} : resolver),
        [pane, resolver],
    )
}

/** The same links, image previews under the paragraph, and chips for linked entity pages. */
const useReplyFileResolver = () => useEntityMentionLinks(useBuilderPaneLinks(chatReplyFileResolver))

/** A user turn's links, as in a reply. */
const useUserLinkResolver = () => useBuilderPaneLinks(chatFileResolver)

/** An agent reply as it arrives: each delta shows at once, with no typewriter reveal. */
export const AssistantMarkdown = ({streaming, text}: {streaming: boolean; text: string}) => (
    <ChatMarkdown
        baseClassName={CHAT_PROSE}
        content={text}
        streaming={streaming}
        useLinkResolver={useReplyFileResolver}
        icons={markdownIcons}
    />
)

/**
 * The user's own turn, through the same pipeline — no typewriter, nothing streams. The composer
 * serialises a draft as markdown, escapes and all, so a literal render showed `hi\_name` for a
 * typed `hi_name`; the desktop bubble has always rendered markdown, and this matches it.
 */
export const UserMarkdown = ({text}: {text: string}) => (
    <ChatMarkdown
        baseClassName={CHAT_PROSE}
        content={text}
        streaming={false}
        asTyped
        skills={useTranscriptHost().skillNames}
        useLinkResolver={useUserLinkResolver}
    />
)
