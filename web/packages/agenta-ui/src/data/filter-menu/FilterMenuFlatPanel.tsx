import {useEffect, useRef, type KeyboardEvent} from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"

import {cn} from "../../foundation/utils/cn"

import {FilterMenuOptionList} from "./FilterMenuOptionList"
import {ResetRow} from "./FilterMenuPanel"
import {selectedValues} from "./FilterMenuRow"
import type {FilterMenuSection} from "./types"

/** Every option of every section in one menu, under the section's name. For a few short sections. */
export const FilterMenuFlatPanel = ({
    sections,
    onReset,
    resetDisabled,
    fluid = false,
    className,
}: {
    sections: readonly FilterMenuSection[]
    onReset?: () => void
    resetDisabled?: boolean
    /** Fills a phone's bottom sheet. */
    fluid?: boolean
    className?: string
}) => {
    const t = useT(uiControlsCatalog)
    const ref = useRef<HTMLDivElement>(null)
    // A frame late: the popover still finds its place, and a focus inside it is lost.
    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            if (!fluid) ref.current?.querySelector("button")?.focus({preventScroll: true})
        })
        return () => cancelAnimationFrame(frame)
    }, [])
    // The arrows walk the whole menu, not one section.
    const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        event.stopPropagation()
        const rows = [
            ...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []),
        ]
        const at = rows.findIndex((row) => row === document.activeElement)
        const step = event.key === "ArrowDown" ? 1 : -1
        rows[(at + step + rows.length) % rows.length]?.focus()
    }
    return (
        <div
            ref={ref}
            onKeyDownCapture={onKeyDownCapture}
            className={cn(
                "flex flex-col",
                fluid
                    ? "w-full [&_button]:min-h-11"
                    : "max-h-[var(--radix-popover-content-available-height)] w-popover-sm overflow-y-auto",
                className,
            )}
        >
            {sections.map((section) => (
                <div
                    key={section.key}
                    className="flex flex-col p-1 [&+&]:border-0 [&+&]:border-t [&+&]:border-solid [&+&]:border-border"
                >
                    <div
                        aria-hidden
                        className="truncate px-2 py-1 text-meta font-medium text-muted-foreground"
                    >
                        {section.label}
                    </div>
                    <FilterMenuOptionList
                        label={section.label}
                        options={section.options.map(({icon: _icon, ...option}) => option)}
                        selected={selectedValues(section)}
                        multi={section.multi}
                        autoFocus={false}
                        onSelect={section.onChange}
                    />
                </div>
            ))}
            {onReset ? (
                <ResetRow
                    label={t("ui.controls.reset")}
                    onReset={onReset}
                    disabled={resetDisabled}
                />
            ) : null}
        </div>
    )
}
