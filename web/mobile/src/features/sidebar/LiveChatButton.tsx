import {useEffect, useRef, type RefObject} from "react"

import {formatNumber, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {SidebarIconButton, useSidebarView} from "@agenta/navigation-ui/sidebar"
import {cn} from "@agenta/ui/ui"
import {ChatCircleIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {
    liveChatOpenAtom,
    liveChatUnreadAtom,
    loadLiveChat,
    toggleLiveChat,
} from "../support/crispChat"

/** The chat window opens beside the docked sidebar, level with this button. */
const useWindowPlace = (ref: RefObject<HTMLButtonElement | null>, docked: boolean) => {
    useEffect(() => {
        const button = ref.current
        const sidebar = button?.closest("aside")
        if (!docked || !button || !sidebar) return
        const place = () => {
            const box = sidebar.getBoundingClientRect()
            // The docked sidebar is not drawn in a narrow window.
            if (!box.width) return
            const root = document.documentElement.style
            root.setProperty("--ag-live-chat-left", `${Math.round(box.right + 8)}px`)
            const bottom = window.innerHeight - button.getBoundingClientRect().bottom
            root.setProperty("--ag-live-chat-bottom", `${Math.round(bottom)}px`)
        }
        place()
        const size = new ResizeObserver(place)
        size.observe(sidebar)
        window.addEventListener("resize", place)
        return () => {
            size.disconnect()
            window.removeEventListener("resize", place)
        }
    }, [docked, ref])
}

/** Live chat, with what is unread. On a phone it is there only then; the project's sheet has the rest. */
export const LiveChatButton = () => {
    const t = useT(sidebarCatalog)
    const {collapsed, surface} = useSidebarView()
    const unread = useAtomValue(liveChatUnreadAtom)
    const open = useAtomValue(liveChatOpenAtom)
    const ref = useRef<HTMLButtonElement>(null)
    useWindowPlace(ref, surface === "docked")
    useEffect(() => {
        void loadLiveChat().catch(() => undefined)
    }, [])
    const waiting = unread > 0 && !open
    if (surface === "phone" && !waiting) return null
    return (
        <SidebarIconButton
            ref={ref}
            label={waiting ? t("sidebar.liveChatUnread", {count: unread}) : t("sidebar.liveChat")}
            side={collapsed ? "right" : "top"}
            data-live-chat-trigger
            aria-pressed={open}
            onClick={toggleLiveChat}
            className={cn(
                "ag-sb-edge aria-pressed:bg-secondary aria-pressed:text-foreground",
                collapsed && "ag-sb-rail-button",
                waiting &&
                    "w-auto min-w-6 gap-1 bg-secondary px-1.5 text-caption tabular-nums text-foreground",
            )}
        >
            <ChatCircleIcon />
            {waiting ? formatNumber(unread) : null}
        </SidebarIconButton>
    )
}
