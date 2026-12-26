/** The token composer's contenteditable surface: `{{selector}}` segments render as chips. */
import {useCallback, useEffect, useRef} from "react"

import {splitTemplate} from "@agenta/entities/gatewayTrigger"
import {createT} from "@agenta/i18n"
import triggerSharedCatalog from "@agenta/i18n/catalogs/entityUi.triggerShared"

// The pill DOM is built in a callback, outside render.
const tNow = createT(triggerSharedCatalog)

// Copy puts the template here next to the readable text, so a paste in a pill editor gets
// its pills back. Other apps read only the readable text.
const TEMPLATE_TYPE = "application/x-agenta-template"

function appendLines(parent: Node, text: string) {
    text.replace(/\r\n?/g, "\n")
        .split("\n")
        .forEach((line, i) => {
            if (i > 0) parent.appendChild(document.createElement("br"))
            if (line) parent.appendChild(document.createTextNode(line))
        })
}

// Pill-style composer: a contenteditable where `{{token}}` segments render as inline,
// atomic chips (friendly labels). Source of truth is the template string; it re-renders
// the DOM only when `value` changes from outside (not on the user's own keystrokes).
export function PillEditor({
    value,
    onChange,
    insertApi,
    labelFor,
    placeholder,
    ariaLabel,
}: {
    value: string
    onChange: (next: string) => void
    /** `insert(selector)` puts a pill at the caret, or at the end when the box is not focused. */
    insertApi?: React.MutableRefObject<{insert: (selector: string) => void} | null>
    /** The label a pill shows for its selector. */
    labelFor: (selector: string) => string
    placeholder?: string
    /** Accessible name of the text box. */
    ariaLabel?: string
}) {
    const ref = useRef<HTMLDivElement>(null)
    const lastSerialized = useRef<string>("")

    const makePill = useCallback(
        (selector: string) => {
            const inner = selector.startsWith("$.") ? selector.slice(2) : selector
            const label = labelFor(selector)
            const span = document.createElement("span")
            span.dataset.token = inner
            span.contentEditable = "false"
            span.className =
                "group/pill mx-0.5 inline-flex h-5 select-none items-center gap-1 rounded-sm bg-secondary px-1.5 align-middle text-meta font-medium text-foreground"
            span.appendChild(document.createTextNode(label))
            const remove = document.createElement("button")
            remove.type = "button"
            remove.dataset.remove = ""
            remove.ariaLabel = tNow("entityUi.triggerShared.removeLabel", {label})
            remove.className =
                "hidden cursor-pointer border-0 bg-transparent p-0 text-meta leading-none text-inherit group-hover/pill:inline focus-visible:inline pointer-coarse:inline"
            remove.textContent = "×"
            span.appendChild(remove)
            return span
        },
        [labelFor],
    )

    // Text as text nodes and <br>, each `{{selector}}` as a pill.
    const templateNodes = useCallback(
        (tpl: string): DocumentFragment => {
            const frag = document.createDocumentFragment()
            for (const seg of splitTemplate(tpl)) {
                if (seg.literal != null) appendLines(frag, seg.literal)
                else if (seg.selector != null) frag.appendChild(makePill(seg.selector))
            }
            return frag
        },
        [makePill],
    )

    const render = useCallback(
        (tpl: string) => {
            const el = ref.current
            if (!el) return
            el.innerHTML = ""
            el.appendChild(templateNodes(tpl))
        },
        [templateNodes],
    )

    const serialize = useCallback((el: HTMLElement): string => {
        let out = ""
        el.childNodes.forEach((node) => {
            if (node.nodeType === Node.TEXT_NODE) out += node.textContent ?? ""
            else if (node instanceof HTMLElement) {
                if (node.dataset.token != null) out += `{{${node.dataset.token}}}`
                else if (node.tagName === "BR") out += "\n"
                else out += "\n" + serialize(node)
            }
        })
        return out
    }, [])

    useEffect(() => {
        if (value !== lastSerialized.current) {
            render(value)
            lastSerialized.current = value
        }
    }, [value, render])

    const commit = useCallback(() => {
        const el = ref.current
        if (!el) return
        const next = serialize(el)
        lastSerialized.current = next
        onChange(next)
    }, [serialize, onChange])

    // Insert nodes at the caret and put the caret after them.
    const insertNodes = useCallback((frag: DocumentFragment) => {
        const sel = window.getSelection()
        if (!sel?.rangeCount) return
        const range = sel.getRangeAt(0)
        range.deleteContents()
        const last = frag.lastChild
        range.insertNode(frag)
        if (!last) return
        range.setStartAfter(last)
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)
    }, [])

    // Plain text, newlines as <br> (what `serialize` reads back).
    const insertText = useCallback(
        (text: string) => {
            const frag = document.createDocumentFragment()
            appendLines(frag, text)
            insertNodes(frag)
        },
        [insertNodes],
    )

    // The template is plain text plus atomic pills; pasted markup would both corrupt
    // `serialize` and inject live nodes into the editor. A copy from a pill editor brings
    // its template, so its pills come back as pills.
    const onPaste = useCallback(
        (e: React.ClipboardEvent) => {
            e.preventDefault()
            const tpl = e.clipboardData.getData(TEMPLATE_TYPE)
            if (tpl) insertNodes(templateNodes(tpl))
            else insertText(e.clipboardData.getData("text/plain"))
            commit()
        },
        [insertNodes, templateNodes, insertText, commit],
    )

    // The selection as a template, and as readable text with each pill as its label.
    const copySelection = useCallback(
        (e: React.ClipboardEvent): Range | null => {
            const sel = window.getSelection()
            if (!sel?.rangeCount || sel.isCollapsed) return null
            const range = sel.getRangeAt(0)
            const holder = document.createElement("div")
            holder.appendChild(range.cloneContents())
            const tpl = serialize(holder)
            const text = splitTemplate(tpl)
                .map((seg) => seg.literal ?? labelFor(seg.selector ?? ""))
                .join("")
            e.preventDefault()
            e.clipboardData.setData("text/plain", text)
            e.clipboardData.setData(TEMPLATE_TYPE, tpl)
            return range
        },
        [serialize, labelFor],
    )

    const onCopy = useCallback((e: React.ClipboardEvent) => void copySelection(e), [copySelection])

    const onCut = useCallback(
        (e: React.ClipboardEvent) => {
            const range = copySelection(e)
            if (!range) return
            range.deleteContents()
            commit()
        },
        [copySelection, commit],
    )

    useEffect(() => {
        if (!insertApi) return
        insertApi.current = {
            insert: (selector: string) => {
                const el = ref.current
                if (!el) return
                el.focus()
                const sel = window.getSelection()
                const pill = makePill(selector)
                const space = document.createTextNode(" ")
                let range: Range
                if (sel?.rangeCount && el.contains(sel.anchorNode)) {
                    range = sel.getRangeAt(0)
                    range.deleteContents()
                } else {
                    range = document.createRange()
                    range.selectNodeContents(el)
                    range.collapse(false)
                }
                range.insertNode(space)
                range.insertNode(pill)
                range.setStartAfter(space)
                range.collapse(true)
                sel?.removeAllRanges()
                sel?.addRange(range)
                commit()
            },
        }
        return () => {
            insertApi.current = null
        }
    }, [insertApi, makePill, commit])

    // The pill's × removes the pill, like Backspace does.
    const onClick = (e: React.MouseEvent) => {
        const remove = (e.target as HTMLElement).closest("[data-remove]")
        if (!remove) return
        e.preventDefault()
        remove.parentElement?.remove()
        commit()
    }

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key !== "Enter") return
        e.preventDefault()
        insertText("\n")
        commit()
    }

    return (
        <div className="relative box-border w-full rounded-md border border-solid border-border bg-background focus-ring-field">
            {placeholder && !value ? (
                <span
                    aria-hidden
                    className="pointer-events-none absolute inset-x-2.5 top-2 truncate text-body-sm leading-6 text-muted-foreground in-data-[part-size=phone]:text-field-lg"
                >
                    {placeholder}
                </span>
            ) : null}
            <div
                ref={ref}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-label={ariaLabel}
                aria-placeholder={placeholder}
                onInput={commit}
                onPaste={onPaste}
                onCopy={onCopy}
                onCut={onCut}
                onKeyDown={onKeyDown}
                onClick={onClick}
                className="box-border max-h-70 min-h-21.5 w-full overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-1.75 text-body-sm leading-6 text-foreground outline-none in-data-[part-size=phone]:text-field-lg"
            />
        </div>
    )
}
