/** What a running app puts in the pane's one header: its access, Reload, and its rows in More. */
import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import {usePaneLayout, type PaneAction, type PaneLayout, type PaneMenuItem} from "@agenta/ui/pane"
import {ArrowClockwiseIcon, CodeIcon, EyeIcon, LockSimpleIcon} from "@phosphor-icons/react"

import {PLAIN_CHROME, useDriveBodyChrome, type DriveBodyChrome} from "../openFile"
import {usePreviewCommentSession} from "../previewCommentMode"

import {ACCESS_TEXT} from "./AppAccessDialogs"
import type {AppAccessHint, AppAccessState} from "./useAppAccess"

const HINT = {
    "read-only": {label: "entityUi.driveApp.readOnlyTip", icon: <EyeIcon aria-hidden />},
    "no-access": {label: "entityUi.driveApp.noAccessTip", icon: <LockSimpleIcon aria-hidden />},
} as const satisfies Record<AppAccessHint, {label: string; icon: React.ReactNode}>

/** Where the hint shows: a header icon, or a line under the header of a narrow pane. */
export const hintPlace = (
    hint: AppAccessHint | null,
    layout: PaneLayout,
): "icon" | "line" | null => {
    if (hint === null) return null
    switch (layout.kind) {
        case "phone":
            return null
        case "page":
            return "icon"
        case "docked":
            return layout.size === "narrow" && hint === "read-only" ? "line" : "icon"
    }
}

export interface HtmlAppHeader {
    /** Null: the app has no access to set. */
    access: AppAccessState | null
    onViewCode: (() => void) | null
}

export function useHtmlAppChrome({
    header: {access, onViewCode},
    onReload,
    onBack,
}: {
    header: HtmlAppHeader
    onReload: () => void
    /** Back inside the app; null on its first page. */
    onBack: (() => void) | null
}) {
    const t = useT(driveAppCatalog)
    const layout = usePaneLayout()
    const phone = layout.kind === "phone"
    const hint = access?.hint ?? null
    const hintIcon = hintPlace(hint, layout) === "icon" ? hint : null
    const hintLabel = hintIcon ? t(HINT[hintIcon].label) : ""
    const reload = t("entityUi.driveApp.reload")
    const viewCode = t("entityUi.driveApp.viewCode")
    const fileAccess = t("entityUi.driveApp.fileAccessMenu")
    const level = t(
        access?.level ? ACCESS_TEXT[access.level].label : "entityUi.driveApp.accessNotSet",
    )
    const openSetting = access?.openSetting
    const comment = usePreviewCommentSession() !== null && !phone ? "on" : "off"

    const chrome = useMemo<DriveBodyChrome>(() => {
        const actions: PaneAction[] = [
            {
                key: "reload",
                label: reload,
                icon: <ArrowClockwiseIcon aria-hidden />,
                display: "icon",
                onSelect: onReload,
            },
        ]
        if (hintIcon && openSetting)
            actions.unshift({
                key: "app-access",
                label: hintLabel,
                icon: HINT[hintIcon].icon,
                display: "icon",
                onSelect: openSetting,
            })
        const menu: PaneMenuItem[] = []
        if (onViewCode)
            menu.push({
                key: "view-code",
                label: viewCode,
                icon: <CodeIcon aria-hidden />,
                onSelect: onViewCode,
            })
        if (openSetting)
            menu.push({
                key: "file-access",
                label: fileAccess,
                icon: <LockSimpleIcon aria-hidden />,
                detail: level,
                onSelect: openSetting,
            })
        return {...PLAIN_CHROME, actions, menu, comment, onBack}
    }, [
        reload,
        onReload,
        hintIcon,
        hintLabel,
        openSetting,
        viewCode,
        onViewCode,
        fileAccess,
        level,
        comment,
        onBack,
    ])
    useDriveBodyChrome(chrome)
}
