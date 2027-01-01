import {type KeyboardEvent, useEffect, useId, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {cn, Input} from "@agenta/ui/ui"

export interface DriveNameFieldProps {
    initial: string
    /** Why the name cannot be used, or null. */
    problemOf: (name: string) => string | null
    /** Resolves true once the name landed; false keeps the field open. */
    onCommit: (name: string) => Promise<boolean>
    onCancel: () => void
}

/** The one name field: in a row, on a tile and in the title. Enter or a click away saves, Esc cancels. */
export function DriveNameField({
    initial,
    problemOf,
    onCommit,
    onCancel,
    place,
}: DriveNameFieldProps & {place: "row" | "tile" | "title"}) {
    const t = useT(driveBrowserCatalog)
    // The first one stays: a listing that refreshes under the field can suggest another.
    const [start] = useState(initial)
    const [value, setValue] = useState(start)
    const [saving, setSaving] = useState(false)
    const input = useRef<HTMLInputElement>(null)
    const problemId = useId()
    // Blur after Escape or Enter must not save a second time.
    const done = useRef(false)
    const problem = value.trim() === "" || value === start ? null : problemOf(value.trim())

    useEffect(() => {
        const field = input.current
        if (!field) return
        field.focus()
        const dot = start.lastIndexOf(".")
        field.setSelectionRange(0, dot > 0 ? dot : start.length)
    }, [start])

    const cancel = () => {
        done.current = true
        onCancel()
    }
    const commit = async (from: "enter" | "blur") => {
        if (done.current || saving) return
        const name = value.trim()
        if (!name) return cancel()
        // Also for the first name: the folder can have one like it by now.
        if (problemOf(name)) return
        setSaving(true)
        const landed = await onCommit(name)
        if (landed) done.current = true
        else {
            setSaving(false)
            // A click away has given the focus to something else.
            if (from === "enter") requestAnimationFrame(() => input.current?.focus())
        }
    }
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        // The list's and the pane's keys stop at the field.
        event.stopPropagation()
        if (event.key === "Enter") {
            event.preventDefault()
            void commit("enter")
        } else if (event.key === "Escape") {
            event.preventDefault()
            cancel()
        }
    }
    const tile = place === "tile"
    return (
        <span
            className={cn("relative flex min-w-0", tile ? "flex-col items-center" : "flex-1")}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
        >
            <Input
                ref={input}
                value={value}
                disabled={saving}
                aria-label={t("entityUi.driveBrowser.name")}
                aria-invalid={Boolean(problem)}
                aria-describedby={problem ? problemId : undefined}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={onKeyDown}
                // Once the click has its focus: a field that goes away during a blur takes it back.
                onBlur={() => setTimeout(() => void commit("blur"))}
                className={cn(
                    // 24px in a thin pane too: its rows are 30px. A phone is read only.
                    "h-control-xs !min-h-0 rounded-md bg-background px-2 py-0 !text-label font-normal",
                    tile && "min-w-full max-w-45 text-center [field-sizing:content]",
                    place === "title" && "max-w-80",
                )}
            />
            {problem ? (
                <span
                    id={problemId}
                    role="alert"
                    className={cn(
                        "text-meta",
                        tile
                            ? "mt-1 max-w-24 text-center text-destructive"
                            : "absolute left-0 top-full z-20 mt-1.5 whitespace-nowrap rounded-sm bg-foreground px-2 py-1 text-background",
                    )}
                >
                    {problem}
                </span>
            ) : null}
        </span>
    )
}
