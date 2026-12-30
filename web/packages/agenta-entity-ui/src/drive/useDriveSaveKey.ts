import {type KeyboardEvent, useCallback} from "react"

/** Cmd/Ctrl+S on the editor's wrapper writes the draft now. */
export const useDriveSaveKey = (onSave: () => void) =>
    useCallback(
        (event: KeyboardEvent<HTMLElement>) => {
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return
            event.preventDefault()
            onSave()
        },
        [onSave],
    )
