/**
 * Fallback surface for a parked client tool with no registered widget (design §"Where dispatch
 * lives"). It must SETTLE the part so the run never hangs silently: on mount it settles a neutral
 * non-error output, which resumes the run and lets the agent re-ask or move on.
 */
import {useEffect, useRef} from "react"

import {useT} from "@agenta/i18n"
import chatUnhandledClientToolCatalog from "@agenta/i18n/catalogs/chat.unhandledClientTool"
import {Info} from "@phosphor-icons/react"

import type {ClientToolWidgetProps as ClientToolHandlerProps} from "../skin"
const UnhandledClientTool = ({meta, settle}: ClientToolHandlerProps) => {
    const t = useT(chatUnhandledClientToolCatalog)
    const settledRef = useRef(false)
    useEffect(() => {
        if (settledRef.current || meta.settled) return
        settledRef.current = true
        const sent = settle({
            output: {status: "not_handled", message: "Not handled by this client."},
        })
        // A request with no saved row cannot be answered, and nobody waits for this answer.
        void Promise.resolve(sent).catch(() => undefined)
    }, [meta.settled, settle])

    return (
        <div className="flex min-w-0 items-center gap-2 py-1" title={meta.toolName}>
            <Info size={13} className="shrink-0 text-muted-foreground" />
            <span className="truncate text-meta text-muted-foreground">
                {t("chat.unhandledClientTool.notHandled")}
            </span>
        </div>
    )
}

export default UnhandledClientTool
