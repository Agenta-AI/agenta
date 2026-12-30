import {useEffect} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {CheckIcon} from "@agenta/ui/icons"
import {Button, cn} from "@agenta/ui/ui"
import {WarningCircleIcon} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {sidebarToastAtom} from "./toast"

const NOTE_MS = 3000
/** Long enough to read it and press its button. */
const NOTE_WITH_ACTION_MS = 6000

const PLACE = {
    /** Over the footer of the open sidebar. */
    footer: "absolute inset-x-2 bottom-2",
    /** Over the phone's sidebar and the page beside it. */
    phone: "fixed inset-x-2",
    /** Beside the icon rail, over the page. */
    rail: "fixed bottom-2 left-[calc(var(--ag-sidebar-w)+8px)] w-56",
    /** At the bottom of a narrow window whose sidebar is shut. */
    window: "fixed inset-x-2 bottom-2 mx-auto max-w-sm lg:hidden",
}

/** What the last action did, where the sidebar is or was. */
export const SidebarToaster = ({place}: {place: keyof typeof PLACE}) => {
    const t = useT(sidebarCatalog)
    const [toast, setToast] = useAtom(sidebarToastAtom)
    useEffect(() => {
        if (toast?.kind !== "note") return
        const timer = setTimeout(() => setToast(null), toast.action ? NOTE_WITH_ACTION_MS : NOTE_MS)
        return () => clearTimeout(timer)
    }, [setToast, toast])
    // A failure stays until the person acts: on it, or with a press elsewhere or Escape.
    useEffect(() => {
        if (toast?.kind !== "failed") return
        const onPress = (event: PointerEvent) => {
            // Any toast: a narrow window has the docked sidebar mounted out of sight.
            if (event.target instanceof Element && event.target.closest(".ag-sb-toast")) return
            setToast(null)
        }
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setToast(null)
        }
        document.addEventListener("pointerdown", onPress)
        document.addEventListener("keydown", onKey)
        return () => {
            document.removeEventListener("pointerdown", onPress)
            document.removeEventListener("keydown", onKey)
        }
    }, [setToast, toast])
    if (!toast) return null

    const failed = toast.kind === "failed"
    const button = failed ? {label: t("sidebar.retry"), onSelect: toast.onRetry} : toast.action
    return (
        <div
            role={failed ? "alert" : "status"}
            className={cn(
                "ag-sb-toast ag-sb-fade z-10 flex min-h-9 items-center gap-2 rounded-lg border border-solid border-border bg-popover py-1 pl-2.5 pr-2 text-body-sm text-foreground",
                PLACE[place],
            )}
        >
            {failed ? (
                <WarningCircleIcon size={16} className="shrink-0 text-destructive" />
            ) : (
                <CheckIcon size={16} className="shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1">{toast.text}</span>
            {button ? (
                <Button
                    variant="ghost"
                    size="xs"
                    className="ag-sb-tap -mr-1.5 shrink-0 px-1.5 text-body-sm font-medium"
                    onClick={() => {
                        setToast(null)
                        button.onSelect()
                    }}
                >
                    {button.label}
                </Button>
            ) : null}
        </div>
    )
}
