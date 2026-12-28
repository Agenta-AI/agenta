/**
 * The top of an item view that needs setup: what is missing, what the agent does until then, and
 * who can fix it when the viewer cannot. The view's own controls below it are the fix.
 */
import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {Warning} from "@phosphor-icons/react"

export interface SetupNoticeProps {
    title: string
    body: string
    /** From `needsSetupAskText`: shown only to a viewer who cannot fix it. */
    ask?: string | null
    /** The one button that fixes it, when no other control in the view does. */
    action?: ReactNode
}

export function SetupNotice({title, body, ask, action}: SetupNoticeProps) {
    return (
        <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-solid border-warning/30 bg-warning/10 px-3 py-2.5"
        >
            <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-warning" />
            <div className="flex min-w-0 flex-col gap-1 break-words">
                <span className="text-label font-semibold leading-5 text-foreground">{title}</span>
                <span className="text-meta leading-[18px] text-foreground">{body}</span>
                {ask ? (
                    <span className="text-meta font-medium leading-[18px] text-foreground">
                        {ask}
                    </span>
                ) : null}
                {action ? <div className="mt-1 flex">{action}</div> : null}
            </div>
        </div>
    )
}

/** Stands in for the tool permissions while there is no account or server to run the tools. */
export function PermissionsLater({name}: {name: string}) {
    const t = useT(needsSetupCatalog)
    return (
        <div className="flex flex-col gap-1">
            <span className="text-label font-semibold leading-5 text-foreground">
                {t("entityUi.needsSetup.permissionsLater")}
            </span>
            <span className="text-meta leading-[18px] text-muted-foreground">
                {t("entityUi.needsSetup.permissionsLaterNote", {name})}
            </span>
        </div>
    )
}
