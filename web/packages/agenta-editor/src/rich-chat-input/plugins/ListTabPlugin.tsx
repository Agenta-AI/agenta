/** Tab nests a list item or indents code; elsewhere Tab leaves the field, so focus is never trapped. */
import {useEffect} from "react"

import {$isCodeNode} from "@lexical/code"
import {$isListItemNode} from "@lexical/list"
import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {$findMatchingParent} from "@lexical/utils"
import {
    $getSelection,
    $isRangeSelection,
    COMMAND_PRIORITY_EDITOR,
    INDENT_CONTENT_COMMAND,
    INSERT_TAB_COMMAND,
    KEY_TAB_COMMAND,
    OUTDENT_CONTENT_COMMAND,
} from "lexical"

export function ListTabPlugin() {
    const [editor] = useLexicalComposerContext()
    useEffect(
        () =>
            editor.registerCommand(
                KEY_TAB_COMMAND,
                (event) => {
                    const selection = $getSelection()
                    if (!$isRangeSelection(selection)) return false
                    const node = selection.anchor.getNode()
                    if ($findMatchingParent(node, $isCodeNode) && !event.shiftKey) {
                        event.preventDefault()
                        return editor.dispatchCommand(INSERT_TAB_COMMAND, undefined)
                    }
                    if (!$findMatchingParent(node, $isListItemNode)) return false
                    event.preventDefault()
                    return editor.dispatchCommand(
                        event.shiftKey ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND,
                        undefined,
                    )
                },
                COMMAND_PRIORITY_EDITOR,
            ),
        [editor],
    )
    return null
}
