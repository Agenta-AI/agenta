import type {Transition} from "motion/react"

/** A short fade for chrome that leaves: a spring's long tail would hold its space after it is gone. */
export const SESSION_EXIT_FADE: Transition = {duration: 0.16, ease: "easeOut"}
