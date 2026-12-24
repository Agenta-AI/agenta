import {useT} from "@agenta/i18n"
import chatQueuedMessagesDockCatalog from "@agenta/i18n/catalogs/chat.queuedMessagesDock"
import sessionsStatusCatalog from "@agenta/i18n/catalogs/sessions.status"
import {sessionRoutePath} from "@agenta/sessions/link"
import Link from "next/link"

import {useProjectRoute} from "./providerRecovery"
import {useSessionHeader} from "./useSessionHeader"

/** Another session by its name, linked to its page. An update carries only the id. */
export const ChildSessionLink = ({sessionId}: {sessionId: string}) => {
    const t = useT(sessionsStatusCatalog)
    const tDock = useT(chatQueuedMessagesDockCatalog)
    const {workspaceId, projectId} = useProjectRoute()
    const header = useSessionHeader(projectId ?? "", sessionId)
    // `undefined` until a read answers; a later failed read keeps the last name.
    const name =
        header.data === undefined
            ? tDock("chat.queuedMessagesDock.childUpdateFrom")
            : header.data?.name?.trim() || t("sessions.status.untitledSession")
    if (!projectId || !workspaceId) return <>{name}</>
    return (
        <Link
            href={sessionRoutePath(`/w/${workspaceId}/p/${projectId}`, sessionId)}
            title={name}
            className="text-foreground underline-offset-2 hover:underline"
        >
            {name}
        </Link>
    )
}
