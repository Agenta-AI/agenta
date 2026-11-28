import {memo, useMemo, type ReactNode} from "react"

import {isPlainObject, sanitizeDataWithBlobUrls} from "@agenta/shared/utils"
import {
    CellContentPopover,
    extractChatMessages,
    normalizeValue,
    SmartCellContent,
    ValueCell,
} from "@agenta/ui/cell-renderers"
import type {TableDensity} from "@agenta/ui/table"

/** Up to two wrappers of one key each ({prompt: ...}, {inputs: {messages: ...}}) come off. */
const unwrapOneKey = (value: unknown): unknown => {
    let current = value
    for (let depth = 0; depth < 2; depth += 1) {
        if (!isPlainObject(current)) break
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

/** The whole value beside the cell on hover, with Copy, as the old Inputs and Outputs cells had. */
const FullValuePopover = ({
    value,
    side,
    children,
}: {
    value: unknown
    side: "input" | "output"
    children: ReactNode
}) => (
    <CellContentPopover
        anchorClassName="flex h-full min-w-0 flex-1 items-center"
        copyText={normalizeValue(value)}
        fullContent={
            <SmartCellContent
                value={value}
                showPopover={false}
                maxLines={FULL_VALUE_LINES}
                chatPreference={side}
            />
        }
    >
        {children}
    </CellContentPopover>
)
const FULL_VALUE_LINES = 200

/**
 * An Inputs or Outputs cell of the traces table: the value drawn by its shape, never taller than
 * the row. An error shows the Error badge and the exception message. A hover shows the whole
 * value.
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
    const sanitized = useMemo(
        () => (errorText ? null : sanitizeDataWithBlobUrls(value).data),
        [value, errorText],
    )
    const shown = useMemo(
        () => (errorText ? null : traceCellValue(sanitized, side)),
        [sanitized, side, errorText],
    )
    if (errorText) {
        return (
            <FullValuePopover value={errorText} side={side}>
                <ValueCell
                    value={null}
                    state="error"
                    errorText={errorText}
                    density={density}
                    lines={lines}
                />
            </FullValuePopover>
        )
    }
    if (sanitized === null || sanitized === undefined || sanitized === "") {
        return <ValueCell value={shown} density={density} lines={lines} />
    }
    return (
        <FullValuePopover value={sanitized} side={side}>
            <ValueCell value={shown} density={density} lines={lines} />
        </FullValuePopover>
    )
})

export default TraceValueCell
