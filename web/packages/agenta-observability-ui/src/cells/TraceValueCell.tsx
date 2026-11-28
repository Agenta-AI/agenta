import {memo, useMemo} from "react"

import {sanitizeDataWithBlobUrls} from "@agenta/shared/utils"
import {extractChatMessages, ValueCell} from "@agenta/ui/cell-renderers"
import type {TableDensity} from "@agenta/ui/table"

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** Up to two wrappers of one key each ({prompt: ...}, {inputs: {messages: ...}}) come off. */
const unwrapOneKey = (value: unknown): unknown => {
    let current = value
    for (let depth = 0; depth < 2; depth += 1) {
        if (!isRecord(current)) break
        const keys = Object.keys(current)
        if (keys.length !== 1) break
        current = current[keys[0]]
    }
    return current
}

/** The value the cell draws: the chat messages when there are some, else the unwrapped value. */
export const traceCellValue = (value: unknown, side: "input" | "output"): unknown => {
    const messages = extractChatMessages(value, {prefer: side})
    if (messages && messages.length > 0) return messages.length === 1 ? messages[0] : messages
    return unwrapOneKey(value)
}

/**
 * An Inputs or Outputs cell of the traces table: the value drawn by its shape, never taller than
 * the row. An error shows the Error badge and the exception message.
 */
export const TraceValueCell = memo(function TraceValueCell({
    value,
    side,
    density,
    lines,
    errorText,
}: {
    value: unknown
    side: "input" | "output"
    density: TableDensity
    lines: 1 | 3
    errorText?: string | null
}) {
    const shown = useMemo(
        () => (errorText ? null : traceCellValue(sanitizeDataWithBlobUrls(value).data, side)),
        [value, side, errorText],
    )
    if (errorText) {
        return (
            <ValueCell
                value={null}
                state="error"
                errorText={errorText}
                density={density}
                lines={lines}
            />
        )
    }
    return <ValueCell value={shown} density={density} lines={lines} />
})

export default TraceValueCell
