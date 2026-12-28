import {
    useEffect,
    useRef,
    useState,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from "react"

import {INLINE_REF, InlineRefLabel} from "@agenta/ui/composed"
import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"

const HOVER_OPEN_MS = 300
const HOVER_CLOSE_MS = 150

export const ResultPill = ({
    icon,
    text,
    label,
    onOpen,
    children,
}: {
    icon: ReactNode
    text: ReactNode
    /** The receipt's name for assistive tech ("Created Design Audit Greeter"). */
    label: string
    /** The primary action a mouse click runs (open the agent, the session). */
    onOpen?: () => void
    children: ReactNode
}) => {
    const [open, setOpen] = useState(false)
    // The pointer of the last press: a click with no mouse press behind it is a tap or a key.
    const pointer = useRef("")
    // Opened by a mouse hover: it takes no focus, and closes when the pointer leaves.
    const byHover = useRef(false)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const contentRef = useRef<HTMLDivElement>(null)
    useEffect(() => () => clearTimeout(timer.current), [])
    const later = (next: boolean, ms: number) => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
            if (next) byHover.current = true
            setOpen(next)
        }, ms)
    }
    const hoverIn = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return
        if (open) clearTimeout(timer.current)
        else later(true, HOVER_OPEN_MS)
    }
    const hoverOut = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return
        if (!open) return clearTimeout(timer.current)
        // Focus inside the receipt keeps it open.
        if (!byHover.current || contentRef.current?.contains(document.activeElement)) return
        later(false, HOVER_CLOSE_MS)
    }
    const onClick = (event: MouseEvent) => {
        const mouse = event.detail > 0 && pointer.current === "mouse"
        pointer.current = ""
        clearTimeout(timer.current)
        if (!mouse) {
            // A tap or a key: the trigger toggles the receipt and focus moves into it.
            byHover.current = false
            return
        }
        event.preventDefault()
        if (onOpen) {
            setOpen(false)
            onOpen()
            return
        }
        byHover.current = true
        setOpen(true)
    }
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                clearTimeout(timer.current)
                setOpen(next)
            }}
        >
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-testid="change-result-pill"
                    className={INLINE_REF}
                    onPointerDown={(event) => {
                        pointer.current = event.pointerType
                    }}
                    onPointerEnter={hoverIn}
                    onPointerLeave={hoverOut}
                    onClick={onClick}
                >
                    <InlineRefLabel icon={icon}>{text}</InlineRefLabel>
                </button>
            </PopoverTrigger>
            <PopoverContent
                ref={contentRef}
                aria-label={label}
                align="start"
                sideOffset={4}
                collisionPadding={12}
                className="w-[304px] max-w-(--radix-popover-content-available-width) overflow-hidden rounded-lg p-0 font-normal no-underline"
                onPointerEnter={hoverIn}
                onPointerLeave={hoverOut}
                onOpenAutoFocus={(event) => {
                    if (byHover.current) event.preventDefault()
                }}
                onCloseAutoFocus={(event) => {
                    if (byHover.current) event.preventDefault()
                }}
            >
                {children}
            </PopoverContent>
        </Popover>
    )
}
