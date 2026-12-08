import type {Transition} from "motion/react"

/** The slice-wide spring for chrome enter/leave — one physical feel across every surface. */
export const SESSION_SPRING: Transition = {type: "spring", visualDuration: 0.28, bounce: 0}

/** A short fade for chrome that leaves: a spring's long tail would hold its space after it is gone. */
export const SESSION_EXIT_FADE: Transition = {duration: 0.16, ease: "easeOut"}
