import {useEffect} from "react"

import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {
    $getRoot,
    $isRangeSelection,
    $getSelection,
    COMMAND_PRIORITY_HIGH,
    KEY_TAB_COMMAND,
} from "lexical"

interface SuggestionTabPluginProps {
    /** The text the placeholder offers. Tab types it into an empty editor. */
    suggestion: string
    /** Called after Tab typed the suggestion in. */
    onAccept?: () => void
}

/**
 * Plain Tab in an EMPTY editor types the offered suggestion in, for the person to edit or send.
 * Every other Tab (text already typed, Shift/modifiers held, an IME composition) falls through to
 * the indent plugin and the browser, so Tab still indents a list and Shift+Tab still leaves.
 */
export function SuggestionTabPlugin({suggestion, onAccept}: SuggestionTabPluginProps) {
    const [editor] = useLexicalComposerContext()

    useEffect(() => {
        return editor.registerCommand(
            KEY_TAB_COMMAND,
            (event) => {
                if (!suggestion || !editor.isEditable()) return false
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
            },
            COMMAND_PRIORITY_HIGH,
        )
    }, [editor, onAccept, suggestion])

    return null
}
