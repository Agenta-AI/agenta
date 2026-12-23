import {$isLinkNode} from "@lexical/link"
import {$isElementNode, $isTextNode, type ElementNode} from "lexical"

// Markdown parsers drop the backslash of an escape ("\\." becomes "."), and Lexical also decodes
// "&#39;". A prompt must keep both, so an import runs on protected text: every escape is doubled
// behind a marker, the parser removes only the copy, and the markers are cleared from the nodes.
// The markers are Unicode noncharacters, which real text does not contain.
const MARK = "\uFDD0"
const BACKSLASH_MARK = "\uFDD1"

export function protectEscapes(markdown: string): string {
    return markdown
        .replace(/&(?=#\d+;)/g, `&${MARK}`)
        .replace(/\\([!-/:-@[-`{-~])/g, (escape, char: string) =>
            char === "\\" ? `\\${BACKSLASH_MARK}${escape}${BACKSLASH_MARK}` : `\\${MARK}${escape}`,
        )
}

/**
 * The original of protected text, whether or not a parser removed the copies: Lexical unescapes a
 * code span only when it starts a line. A marker is cleared only behind the character it was added
 * to. Clearing any marker would join the text around one that was already there, such as
 * "java<marker>script:".
 */
export function restoreEscapes(text: string): string {
    return text
        .replace(/\\\uFDD1\\\\?\uFDD1|\\\uFDD0\\?/g, (match) =>
            match[1] === BACKSLASH_MARK ? "\\\\" : "\\",
        )
        .replace(/&\uFDD0/g, "&")
}

export function $restoreEscapes(parent: ElementNode): void {
    for (const child of parent.getChildren()) {
        if ($isTextNode(child)) {
            const text = child.getTextContent()
            const restored = restoreEscapes(text)
            if (restored !== text) child.setTextContent(restored)
        } else if ($isElementNode(child)) {
            if ($isLinkNode(child)) {
                // The HTML import percent-encodes a URL, with or without unescaping it.
                const url = child.getURL()
                const restored = restoreEscapes(url)
                    .replace(/%5C%EF%B7%91%5C(?:%5C)?%EF%B7%91/g, "%5C%5C")
                    .replace(/%5C%EF%B7%90(?:%5C)?/g, "%5C")
                    .replace(/&(?:amp;)?%EF%B7%90/g, "&")
                if (restored !== url) child.setURL(restored)
                const title = child.getTitle()
                if (title) child.setTitle(restoreEscapes(title))
            }
            $restoreEscapes(child)
        }
    }
}
