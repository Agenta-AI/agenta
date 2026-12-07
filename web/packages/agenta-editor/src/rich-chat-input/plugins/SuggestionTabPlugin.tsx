import {useEffect} from "react"

import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {mergeRegister} from "@lexical/utils"
import {
    $getRoot,
    $getSelection,
    $isRangeSelection,
    COMMAND_PRIORITY_HIGH,
    KEY_ARROW_RIGHT_COMMAND,
    KEY_TAB_COMMAND,
} from "lexical"

interface SuggestionTabPluginProps {
    /** The text the placeholder offers. Tab or Right arrow types it into an empty editor. */
    suggestion: string
    /** Called after the key typed the suggestion in. */
    onAccept?: () => void
}

/**
 * Plain Tab or Right arrow in an EMPTY editor types the offered suggestion in, for the person to
 * edit or send. Every other press (text already typed, Shift/modifiers held, an IME composition)
 * falls through, so Tab still indents a list and Shift+Tab still leaves.
 */
export function SuggestionTabPlugin({suggestion, onAccept}: SuggestionTabPluginProps) {
    const [editor] = useLexicalComposerContext()

    useEffect(() => {
        const accept = (event: KeyboardEvent | null) => {
            if (!event || !suggestion || !editor.isEditable()) return false
            if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false
            if (event.isComposing) return false
            const empty = editor.getEditorState().read(() => $getRoot().getTextContent() === "")
            if (!empty) return false

            event.preventDefault()
            editor.update(() => {
                $getRoot().selectEnd()
                const selection = $getSelection()
                if ($isRangeSelection(selection)) selection.insertText(suggestion)
            })
            onAccept?.()
            return true
        }
        return mergeRegister(
            editor.registerCommand(KEY_TAB_COMMAND, accept, COMMAND_PRIORITY_HIGH),
            editor.registerCommand(KEY_ARROW_RIGHT_COMMAND, accept, COMMAND_PRIORITY_HIGH),
        )
    }, [editor, onAccept, suggestion])

    return null
}
