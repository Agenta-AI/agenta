import {useLayoutEffect, type RefObject} from "react"

/** `p-4` of the pane around the dialog, above and below. */
const PANE_SPACE = 32

/**
 * A dialog is centred without the height of its failure banner (`data-dialog-failure`), so its top
 * edge stays when the banner comes. In a short pane it moves only as far as it must to stay inside.
 */
export function useSteadyTop(
    dialog: RefObject<HTMLElement | null>,
    /** `gap`: the space between the banner and what is beside it. A sheet is not centred. */
    {gap, sheet}: {gap: number; sheet: boolean},
) {
    useLayoutEffect(() => {
        const node = dialog.current
        if (!node) return
        node.style.marginBottom = ""
        const failure = node.querySelector<HTMLElement>("[data-dialog-failure]")
        if (!failure || !node.parentElement || sheet) return
        const added = failure.offsetHeight + gap
        const room = node.parentElement.clientHeight - PANE_SPACE - node.offsetHeight
        const below = Math.min(added, room)
        if (below > 0) node.style.marginBottom = `-${below}px`
    })
}
