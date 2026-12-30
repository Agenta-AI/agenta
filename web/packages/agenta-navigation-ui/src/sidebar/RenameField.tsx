import {useEffect, useRef} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"

/** The name as a field in its row. Enter or a click elsewhere saves; Escape and "" change nothing. */
export const RenameField = ({
    name,
    draft,
    onDraft,
    onSave,
    onDone,
}: {
    name: string
    draft: string
    onDraft: (draft: string) => void
    onSave: (name: string) => Promise<boolean>
    /** `byKey`: the focus goes back to the row. */
    onDone: (byKey: boolean) => void
}) => {
    const t = useT(sidebarCatalog)
    const field = useRef<HTMLInputElement>(null)
    const ended = useRef(false)

    // After the menu has given its focus back, or the field would lose it at once.
    useEffect(() => {
        // Typed in before its page changed, the field goes on at the end of the text.
        const typed = draft !== name
        const frame = requestAnimationFrame(() => {
            if (typed) field.current?.focus()
            else field.current?.select()
        })
        return () => cancelAnimationFrame(frame)
    }, [])

    const end = (save: boolean, byKey = false) => {
        // Enter ends the edit and then blurs the field: one of the two counts.
        if (ended.current) return
        ended.current = true
        const next = draft.trim()
        if (save && next && next !== name) void onSave(next)
        onDone(byKey)
    }

    return (
        <input
            ref={field}
            autoFocus
            value={draft}
            aria-label={t("sidebar.sessionName")}
            onChange={(event) => onDraft(event.target.value)}
            onBlur={() => end(true)}
            onKeyDown={(event) => {
                // An input method takes both keys for itself.
                if (event.nativeEvent.isComposing) return
                if (event.key !== "Enter" && event.key !== "Escape") return
                event.preventDefault()
                event.stopPropagation()
                end(event.key === "Enter", true)
            }}
            className="ag-sb-rename mx-px box-border h-6 min-w-0 flex-1 rounded-sm border border-solid border-ring bg-background px-1.5 text-body text-foreground outline-none [font-family:inherit] focus-ring-field"
        />
    )
}
