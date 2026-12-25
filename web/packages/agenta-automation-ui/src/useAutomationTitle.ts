import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import type {ItemHeroEditable} from "@agenta/ui/composed"

/**
 * An automation's name as `ItemHero` edits it: Enter and blur save it, Escape undoes the edit
 * only. A name that did not save goes back to the saved one.
 */
export const useAutomationTitle = ({
    name,
    onRename,
}: {
    name: string
    onRename: (next: string) => Promise<unknown>
}): ItemHeroEditable => {
    const t = useT(automationsEditorCatalog)
    // Null: no edit in progress.
    const [draft, setDraft] = useState<string | null>(null)
    // Blur runs in the same event as Enter, before the state update.
    const editing = useRef<string | null>(null)
    const edit = (next: string | null) => {
        editing.current = next
        setDraft(next)
    }
    // The new name shows while it saves.
    const [sending, setSending] = useState<string | null>(null)
    const commit = () => {
        const next = editing.current?.trim()
        edit(null)
        if (!next || next === name) return
        setSending(next)
        void onRename(next).finally(() => setSending(null))
    }
    return {
        value: draft ?? sending ?? name,
        onChange: edit,
        onBlur: commit,
        onKeyDown: (event) => {
            if (event.key === "Enter") {
                event.preventDefault()
                event.stopPropagation()
                commit()
                return
            }
            // With no edit, Escape steps the view back.
            if (event.key !== "Escape" || editing.current === null) return
            event.preventDefault()
            event.stopPropagation()
            edit(null)
        },
        "aria-label": t("automations.editor.namePlaceholder"),
        title: t("automations.editor.rename"),
    }
}
