import {useState} from "react"

import {RevealCollapse} from "@agenta/chat/components"
import type {AgentModelKeyStatus} from "@agenta/chat/hooks"
import {providerAddView} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import chatMobileComposerCatalog from "@agenta/i18n/catalogs/chat.mobileComposer"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {RequestedView} from "@agenta/ui/view-stack"
import {Info} from "@phosphor-icons/react"

/** "Add a provider or subscription"; a picked provider's form takes its place. */
const ADD_PROVIDER_REQUEST = {view: providerAddView, params: {}, target: {kind: "project"}} as const

/**
 * Mobile skin of the desktop `ConnectModelBanner` — the set-up-your-key prompt above the composer
 * while the project vault holds no provider connection (`gateActive` on `useAgentModelKeyStatus`,
 * which is project-wide, not per-provider). The composer is disabled alongside it, and the task
 * parked by Home waits instead of being spent on a run that would fail (see `pendingTaskPolicy`).
 *
 * Always mounted so it can animate IN (gate activates) and OUT (key saved) through `RevealCollapse`
 * instead of popping. The sheet sits outside the collapse: it must survive the strip closing under
 * it, which is exactly what happens when the key lands.
 */
export const ConnectModelStrip = ({gateActive}: Pick<AgentModelKeyStatus, "gateActive">) => {
    const t = useT(chatMobileComposerCatalog)
    const [open, setOpen] = useState(false)

    return (
        <>
            <RevealCollapse open={gateActive}>
                {/* The neutral setup banner (provider-gate): secondary fill, a muted info icon. */}
                <div
                    role="status"
                    data-composer-inset=""
                    className="mx-1 mt-1 flex min-h-8 items-center justify-between gap-2 rounded-sm bg-secondary py-1 pl-2 pr-1"
                >
                    <span className="flex min-w-0 items-center gap-2 text-meta text-foreground">
                        <Info size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                        <span className={cn("truncate", LIFT.meta)}>
                            {t("chat.mobileComposer.addProviderKey")}
                        </span>
                    </span>
                    <Button
                        size="xs"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => setOpen(true)}
                    >
                        {t("chat.mobileComposer.setUpProviders")}
                    </Button>
                </div>
            </RevealCollapse>
            {open ? (
                <RequestedView request={ADD_PROVIDER_REQUEST} onClosed={() => setOpen(false)} />
            ) : null}
        </>
    )
}
