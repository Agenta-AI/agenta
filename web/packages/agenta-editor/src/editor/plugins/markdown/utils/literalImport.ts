import {$isCodeNode} from "@lexical/code"
import {$isLinkNode} from "@lexical/link"
import {$isElementNode, $isTextNode, type ElementNode} from "lexical"

// Markdown parsers drop the backslash of an escape ("\." becomes "."), and Lexical also decodes
// "&#39;". A prompt must keep both, so an import runs on protected text: every escape is doubled
// behind a marker, the parser removes only the copy, and the markers are cleared from the nodes.
// The markers are Unicode noncharacters, which real text does not contain.
const MARK = "\uFDD0"
// An escaped backslash has its own marker, so what the parser leaves of it stays unambiguous.
const BACKSLASH_MARK = "\uFDD1"

export function protectEscapes(markdown: string): string {
    return markdown
        .replace(/&(?=#\d+;)/g, `&${MARK}`)
        .replace(/\\([!-/:-@[-`{-~])/g, (escape, char: string) =>
            char === "\\" ? `\\${BACKSLASH_MARK}${escape}` : `\\${MARK}${escape}`,
        )
}

// Both restore functions clear a marker only behind the character it was added to. Clearing any
// marker would join text around one that was already there, such as "java<marker>script:".

/** The original of protected text that no parser has unescaped, such as code. */
export function restoreRaw(text: string): string {
    return text.replace(/\\[\uFDD0\uFDD1]\\/g, "\\").replace(/&\uFDD0(?=#\d+;)/g, "&")
}

function restoreParsed(text: string): string {
    // A backslash still behind MARK was cut off from the character it escaped, so it is the copy.
    return text.replace(/\\(?:\uFDD0\\?|\uFDD1)/g, "\\").replace(/&\uFDD0(?=#\d+;)/g, "&")
}

export function $restoreEscapes(parent: ElementNode): void {
    const isCode = $isCodeNode(parent)
    for (const child of parent.getChildren()) {
        if ($isTextNode(child)) {
            const text = child.getTextContent()
            const restored =
                isCode || child.hasFormat("code") ? restoreRaw(text) : restoreParsed(text)
            if (restored !== text) child.setTextContent(restored)
        } else if ($isElementNode(child)) {
            if ($isLinkNode(child)) {
                // The HTML import has unescaped and percent-encoded the URL.
                const url = child.getURL()
                const restored = restoreRaw(url)
                    .replace(/%5C%EF%B7%9[01]/g, "%5C")
                    .replace(/&(?:amp;)?%EF%B7%90(?=#\d+;)/g, "&")
                if (restored !== url) child.setURL(restored)
                const title = child.getTitle()
                if (title) child.setTitle(restoreRaw(title))
            }
            $restoreEscapes(child)
        }
    }
}
