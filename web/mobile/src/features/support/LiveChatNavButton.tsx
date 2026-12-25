import {useEffect, useRef, type RefObject} from "react"

import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {useSidebarActionSize} from "@agenta/navigation-ui"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ChatCircleIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {liveChatOpenAtom, liveChatUnreadAtom, loadLiveChat, toggleLiveChat} from "./crispChat"

/** Publishes the vars globals.css uses to open Crisp beside the docked rail, level with this icon. */
const useAnchorWindow = (ref: RefObject<HTMLButtonElement | null>) => {
    useEffect(() => {
        const button = ref.current
        const rail = button?.closest("aside")
        if (!button || !rail) return
        const anchor = () => {
            const railBox = rail.getBoundingClientRect()
            // The docked rail is display:none below lg, and the drawer's copy never anchors.
            if (!railBox.width || rail.closest('[data-slot="sheet-content"]')) return
            const root = document.documentElement.style
            root.setProperty("--ag-live-chat-left", `${Math.round(railBox.right + 8)}px`)
            const bottom = window.innerHeight - button.getBoundingClientRect().bottom
            root.setProperty("--ag-live-chat-bottom", `${Math.round(bottom)}px`)
        }
        anchor()
        const observer = new ResizeObserver(anchor)
        observer.observe(rail)
        window.addEventListener("resize", anchor)
        return () => {
            observer.disconnect()
            window.removeEventListener("resize", anchor)
        }
    }, [ref])
}

/** The sidebar's live chat icon, beside Help and drawn like it (SidebarIconMenu's trigger). */
export const LiveChatNavButton = () => {
    const t = useT(navigationCatalog)
    const actionSize = useSidebarActionSize()
    const unread = useAtomValue(liveChatUnreadAtom)
    const open = useAtomValue(liveChatOpenAtom)
    const ref = useRef<HTMLButtonElement>(null)
    useAnchorWindow(ref)
    useEffect(() => {
        void loadLiveChat().catch(() => undefined)
    }, [])
    const label = t("navigation.chrome.liveChat")

    return (
        <SimpleTooltip title={label} side="top">
            <Button
                ref={ref}
                type="button"
                variant="ghost"
                size={actionSize}
                data-live-chat-trigger
                aria-label={unread ? t("navigation.chrome.liveChatUnread", {count: unread}) : label}
                aria-pressed={open}
                onClick={toggleLiveChat}
                className="relative shrink-0 text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
            >
                <ChatCircleIcon />
                {unread ? (
                    <span className="absolute right-0.5 top-0.5 size-1.5 rounded-round bg-destructive ring-2 ring-background" />
                ) : null}
            </Button>
        </SimpleTooltip>
    )
}
