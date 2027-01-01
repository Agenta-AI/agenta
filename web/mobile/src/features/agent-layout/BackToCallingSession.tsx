import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import {SimpleTooltip} from "@agenta/ui/composed"
import {CaretLeftIcon as CaretLeft} from "@agenta/ui/icons"
import {Button} from "@agenta/ui/ui"
import Link from "next/link"

import type {CallingSession} from "./useCallingSession"

/** In a session another agent started: the way back to the session that started it. */
export const BackToCallingSession = ({
    calling,
    base,
    iconOnly = false,
}: {
    calling: CallingSession
    base: string
    iconOnly?: boolean
}) => {
    const t = useT(agentLayoutHeaderCatalog)
    if (calling.kind !== "session") return null
    const label = t("agentLayout.header.backToSession", {
        name: calling.name ?? t("agentLayout.header.untitledSession"),
    })
    return (
        <SimpleTooltip title={iconOnly ? label : undefined}>
            <Button
                asChild
                variant="ghost"
                size={iconOnly ? "icon-sm" : "sm"}
                className="min-w-0 max-w-60 shrink gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground"
            >
                <Link href={`${base}/sessions/${calling.id}`} aria-label={label}>
                    <CaretLeft aria-hidden className="size-3.5 shrink-0" />
                    {iconOnly ? null : <span className="truncate">{label}</span>}
                </Link>
            </Button>
        </SimpleTooltip>
    )
}
