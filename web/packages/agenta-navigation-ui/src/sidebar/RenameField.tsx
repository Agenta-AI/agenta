import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"

/** The name as a field in its row. Enter or a click elsewhere saves; Escape and "" change nothing. */
export const RenameField = ({
    name,
    onSave,
    onDone,
}: {
    name: string
    onSave: (name: string) => Promise<boolean>
    onDone: () => void
}) => {
    const t = useT(sidebarCatalog)
    const [draft, setDraft] = useState(name)
    const field = useRef<HTMLInputElement>(null)
    const ended = useRef(false)

    // After the menu has given its focus back, or the field would lose it at once.
    useEffect(() => {
        const frame = requestAnimationFrame(() => field.current?.select())
        return () => cancelAnimationFrame(frame)
    }, [])

    const end = (save: boolean) => {
        // Enter ends the edit and then blurs the field: one of the two counts.
        if (ended.current) return
        ended.current = true
        const next = draft.trim()
        if (save && next && next !== name) void onSave(next)
        onDone()
    }

    return (
        <input
            ref={field}
            autoFocus
            value={draft}
            aria-label={t("sidebar.sessionName")}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => end(true)}
            onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== "Escape") return
                event.preventDefault()
                event.stopPropagation()
                end(event.key === "Enter")
            }}
            className="ag-sb-rename box-border w-full rounded-sm border border-solid border-ring bg-background px-1.5 text-body text-foreground outline-none [font-family:inherit] focus-ring-field"
        />
    )
}
