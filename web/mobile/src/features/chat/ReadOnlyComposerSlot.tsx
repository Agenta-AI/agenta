import {useEffect, useState} from "react"

import {composerDraftBySession} from "@agenta/chat/state"
import {useT} from "@agenta/i18n"
import sharingAccessCatalog from "@agenta/i18n/catalogs/chat.sharingAccess"
import {copyToClipboard} from "@agenta/ui/utils"
import {ArrowClockwise, Copy} from "@phosphor-icons/react"

import {ReadOnlyComposerNotice} from "./ReadOnlyComposerNotice"
import type {SessionReadOnly} from "./sessionReadOnly"

/**
 * The composer's place in a read-only chat. A draft left in this session means the reader could
 * send when they typed it: the notice says it was not sent and offers it back.
 */
export const ReadOnlyComposerSlot = ({
    readOnly,
    sessionId,
    onRetry,
}: {
    readOnly: SessionReadOnly
    sessionId: string
    /** Reads the access again; shown when it could not load. */
    onRetry?: () => void
}) => {
    const t = useT(sharingAccessCatalog)
    const [lostDraft, setLostDraft] = useState<string | null>(null)
    // After mount: the composer saves its draft as it unmounts, in this same commit.
    useEffect(() => {
        const draft = composerDraftBySession.get(sessionId)
        if (draft?.trim()) setLostDraft(draft)
    }, [sessionId])

    const unknown = readOnly.reason === "access_unknown"
    // A failed read changes nothing yet: the draft comes back with the composer.
    if (lostDraft && !unknown) {
        return (
            <ReadOnlyComposerNotice
                text={t("chat.sharingAccess.composerRevoked")}
                draft={lostDraft}
                action={{
                    label: t("chat.sharingAccess.copyDraft"),
                    icon: <Copy size={14} aria-hidden />,
                    onClick: () => void copyToClipboard(lostDraft),
                }}
            />
        )
    }
    return (
        <ReadOnlyComposerNotice
            text={readOnly.text}
            ask={readOnly.ask}
            warning={unknown}
            action={
                unknown && onRetry
                    ? {
                          label: t("chat.sharingAccess.tryAgain"),
                          icon: <ArrowClockwise size={14} aria-hidden />,
                          onClick: onRetry,
                      }
                    : null
            }
        />
    )
}
