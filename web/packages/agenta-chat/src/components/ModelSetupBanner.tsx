import {useEffect, useState} from "react"

import {useT} from "@agenta/i18n"
import chatModelSetupBannerCatalog from "@agenta/i18n/catalogs/chat.modelSetupBanner"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {Info} from "@phosphor-icons/react"

import {useAgentModelSetup} from "../hooks/useAgentModelSetup"

import RevealCollapse from "./RevealCollapse"

export interface ModelSetupBannerProps {
    /** The saved agent revision the server checked. */
    revisionId: string
    /** Opens the model picker. Omitted, or a viewer who cannot fix it, shows no button. */
    onSetUp?: () => void
}

/**
 * The one banner the needs-setup check raises, and only for a model item. Tools, MCP servers,
 * secrets and app connections never reach it: they show a tag on their own card.
 */
export const ModelSetupBanner = ({revisionId, onSetUp}: ModelSetupBannerProps) => {
    const t = useT(chatModelSetupBannerCatalog)
    const {blocked, canFix, answered, message} = useAgentModelSetup(revisionId)
    // The first answer shows at once: a slide then would move the chat after it painted.
    const [settledFor, setSettledFor] = useState<string | null>(null)
    useEffect(() => {
        if (answered) setSettledFor(revisionId)
    }, [answered, revisionId])
    const action =
        onSetUp && canFix ? (
            <Button size="xs" variant="outline" className="shrink-0" onClick={onSetUp}>
                {t("chat.modelSetupBanner.setUp")}
            </Button>
        ) : null

    // The neutral setup banner, as the connect-model gate: secondary fill, a muted info icon.
    return (
        <RevealCollapse open={blocked} animate={settledFor === revisionId}>
            <div
                role="status"
                data-composer-inset=""
                // The inset banner (.rc-info): 4px in from the shell, radius-sm, secondary fill.
                className="mx-1 mt-1 flex min-h-8 items-center justify-between gap-2 rounded-sm bg-secondary py-1 pl-2 pr-1"
            >
                <span className="flex min-w-0 items-center gap-2 text-meta text-foreground">
                    <Info size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                    <span className={cn("min-w-0", LIFT.meta)}>
                        {/* The server's exact fix first; a viewer who cannot fix it learns who can. */}
                        {message ??
                            (action
                                ? t("chat.modelSetupBanner.noModel")
                                : t("chat.modelSetupBanner.askAdmin"))}
                    </span>
                </span>
                {action}
            </div>
        </RevealCollapse>
    )
}
