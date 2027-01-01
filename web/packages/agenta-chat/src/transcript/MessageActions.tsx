import {useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {nowTickAtom} from "@agenta/shared/state"
import {timeAgo} from "@agenta/shared/utils"
import {message} from "@agenta/ui/app-message"
import {PencilSimpleIcon as PencilSimple} from "@agenta/ui/icons"
import {BottomSheetMenu, type BottomSheetMenuItem} from "@agenta/ui/phone"
import {Copy} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {parseTraceTime} from "../model/traceTime"
import {messageCreatedAtAtomFamily} from "../state"

import type {MetaLineProps} from "./MetaLine"
import {useHold} from "./useHold"

type MessageMeta = Pick<MetaLineProps, "messageId" | "startedAt" | "copyText" | "onRewind">

const ActionSheet = ({
    meta: {messageId, startedAt, copyText, onRewind},
    open,
    onOpenChange,
}: {
    meta: MessageMeta
    open: boolean
    onOpenChange: (open: boolean) => void
}) => {
    const t = useT(chatTurnFooterCatalog)
    useAtomValue(nowTickAtom)
    const seenAt = useAtomValue(messageCreatedAtAtomFamily(messageId))
    const at = parseTraceTime(startedAt) ?? seenAt
    // Edit moves the focus to the composer: the sheet must not take it back.
    const picked = useRef(false)
    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text)
            message.success(t("chat.turnFooter.copied"))
        } catch {
            // The browser refused the clipboard, so nothing says that it was copied.
        }
    }
    const items: BottomSheetMenuItem[] = []
    if (copyText)
        items.push({
            key: "copy",
            label: t("chat.turnFooter.copy"),
            icon: <Copy size={18} />,
            onSelect: () => void copy(copyText),
        })
    if (onRewind)
        items.push({
            key: "edit",
            label: t("chat.turnFooter.editMessage"),
            icon: <PencilSimple size={18} />,
            onSelect: () => {
                picked.current = true
                onRewind()
            },
        })
    return (
        <BottomSheetMenu
            open={open}
            onOpenChange={onOpenChange}
            title={[t("chat.turnFooter.yourMessage"), at ? timeAgo(at) : null]
                .filter(Boolean)
                .join(" · ")}
            items={items}
            onCloseAutoFocus={(event) => {
                if (picked.current) event.preventDefault()
                picked.current = false
            }}
        />
    )
}

/**
 * A message on a phone: nothing stands under it, and a hold on it opens what the reader can do with
 * it. A screen reader and a keyboard have a button for the same sheet.
 */
export const MessageActions = ({meta, children}: {meta: MessageMeta; children: ReactNode}) => {
    const t = useT(chatTurnFooterCatalog)
    // Null until the first hold, so a long chat does not mount a sheet for each message.
    const [open, setOpen] = useState<boolean | null>(null)
    const hold = useHold(() => setOpen(true))
    // The sheet is not in the box of the hold: a tap in it would count as one on the message.
    return (
        <>
            <div
                {...hold}
                // The hold is for the actions, not for the browser's text selection; Copy takes the text.
                className="flex w-full min-w-0 select-none flex-col items-end gap-1 [-webkit-touch-callout:none]"
            >
                {children}
            </div>
            <button
                type="button"
                aria-haspopup="menu"
                onClick={() => setOpen(true)}
                className="sr-only"
            >
                {t("chat.turnFooter.messageActions")}
            </button>
            {open === null ? null : <ActionSheet meta={meta} open={open} onOpenChange={setOpen} />}
        </>
    )
}
