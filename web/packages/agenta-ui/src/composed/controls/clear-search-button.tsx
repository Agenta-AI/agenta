import type {MouseEvent} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"

import {Button} from "../../primitives/button"

const FIELD =
    ':is([data-slot="input-affix"] input, [data-slot="command-input"], input[type="search"]):not(:disabled)'

/** The search field nearest to `from`: in its list, else in its view, else on its page. */
const fieldNear = (from: Element) => {
    for (let box = from.parentElement; box; box = box.parentElement) {
        const field = box.querySelector<HTMLElement>(FIELD)
        if (field) return field
    }
    return null
}

/** "Clear search" of a search that found nothing. It leaves with its text, so the field gets the focus. */
export function ClearSearchButton({
    onClear,
    variant = "outline",
    size = "sm",
}: {
    onClear: () => void
    /** "ghost": in a line, with the short word "Clear". */
    variant?: "outline" | "secondary" | "ghost"
    size?: "sm" | "default"
}) {
    const t = useT(commonCatalog)
    const clear = ({currentTarget}: MouseEvent<HTMLElement>) => {
        fieldNear(currentTarget)?.focus()
        onClear()
    }
    return (
        <Button variant={variant} size={size} onClick={clear}>
            {t(variant === "ghost" ? "common.clear" : "common.clearSearch")}
        </Button>
    )
}
