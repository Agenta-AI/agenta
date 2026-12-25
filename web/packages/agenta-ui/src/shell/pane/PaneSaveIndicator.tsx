import {useEffect, useRef} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {CircleNotchIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {Button} from "../../primitives/button"

import {usePaneLayout} from "./layoutContext"
import {isNarrowPane} from "./paneMode"
import {usePaneToast} from "./PaneToaster"
import type {PaneSaveStatus} from "./types"

const TOAST_ID = "pane-save"

/** A failed save shows one toast with Retry, which stays until a save works. */
function usePaneSaveToast(status: PaneSaveStatus): void {
    const t = useT(commonCatalog)
    // Another item's bar has its own status: this one's toast leaves with it.
    const {show, dismiss} = usePaneToast(TOAST_ID)
    const reason = status.kind === "failed" ? status.reason : null
    const retry = useRef<(() => void) | null>(null)
    retry.current = status.kind === "failed" ? status.onRetry : null
    const retryLabel = t("common.retry")
    const pinned = useRef(false)
    useEffect(() => {
        if (reason !== null) {
            pinned.current = true
            show({
                id: TOAST_ID,
                kind: "error",
                text: reason,
                action: {label: retryLabel, onSelect: () => retry.current?.()},
                pinned: true,
            })
        } else if (status.kind === "saved" && pinned.current) {
            pinned.current = false
            dismiss(TOAST_ID)
        }
    }, [reason, status.kind, retryLabel, show, dismiss])
}

/** The toast alone, for a page with no pane bar. */
export function PaneSaveToast({status}: {status: PaneSaveStatus}) {
    usePaneSaveToast(status)
    return null
}

/** Saving, or "Not saved" as a button that tries again, with the toast. At rest it draws nothing. */
export function PaneSaveIndicator({status}: {status: PaneSaveStatus}) {
    const t = useT(paneCatalog)
    usePaneSaveToast(status)
    // No room for the words in a narrow pane.
    const words = isNarrowPane(usePaneLayout()) ? "sr-only" : undefined
    switch (status.kind) {
        case "saved":
            return null
        case "saving":
            return (
                <span
                    role="status"
                    className="flex shrink-0 items-center gap-1.5 px-1 text-meta text-muted-foreground"
                >
                    <CircleNotchIcon aria-hidden className="size-3.5 animate-spin" />
                    <span className={words}>{t("ui.pane.saving")}</span>
                </span>
            )
        case "failed":
            return (
                <SimpleTooltip title={status.reason} side="bottom">
                    <Button
                        variant="ghost"
                        size="xs"
                        className="shrink-0 text-destructive hover:text-destructive"
                        aria-label={t("ui.pane.retrySave", {reason: status.reason})}
                        onClick={status.onRetry}
                    >
                        <WarningCircleIcon aria-hidden />
                        <span className={words}>{t("ui.pane.notSaved")}</span>
                    </Button>
                </SimpleTooltip>
            )
    }
}
