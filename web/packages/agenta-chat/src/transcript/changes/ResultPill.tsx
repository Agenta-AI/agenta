import {
    useEffect,
    useRef,
    useState,
    type CSSProperties,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from "react"

import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"

/** A thing named in the answer as a chip: hover previews it; a tap or Enter opens the preview. */
export const MENTION_CHIP =
    "relative -top-px mx-0.5 inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-sm border-0 px-1.5 align-middle text-label focus-ring after:pointer-events-none after:absolute after:inset-0 after:rounded-sm after:content-[''] hover:after:bg-accent aria-expanded:after:bg-accent"

const HOVER_OPEN_MS = 300
const HOVER_CLOSE_MS = 150

export const ResultPill = ({
    icon,
    text,
    label,
    tint,
    onOpen,
    children,
}: {
    icon: ReactNode
    text: ReactNode
    /** The receipt's name for assistive tech ("Created Design Audit Greeter"). */
    label: string
    /** The agent's own colours: the chip takes its fill in place of the neutral one. */
    tint?: {className: string; style?: CSSProperties}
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
                    className={`${MENTION_CHIP} ${tint ? tint.className : "bg-secondary"}`}
                    style={tint?.style}
                    onPointerDown={(event) => {
                        pointer.current = event.pointerType
                    }}
                    onPointerEnter={hoverIn}
                    onPointerLeave={hoverOut}
                    onClick={onClick}
                >
                    <span className="flex shrink-0 text-muted-foreground">{icon}</span>
                    <span className="min-w-0 truncate text-foreground">{text}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent
                ref={contentRef}
                aria-label={label}
                align="start"
                sideOffset={4}
                collisionPadding={12}
                className="w-[304px] max-w-(--radix-popover-content-available-width) overflow-hidden rounded-lg p-0"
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
