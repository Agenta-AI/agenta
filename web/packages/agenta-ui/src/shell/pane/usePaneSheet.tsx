import {useRef} from "react"

import {SheetHandle} from "../../primitives/menu-sheet"
import {SheetDrag} from "../../primitives/use-sheet-drag"

/**
 * The one bottom sheet of the pane's dialogs on a phone: a question and a form have the same handle
 * and the same drag. `pane.css` has its place and the look of a form's header and footer in it.
 */
export function usePaneSheet({
    phone,
    onClose,
}: {
    phone: boolean
    /** A drag down. The dialog can stay (it saves, or asks first): the sheet then goes back. */
    onClose: () => void
}) {
    const ref = useRef<HTMLDivElement>(null)
    return {
        ref,
        handle: phone ? (
            <>
                <SheetHandle />
                <SheetDrag onClose={onClose} />
            </>
        ) : null,
        className: phone ? "max-w-none rounded-b-none rounded-t-xl" : undefined,
        "data-pane-sheet": phone ? "" : undefined,
    }
}
