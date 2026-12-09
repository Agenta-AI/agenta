/**
 * Backspace rules the default editor does not know: a chip goes in one press together with the
 * space after it, and a press in an empty field is the host's (the Builder removes its agent).
 */
import {useEffect, useRef} from "react"

import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {
    $getRoot,
    $getSelection,
    $isRangeSelection,
    $isTextNode,
    COMMAND_PRIORITY_HIGH,
    KEY_BACKSPACE_COMMAND,
} from "lexical"

import {$isMentionChipNode} from "../nodes/MentionChipNode"

export function BackspacePlugin({onBackspaceEmpty}: {onBackspaceEmpty?: () => void}) {
    const [editor] = useLexicalComposerContext()
    const onEmptyRef = useRef(onBackspaceEmpty)
    onEmptyRef.current = onBackspaceEmpty

    useEffect(
        () =>
            editor.registerCommand(
                KEY_BACKSPACE_COMMAND,
                (event) => {
                    const selection = $getSelection()
                    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
                    if (onEmptyRef.current && $getRoot().getTextContent() === "") {
                        event.preventDefault()
                        onEmptyRef.current()
                        return true
                    }
                    const node = selection.anchor.getNode()
                    if (!$isTextNode(node) || selection.anchor.offset !== 1) return false
                    const chip = node.getPreviousSibling()
                    if (!$isMentionChipNode(chip) || !node.getTextContent().startsWith(" "))
                        return false
                    event.preventDefault()
                    chip.remove()
                    node.spliceText(0, 1, "", true)
                    return true
                },
                COMMAND_PRIORITY_HIGH,
            ),
        [editor],
    )
    return null
}
