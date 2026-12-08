import type {ReactNode} from "react"

import {formatDate, useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import sessionsStatusCatalog from "@agenta/i18n/catalogs/sessions.status"

import {useSessionHeader} from "../useSessionHeader"

import {EntityMentionCard} from "./EntityMentionCard"
import {updatedFact} from "./entityMentionKinds"

/** A session chip's hover card, from the session's stream row. */
export const SessionMentionDetails = ({
    projectId,
    sessionId,
    mark,
    fallbackName,
    onOpen,
}: {
    projectId: string
    sessionId: string
    mark: ReactNode
    fallbackName: string
    onOpen: () => void
}) => {
    const t = useT(chatMobileTurnCatalog)
    const tStatus = useT(sessionsStatusCatalog)
    const header = useSessionHeader(projectId, sessionId)
    const session = header.data
    return (
        <EntityMentionCard
            kind="session"
            mark={mark}
            fallbackName={fallbackName}
            onOpen={onOpen}
            details={
                session
                    ? {
                          state: "ready",
                          name: session.name?.trim() || tStatus("sessions.status.untitledSession"),
                          description: session.description,
                          facts: updatedFact(session.updated_at, t, (date) =>
                              formatDate(date, {dateStyle: "medium"}),
                          ),
                      }
                    : header.isPending
                      ? {state: "loading"}
                      : {state: "error"}
            }
        />
    )
}
