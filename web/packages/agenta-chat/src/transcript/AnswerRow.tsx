import type {ComponentProps} from "react"

import {cn, MENU_ITEM} from "@agenta/ui/ui"

/** A row to press under an answer, over the whole row width as the composer menu rows (ROW-HOVER). */
export const AnswerRow = (props: Omit<ComponentProps<"button">, "type" | "className">) => (
    <button {...props} type="button" className={cn(MENU_ITEM, "focus-ring text-left")} />
)
