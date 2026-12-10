import {type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"
import {Button, cn} from "@agenta/ui/ui"
import {ArrowUp, CircleNotch} from "@phosphor-icons/react"

export interface ComposerSendButtonProps {
    onClick?: () => void
    disabled?: boolean
    ariaLabel?: string
    /** The glyph for a variant of sending (the recorder's Done check). */
    icon?: ReactNode
    /** The send is in flight: the arrow spins and a second press is refused. */
    sending?: boolean
    /** The composer cannot send at all, not just empty: drawn inert. */
    blocked?: boolean
}

/** The composer's primary action: filled when there is something to send, a muted fill when not. */
export function ComposerSendButton({
    onClick,
    disabled,
    ariaLabel,
    icon,
    sending,
    blocked,
}: ComposerSendButtonProps) {
    const t = useT(uiChatInputCatalog)
    const off = (disabled || blocked) && !sending
    return (
        <Button
            size="icon-sm"
            variant={off ? "secondary" : "default"}
            aria-label={sending ? t("ui.chatInput.sending") : (ariaLabel ?? t("ui.chatInput.send"))}
            aria-busy={sending || undefined}
            disabled={disabled || sending}
            onClick={onClick}
            className={cn(
                "rounded-md transition-colors duration-fast",
                off && "text-muted-foreground disabled:opacity-100",
            )}
        >
            {sending ? (
                <CircleNotch className="size-3.5 animate-spin" />
            ) : (
                (icon ?? <ArrowUp className="size-4" />)
            )}
        </Button>
    )
}
