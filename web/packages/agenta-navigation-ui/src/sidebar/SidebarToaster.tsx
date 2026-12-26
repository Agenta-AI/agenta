import {useEffect} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {Button} from "@agenta/ui/ui"
import {CheckIcon, WarningCircleIcon, XIcon} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {SidebarIconButton} from "./SidebarIconButton"
import {sidebarToastAtom} from "./toast"

const NOTE_MS = 3000
/** Long enough to read it and press its button. */
const NOTE_WITH_ACTION_MS = 6000

/** What the last action did, above the footer. */
export const SidebarToaster = () => {
    const t = useT(sidebarCatalog)
    const [toast, setToast] = useAtom(sidebarToastAtom)
    useEffect(() => {
        if (toast?.kind !== "note") return
        const timer = setTimeout(() => setToast(null), toast.action ? NOTE_WITH_ACTION_MS : NOTE_MS)
        return () => clearTimeout(timer)
    }, [setToast, toast])
    if (!toast) return null

    const failed = toast.kind === "failed"
    const button = failed ? {label: t("sidebar.retry"), onSelect: toast.onRetry} : toast.action
    return (
        <div
            role={failed ? "alert" : "status"}
            className="ag-sb-toast absolute inset-x-2 bottom-12 z-10 flex min-h-10 items-center gap-2 rounded-lg border border-solid border-border bg-popover py-1 pl-3 pr-1 text-body-sm text-foreground"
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
                    className="ag-sb-tap shrink-0"
                    onClick={() => {
                        setToast(null)
                        button.onSelect()
                    }}
                >
                    {button.label}
                </Button>
            ) : null}
            {failed ? (
                <SidebarIconButton label={t("sidebar.dismiss")} onClick={() => setToast(null)}>
                    <XIcon />
                </SidebarIconButton>
            ) : null}
        </div>
    )
}
