import {useEffect} from "react"

import {TriggerDeliveriesDrawer} from "@agenta/entity-ui/gatewayTrigger"
import {sessionRoutePath} from "@agenta/sessions/link"
import {AUTOMATION_QUERY_PARAM, readQueryParam} from "@agenta/shared/utils"
import {useRouter} from "next/router"

/**
 * Where the automation links of a page that lists sessions lead. `?automation=` goes to the
 * automation's own page: old links and notifications carry it. "View delivery" opens a drawer;
 * the page mounts it, since the row may leave under it on a refetch or a filter change.
 */
export const SessionAutomationTargets = ({base}: {base: string}) => {
    const router = useRouter()
    useEffect(() => {
        const id = readQueryParam(AUTOMATION_QUERY_PARAM)
        if (id) void router.replace(`${base}/automations/${encodeURIComponent(id)}`)
        // Read on arrival: the query of a page that is open does not name an automation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <TriggerDeliveriesDrawer
            onOpenSession={(sessionId) => void router.push(sessionRoutePath(base, sessionId))}
        />
    )
}
