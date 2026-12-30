/**
 * The visible way into the shortcuts sheet, and the owner of the `?` hotkey.
 *
 * A hotkey with no button teaches nobody, so the two ship together: this sits at the right edge of
 * the playground top bar, and pressing `?` anywhere outside a text field opens the same sheet.
 * Linear pairs `?` with a Help entry in its sidebar for the same reason.
 *
 * No `aria-keyshortcuts`: the attribute wants the physical keys and their modifiers, and `?` is
 * Shift+/ on a US layout, Shift+ß on a German one and Shift+, on a French one. Naming a standalone
 * `?` key would tell a screen reader something untrue on most keyboards. The tooltip still shows it.
 */
import {useCallback, useState} from "react"

import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {getShortcut, shortcutFaces} from "@agenta/shared/utils"
import {Keyboard} from "@phosphor-icons/react"

import {SimpleTooltip} from "../../composed"
import {Button} from "../../primitives"

import {KeyboardShortcutsSheet, useShortcutsSheetHotkey} from "./KeyboardShortcutsSheet"

export interface ShortcutsHelpButtonProps {
    /** Turn the `?` hotkey off where a host binds it itself. The button still works. */
    hotkey?: boolean
    className?: string
}

export const ShortcutsHelpButton = ({
    hotkey = true,
    className = "h-7 w-7 shrink-0 p-0",
}: ShortcutsHelpButtonProps) => {
    const t = useT(navigationCatalog)
    const [open, setOpen] = useState(false)
    const sheet = getShortcut("help.sheet")
    useShortcutsSheetHotkey(
        useCallback(() => setOpen(true), []),
        hotkey,
    )

    return (
        <>
            <SimpleTooltip
                title={t("navigation.items.keyboardShortcuts")}
                shortcut={sheet && shortcutFaces(sheet)}
            >
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("navigation.items.keyboardShortcuts")}
                    onClick={() => setOpen(true)}
                    className={className}
                >
                    <Keyboard size={14} />
                </Button>
            </SimpleTooltip>
            <KeyboardShortcutsSheet open={open} onOpenChange={setOpen} />
        </>
    )
}
