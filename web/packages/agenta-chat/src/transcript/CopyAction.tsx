import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {CheckIcon as Check} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {Copy} from "@phosphor-icons/react"

const COPIED_MS = 1500

/** Copies a text; the icon is a check for a moment. The text is built on the click. */
export const CopyAction = ({text}: {text: () => string}) => {
    const t = useT(chatTurnFooterCatalog)
    const [copied, setCopied] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text())
        } catch {
            // The browser refused the clipboard: the icon stays, so nothing claims it was copied.
            return
        }
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPIED_MS)
    }
    return (
        <ChatActionIconButton
            label={copied ? t("chat.turnFooter.copied") : t("chat.turnFooter.copy")}
            icon={
                <span key={String(copied)} className={cn("flex", copied && "ag-pop")}>
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                </span>
            }
            onClick={() => void copy()}
            // The check is the feedback; a tooltip only repeats it.
            tooltip={!copied}
        />
    )
}
