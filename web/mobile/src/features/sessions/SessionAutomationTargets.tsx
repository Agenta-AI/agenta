import {useEffect} from "react"

import {TriggerDeliveriesDrawer} from "@agenta/entity-ui/gatewayTrigger"
import {sessionRoutePath} from "@agenta/sessions/link"
import {AUTOMATION_QUERY_PARAM, readQueryParam} from "@agenta/shared/utils"
import {useRouter} from "next/router"

/** `?automation=` goes to the automation's page; "View delivery" opens a drawer that outlives its row. */
export const SessionAutomationTargets = ({base}: {base: string}) => {
    const router = useRouter()
    useEffect(() => {
        const id = readQueryParam(AUTOMATION_QUERY_PARAM)
        if (id) void router.replace(`${base}/automations/${encodeURIComponent(id)}`)
        // Read on arrival only: an open page's query names no automation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <TriggerDeliveriesDrawer
            onOpenSession={(sessionId) => void router.push(sessionRoutePath(base, sessionId))}
        />
    )
}
