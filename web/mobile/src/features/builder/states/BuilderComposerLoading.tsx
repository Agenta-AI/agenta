import {ChatComposer} from "@agenta/chat/components"
import {useComposerAttachments} from "@agenta/chat/hooks"

import {ContentRail} from "@/components/ContentRail"

import {COMPOSER_INSET} from "../../chat/composerInset"

const nothing = () => undefined

/** The chat's composer before the chat is known: in its place, and off. */
export const BuilderComposerLoading = ({placeholder}: {placeholder: string}) => (
    <div className={COMPOSER_INSET}>
        <ContentRail>
            <ChatComposer
                disabled
                onSubmit={nothing}
                attachments={useComposerAttachments({sessionId: ""})}
                placeholder={placeholder}
            />
        </ContentRail>
    </div>
)
