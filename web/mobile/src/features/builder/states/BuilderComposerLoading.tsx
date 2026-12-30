import {useState, type ReactNode} from "react"

import {ChatComposer, type ComposerFeatures} from "@agenta/chat/components"
import {useComposerAttachments} from "@agenta/chat/hooks"
import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"

import {ContentRail} from "@/components/ContentRail"

import {BUILDER_COMPOSER_INSET} from "../../chat/composerInset"
import {keepTypedDraft, typedDraft} from "../typedWhileLoading"

/** A file and a mention belong to a session. */
const NO_SESSION: Partial<ComposerFeatures> = {attachments: false, mention: false, slash: false}

const sendsNothing = () => false

/** The composer before the chat is known: the chat's own composer takes over what is typed here. */
export const BuilderComposerLoading = ({
    placeholder,
    sessionId,
    header,
}: {
    placeholder: string
    /** The chat's id, once it is known. */
    sessionId?: string
    /** The context chip, or its loading shape. */
    header?: ReactNode
}) => {
    const t = useT(builderPanelCatalog)
    const [draft] = useState(() => typedDraft(sessionId))
    return (
        <div className={BUILDER_COMPOSER_INSET}>
            <ContentRail>
                <ChatComposer
                    sendDisabled
                    sendDisabledReason={t("builder.panel.loading")}
                    onSubmit={sendsNothing}
                    initialMarkdown={draft}
                    onChange={(text) => keepTypedDraft(text, sessionId)}
                    features={sessionId ? undefined : NO_SESSION}
                    attachments={useComposerAttachments({sessionId: sessionId ?? ""})}
                    header={header}
                    placeholder={placeholder}
                />
            </ContentRail>
        </div>
    )
}
