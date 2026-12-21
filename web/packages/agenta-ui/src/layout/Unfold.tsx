import type {CSSProperties, KeyboardEventHandler, MouseEventHandler, ReactNode, Ref} from "react"

import {AnimatePresence, motion, useReducedMotion} from "motion/react"

// MICRO-02: in on `duration-base` and `ease-out`, out on `duration-fast` and `ease-in-out`.
const FOLDED = {opacity: 0, scaleY: 0.8}
const IN = {duration: 0.2, ease: [0.2, 0.8, 0.2, 1] as const}
const OUT = {duration: 0.12, ease: [0.4, 0, 0.2, 1] as const}

/** Keeps an `Unfold` mounted while it folds back. */
export const UnfoldPresence = ({children}: {children: ReactNode}) => (
    <AnimatePresence>{children}</AnimatePresence>
)

export interface UnfoldProps {
    ref?: Ref<HTMLDivElement>
    /** The edge it opens from: the side of what it belongs to. */
    from: "top" | "bottom"
    className?: string
    style?: CSSProperties
    role?: string
    "data-quote-ignore"?: "true"
    "aria-label"?: string
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>
    onMouseDown?: MouseEventHandler<HTMLDivElement>
    children: ReactNode
}

/** A floating box that unfolds from the text it belongs to, and folds back there. */
export const Unfold = ({from, style, children, ...props}: UnfoldProps) => {
    const reduced = useReducedMotion()
    return (
        <motion.div
            initial={reduced ? false : FOLDED}
            animate={{opacity: 1, scaleY: 1, transition: IN}}
            exit={reduced ? undefined : {...FOLDED, transition: OUT}}
            style={{...style, transformOrigin: from}}
            {...props}
        >
            {children}
        </motion.div>
    )
}
