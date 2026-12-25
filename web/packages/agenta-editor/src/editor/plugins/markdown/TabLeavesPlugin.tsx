/** Tab leaves a document editor, so a keyboard user reaches the buttons around it. */
import {useEffect} from "react"

import {$isCodeNode} from "@lexical/code"
import {$isListItemNode} from "@lexical/list"
import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {$isTableCellNode} from "@lexical/table"
import {$findMatchingParent} from "@lexical/utils"
import {
    $getSelection,
    $isRangeSelection,
    BLUR_COMMAND,
    CLICK_COMMAND,
    COMMAND_PRIORITY_CRITICAL,
    KEY_DOWN_COMMAND,
    KEY_ESCAPE_COMMAND,
    KEY_TAB_COMMAND,
    mergeRegister,
    type LexicalNode,
} from "lexical"

const usesTab = (node: LexicalNode) =>
    $isListItemNode(node) || $isCodeNode(node) || $isTableCellNode(node)

/** Tab has a use of its own at the caret: it nests, indents or goes to the next cell. */
const $tabHasUse = () => {
    const selection = $getSelection()
    return (
        $isRangeSelection(selection) &&
        $findMatchingParent(selection.anchor.getNode(), usesTab) !== null
    )
}

/**
 * Opt-in, for a host with controls around the editor. Tab stays in a list item, a code block and a
 * table cell; there, one Escape releases it and the next Tab leaves. A second Escape is the host's.
 */
export function TabLeavesPlugin() {
    const [editor] = useLexicalComposerContext()
    useEffect(() => {
        let released = false
        const hold = () => {
            released = false
            return false
        }
        return mergeRegister(
            editor.registerCommand(
                KEY_DOWN_COMMAND,
                // Shift comes before the Tab of Shift+Tab.
                (event) => (["Tab", "Shift", "Escape"].includes(event.key) ? false : hold()),
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_ESCAPE_COMMAND,
                (event) => {
                    if (released || !$tabHasUse()) return hold()
                    released = true
                    event.preventDefault()
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_TAB_COMMAND,
                // Taken with no preventDefault: the browser moves the focus.
                () => released || !$tabHasUse(),
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(CLICK_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
            editor.registerCommand(BLUR_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
        )
    }, [editor])
    return null
}
