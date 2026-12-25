import {useRef} from "react"

import {SheetHandle, useSheetDrag} from "../../primitives/menu-sheet"

/**
 * The one bottom sheet of the pane's dialogs on a phone: a question and a form have the same handle
 * and the same swipe. `pane.css` has its place and the look of a form's header and footer in it.
 */
export function usePaneSheet({
    phone,
    open,
    onClose,
}: {
    phone: boolean
    open: boolean
    /** A swipe down. The dialog can stay (it saves, or asks first): the sheet then goes back. */
    onClose: () => void
}) {
    const ref = useRef<HTMLDivElement>(null)
    const noScrim = useRef<HTMLDivElement>(null)
    useSheetDrag(open && phone, ref, noScrim, onClose)
    return {
        ref,
        handle: phone ? <SheetHandle /> : null,
        className: phone ? "max-w-none rounded-b-none rounded-t-xl" : undefined,
        "data-pane-sheet": phone ? "" : undefined,
    }
}
