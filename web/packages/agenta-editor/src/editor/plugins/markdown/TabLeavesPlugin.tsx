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
    COMMAND_PRIORITY_LOW,
    INDENT_CONTENT_COMMAND,
    KEY_DOWN_COMMAND,
    KEY_ESCAPE_COMMAND,
    KEY_TAB_COMMAND,
    mergeRegister,
    OUTDENT_CONTENT_COMMAND,
    type LexicalNode,
} from "lexical"

const usesTab = (node: LexicalNode) =>
    $isListItemNode(node) || $isCodeNode(node) || $isTableCellNode(node)

/** What gives Tab a use of its own at the caret: it nests, indents or goes to the next cell. */
const $tabUse = (): LexicalNode | null => {
    const selection = $getSelection()
    return $isRangeSelection(selection)
        ? $findMatchingParent(selection.anchor.getNode(), usesTab)
        : null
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
                    if (released || !$tabUse()) return hold()
                    released = true
                    event.preventDefault()
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            // The default handler drops the focus. The host's Escape can ask a question first, and the
            // focus then comes back here.
            editor.registerCommand(KEY_ESCAPE_COMMAND, () => true, COMMAND_PRIORITY_LOW),
            editor.registerCommand(
                KEY_TAB_COMMAND,
                // Taken with no preventDefault: the browser moves the focus.
                (event) => {
                    const use = released ? null : $tabUse()
                    if (!$isListItemNode(use)) return use === null
                    // The default handler types a tab when the caret is inside the item's text.
                    event.preventDefault()
                    return editor.dispatchCommand(
                        event.shiftKey ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND,
                        undefined,
                    )
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(CLICK_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
            editor.registerCommand(BLUR_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
        )
    }, [editor])
    return null
}
