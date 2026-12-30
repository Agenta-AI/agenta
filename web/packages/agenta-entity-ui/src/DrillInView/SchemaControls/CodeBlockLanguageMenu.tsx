/**
 * CodeBlockLanguageMenu
 *
 * Renders a language picker pinned to the top-right of EVERY code block in the editor (not only the
 * focused one), so each block's reserved top strip always carries its language instead of leaving a
 * dead gap. It mounts inside the editor's `EditorProvider`. The picker drives `CodeNode.setLanguage`,
 * which the Prism highlighter (registered in MarkdownEditor) reads.
 *
 * Positioning: absolute in the editor's scroll box (`.md-prose`), so the pickers scroll and clip
 * with the text and stay under every dialog.
 */
import {useCallback, useEffect, useMemo, useState} from "react"

import {useLexicalComposerContext} from "@agenta/editor/editor"
import {useT} from "@agenta/i18n"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {cn} from "@agenta/ui/styles"
import {Combobox} from "@agenta/ui/ui"
import {$isCodeNode, getCodeLanguageOptions, getLanguageFriendlyName, normalizeCodeLanguage} from "@lexical/code"
import {$getNodeByKey, $getRoot} from "lexical"
import {createPortal} from "react-dom"

interface BlockMenu {
    key: string
    lang: string
    top: number
    right: number
}

export function CodeBlockLanguageMenu({
    editable = true,
    corner = false,
}: {
    editable?: boolean
    /** Small and bare, on the first code line; the text leaves it `w-28` (`[data-in-form]`). */
    corner?: boolean
}) {
    const t = useT(schemaControlsCatalog)
    const [editor] = useLexicalComposerContext()
    // Friendly name in list AND trigger, so antd's `labelRender` has nothing left to do.
    const options = useMemo(
        () =>
            getCodeLanguageOptions().map(([value, label]) => ({
                value,
                label: getLanguageFriendlyName(value) || label,
                searchValue: `${label} ${value}`,
            })),
        [],
    )
    const [menus, setMenus] = useState<BlockMenu[]>([])
    const [box, setBox] = useState<HTMLElement | null>(null)

    const recompute = useCallback(() => {
        const scroller = editor.getRootElement()?.closest<HTMLElement>(".md-prose") ?? null
        setBox(scroller)
        if (!scroller) return
        const origin = scroller.getBoundingClientRect()
        editor.getEditorState().read(() => {
            const next: BlockMenu[] = []
            for (const child of $getRoot().getChildren()) {
                if (!$isCodeNode(child)) continue
                const el = editor.getElementByKey(child.getKey())
                if (!el) continue
                const rect = el.getBoundingClientRect()
                next.push({
                    key: child.getKey(),
                    lang: normalizeCodeLanguage(child.getLanguage() ?? ""),
                    top: rect.top - origin.top + scroller.scrollTop,
                    right: scroller.clientWidth - (rect.right - origin.left),
                })
            }
            setMenus(next)
        })
    }, [editor])

    useEffect(() => editor.registerUpdateListener(() => recompute()), [editor, recompute])

    useEffect(() => {
        // Recompute after mount so existing blocks get pickers without an edit. On a cold open the
        // drawer is still sliding in and the markdown is still hydrating, so the first rects are
        // stale (the picker would otherwise only appear once some later event nudged a recompute —
        // e.g. a hover). Re-run across the next frames + a few timeouts to settle on the real rects.
        recompute()
        const raf = requestAnimationFrame(recompute)
        const timers = [60, 180, 360].map((delay) => window.setTimeout(recompute, delay))
        const observer = new ResizeObserver(recompute)
        const unregisterRoot = editor.registerRootListener((root, previous) => {
            if (previous) observer.unobserve(previous)
            if (root) observer.observe(root)
        })
        return () => {
            cancelAnimationFrame(raf)
            timers.forEach(clearTimeout)
            unregisterRoot()
            observer.disconnect()
        }
    }, [editor, recompute])

    const setLanguage = useCallback(
        (key: string, lang: string) => {
            editor.update(() => {
                const node = $getNodeByKey(key)
                if ($isCodeNode(node)) node.setLanguage(lang)
            })
        },
        [editor],
    )

    if (!menus.length || !box) return null

    return createPortal(
        <>
            {menus.map((m) => (
                <div
                    key={m.key}
                    className={cn("absolute z-10 rounded-md", !corner && "bg-popover")}
                    style={{top: m.top + 7, right: m.right + 8}}
                    // Don't let interactions here reach the editor.
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    <Combobox
                        aria-label={t("entityUi.schemaControls.codeBlockLanguage")}
                        disabled={!editable}
                        value={m.lang || undefined}
                        placeholder={t("entityUi.schemaControls.plainText")}
                        options={options}
                        onChange={(lang) => lang && setLanguage(m.key, lang)}
                        variant="ghost"
                        className={cn(
                            "h-6 text-meta",
                            corner
                                ? "w-28 border-transparent bg-transparent [&_span]:justify-end"
                                : "min-w-[96px]",
                        )}
                        contentClassName="w-auto min-w-[160px]"
                    />
                </div>
            ))}
        </>,
        box,
    )
}
