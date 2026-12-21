import {useEffect, useMemo, useState} from "react"

import clsx from "clsx"
import {useReducedMotion} from "motion/react"

export interface HeightCollapseProps {
    open: boolean
    /** A function is called only once the body has opened (see `lazy`). */
    children: React.ReactNode | (() => React.ReactNode)
    className?: string
    contentClassName?: string
    durationMs?: number
    animate?: boolean
    collapsedHeight?: number
    /**
     * Also fade opacity 0↔1 with the height. Use for docked chrome/notices where content appearing
     * sharply as the box unfolds looks abrupt; omit to keep the plain height-only collapse used by
     * the tool gutter, accordion sections, etc. Default false.
     */
    fade?: boolean
    /**
     * Also translate the content on the Y axis: it sits `slideY`px below its resting place while
     * closed and eases to 0 on open (and back on close) — a subtle slide for bottom-docked notices.
     * Pair with `fade` so the collapsing frames read cleanly. Default 0 (no translate).
     */
    slideY?: number
    /**
     * The dock motion (MOTION, docks spec): the height eases with `ease-out`, content that comes
     * fades in over `duration-fast` while the height grows, and content that goes fades out first,
     * then the height shrinks. Implies `fade`.
     */
    dock?: boolean
    /**
     * The transcript's folds (a run's steps, a step's details): they open like the dock, and close
     * at once on `ease-in-out`, the height and the fade together, so the click moves them now.
     * Implies `fade`.
     */
    fold?: boolean
    /**
     * Build the body on the first open, not before; it stays after, so closing still moves.
     * Use it for a body that costs work to build (a diff, a JSON view, a list of steps).
     */
    lazy?: boolean
    /** @deprecated No-op — a fully-closed body is always `inert` now (it is also `aria-hidden`). */
    inert?: boolean
}

/**
 * HeightCollapse
 *
 * CSS-native collapse that transitions `height` between pixel values and `auto` using
 * `interpolate-size: allow-keywords`. It moves on the theme's `duration-base` and `ease-in-out`
 * unless a caller passes `durationMs`; under reduced motion the new state shows at once (MOTION-02).
 * The single collapse primitive for chrome
 * that enters/leaves a column — accordion sections, the tool gutter, and (via `fade`/`slideY`) the
 * composer dock, queued messages, and the config-pane notices — so everything moves the same way.
 */
export function HeightCollapse({
    open,
    children,
    className,
    contentClassName,
    durationMs,
    animate: animateProp = true,
    collapsedHeight = 0,
    fade: fadeProp = false,
    slideY = 0,
    dock = false,
    fold = false,
    lazy = false,
    inert = false,
}: HeightCollapseProps) {
    const [everOpen, setEverOpen] = useState(open)
    if (open && !everOpen) setEverOpen(true)
    const built = !lazy || everOpen
    const fade = fadeProp || dock || fold
    const collapsedHeightPx = useMemo(() => `${Math.max(0, collapsedHeight)}px`, [collapsedHeight])

    const reducedMotion = useReducedMotion()
    const animate = animateProp && !reducedMotion
    // It clips only while shut or moving: an open body at rest shows a focus ring or a hover
    // fill that reaches its edge whole.
    const [moving, setMoving] = useState(false)
    const [wasOpen, setWasOpen] = useState(open)
    if (open !== wasOpen) {
        setWasOpen(open)
        setMoving(animate)
    }
    // A browser without `interpolate-size` jumps to `auto` and never ends a transition.
    useEffect(() => {
        if (!moving) return
        const done = window.setTimeout(() => setMoving(false), 1000)
        return () => window.clearTimeout(done)
    }, [moving])
    const easing =
        dock || (fold && open)
            ? "var(--ease-out, cubic-bezier(0.2, 0.8, 0.2, 1))"
            : "var(--ease-in-out, cubic-bezier(0.4, 0, 0.2, 1))"
    const duration = durationMs === undefined ? "var(--duration-base, 200ms)" : `${durationMs}ms`
    const fast = "var(--duration-fast, 120ms)"

    const outerStyle = useMemo(
        () =>
            ({
                height: open ? "auto" : collapsedHeightPx,
                opacity: fade ? (open ? 1 : 0) : undefined,
                interpolateSize: "allow-keywords",
                transitionProperty: animate ? (fade ? "height, opacity" : "height") : "none",
                // The dock fades content over duration-fast; going, the height waits for the fade.
                transitionDuration: animate
                    ? dock || fold
                        ? `${duration}, ${fast}`
                        : duration
                    : "0ms",
                transitionDelay: animate && dock && !open ? `${fast}, 0ms` : undefined,
                transitionTimingFunction: animate ? easing : "linear",
            }) as React.CSSProperties,
        [open, collapsedHeightPx, animate, fade, dock, fold, duration, fast, easing],
    )

    const innerStyle = useMemo<React.CSSProperties | undefined>(
        () =>
            slideY
                ? {
                      transform: open ? "translateY(0)" : `translateY(${slideY}px)`,
                      transitionProperty: animate ? "transform" : "none",
                      transitionDuration: animate ? duration : "0ms",
                      transitionTimingFunction: animate ? easing : "linear",
                  }
                : undefined,
        [slideY, open, animate, duration, easing],
    )

    // aria-hidden and inert move together — hiding a still-tabbable subtree is aria-hidden-focus.
    // A peek (collapsedHeight > 0) is visible, so it is neither. `inert` prop is now a no-op.
    void inert
    const isCollapsedShut = !open && collapsedHeight === 0

    return (
        <div
            data-slot="height-collapse"
            className={clsx((!open || moving) && "overflow-hidden", className)}
            style={outerStyle}
            onTransitionEnd={(event) => {
                if (event.target === event.currentTarget && event.propertyName === "height")
                    setMoving(false)
            }}
            aria-hidden={isCollapsedShut}
            inert={isCollapsedShut}
        >
            <div className={contentClassName} style={innerStyle}>
                {built ? (typeof children === "function" ? children() : children) : null}
            </div>
        </div>
    )
}

export default HeightCollapse
