import {memo, useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {createT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Copy} from "@phosphor-icons/react"

import {message} from "../../composed/feedback/appMessageContext"
import {Button} from "../../primitives/button"
import {Popover, PopoverAnchor, PopoverArrow, PopoverContent} from "../../primitives/popover"

const tNow = createT(commonCatalog)

/** Radix Popover has no hover trigger; reproduce antd's enter/leave delays. */
function useHoverOpen(enterDelay: number, leaveDelay: number) {
    const [open, setOpen] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

    const clear = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    useEffect(() => clear, [])

    return {
        open,
        setOpen,
        onMouseEnter: () => {
            clear()
            timer.current = setTimeout(() => setOpen(true), enterDelay)
        },
        onMouseLeave: () => {
            clear()
            timer.current = setTimeout(() => setOpen(false), leaveDelay)
        },
        // A row click opens a drawer; the preview must not stay over it.
        onPointerDown: () => {
            clear()
            setOpen(false)
        },
    }
}

interface PopoverContentProps {
    children: ReactNode
    onCopy?: () => void
}

/**
 * Popover content wrapper with copy button
 */
const PopoverContentWrapper = memo(({children, onCopy}: PopoverContentProps) => {
    return (
        <div className="flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
            {onCopy && (
                <div className="flex justify-end">
                    <Button variant="ghost" size="sm" onClick={onCopy}>
                        {<Copy size={14} />}
                        {tNow("common.copy")}
                    </Button>
                </div>
            )}
            <div className="max-h-[350px] overflow-auto">{children}</div>
        </div>
    )
})
PopoverContentWrapper.displayName = "PopoverContentWrapper"

interface CellContentPopoverProps {
    /** The cell content to wrap */
    children: ReactNode
    /** Full content to show in popover */
    fullContent: ReactNode
    /** Raw text for copy functionality */
    copyText?: string
    /** Disable popover */
    disabled?: boolean
    /** Max width of popover */
    maxWidth?: number
    /** Show copy button */
    showCopy?: boolean
    /** Classes of the hover box around the cell content. */
    anchorClassName?: string
}

/**
 * Wraps table cell content with a hover popover that shows the full content beside the cell.
 * Used to preview truncated cell content without opening the focus drawer.
 *
 * Features:
 * - Hover trigger with delay to prevent accidental opens
 * - Copy button for easy content copying
 * - Destroy on hidden for performance
 */
const CellContentPopover = memo(
    ({
        children,
        fullContent,
        copyText,
        disabled,
        maxWidth = 500,
        showCopy = true,
        anchorClassName = "self-start h-fit",
    }: CellContentPopoverProps) => {
        const handleCopy = useCallback(() => {
            if (copyText) {
                navigator.clipboard.writeText(copyText)
                message.success(tNow("common.copiedToClipboard"))
            }
        }, [copyText])

        // antd mouseEnterDelay 0.5s / mouseLeaveDelay 0.2s.
        const hover = useHoverOpen(500, 200)

        if (disabled) {
            return <>{children}</>
        }

        return (
            <Popover open={hover.open} onOpenChange={hover.setOpen}>
                {/* Anchor (not Trigger): the cell keeps its own click semantics. */}
                <PopoverAnchor asChild>
                    {/* self-start/h-fit: the row is a flex container, so this div would otherwise
                        stretch to the full (often oversized) row height, throwing off both the
                        anchor's bounds and the "close to the item" top-centered positioning. */}
                    <div
                        className={anchorClassName}
                        onMouseEnter={hover.onMouseEnter}
                        onMouseLeave={hover.onMouseLeave}
                        onPointerDown={hover.onPointerDown}
                    >
                        {children}
                    </div>
                </PopoverAnchor>
                <PopoverContent
                    // Beside the cell, not over the rows above it; flips left at the edge.
                    side="right"
                    align="start"
                    sideOffset={4}
                    className="p-3"
                    onMouseEnter={hover.onMouseEnter}
                    onMouseLeave={hover.onMouseLeave}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    style={{maxWidth, maxHeight: 400}}
                >
                    <PopoverContentWrapper onCopy={showCopy && copyText ? handleCopy : undefined}>
                        {fullContent}
                    </PopoverContentWrapper>
                    <PopoverArrow />
                </PopoverContent>
            </Popover>
        )
    },
)
CellContentPopover.displayName = "CellContentPopover"

export default CellContentPopover
