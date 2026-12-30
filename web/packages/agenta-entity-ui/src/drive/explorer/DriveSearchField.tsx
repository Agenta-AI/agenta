import {type KeyboardEvent, type Ref} from "react"

import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {InputAffix} from "@agenta/ui/composed"
import {MagnifyingGlassIcon} from "@agenta/ui/icons"

/** The volume's search. Esc clears it, a second Esc leaves; Down goes into the results. */
export function DriveSearchField({
    ref,
    value,
    onChange,
    onLeave,
    onEnterResults,
    disabled,
    autoFocus,
    className,
}: {
    ref?: Ref<HTMLInputElement>
    value: string
    onChange: (value: string) => void
    onLeave: () => void
    onEnterResults: () => void
    disabled?: boolean
    autoFocus?: boolean
    /** Its width. */
    className: string
}) {
    const t = useT(driveBrowserCatalog)
    const label = t("entityUi.driveBrowser.searchFiles")
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
            if (value) onChange("")
            else onLeave()
        } else if (event.key === "ArrowDown") onEnterResults()
        else return
        event.preventDefault()
        event.stopPropagation()
    }
    return (
        <InputAffix
            ref={ref}
            size="compact-search"
            value={value}
            onValueChange={onChange}
            onKeyDown={onKeyDown}
            disabled={disabled}
            autoFocus={autoFocus}
            enterKeyHint="search"
            aria-label={label}
            placeholder={label}
            prefix={<MagnifyingGlassIcon aria-hidden className="size-4 text-foreground" />}
            className={className}
        />
    )
}
