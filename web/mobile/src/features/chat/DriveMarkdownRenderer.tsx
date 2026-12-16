import ChatMarkdown from "@agenta/chat/markdown"
import type {DriveMarkdownProps} from "@agenta/entity-ui/drive"

import {markdownIcons, chatProseClassName, useDriveLinkResolver} from "./AssistantMarkdown"

/** The Files pane's markdown renderer on `/m`: the chat's own, registered once in `_app`. */
export const DriveMarkdownRenderer = ({content, className}: DriveMarkdownProps) => (
    <ChatMarkdown
        content={content}
        baseClassName={chatProseClassName}
        className={className}
        useLinkResolver={useDriveLinkResolver}
        icons={markdownIcons}
    />
)
