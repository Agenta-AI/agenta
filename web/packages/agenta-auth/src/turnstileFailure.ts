/**
 * What a Turnstile problem means for the person, and when the widget gives up.
 *
 * The widget reports a client error code for most problems and tries again by itself. One
 * error is therefore not a failure: the check fails for the person only when the code says a
 * new try cannot help, or when the tries are used up. The code families are Cloudflare's:
 * https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
 */

/** The cause as the person can act on it. Each kind has its own text. */
export type SecurityCheckFailureKind =
    /** The check ran and did not accept this browser. */
    | "rejected"
    /** The script or the frame of the check did not load. */
    | "notLoaded"
    /** The clock of the device is wrong. */
    | "clock"
    /** The check waited too long for the challenge or for the person. */
    | "timeout"
    /** The check is set up wrongly on our side. */
    | "unavailable"

export interface SecurityCheckFailure {
    kind: SecurityCheckFailureKind
    /** Cloudflare's client error code, when the widget gave one. */
    code: string | null
}

export interface SecurityCheckError extends SecurityCheckFailure {
    /** False when a new try of the same widget cannot pass. */
    retryable: boolean
}

/** The widget reports this many errors in a row before the check fails for the person. */
export const SECURITY_CHECK_MAX_ERRORS = 3

/**
 * After the first error, the tries get this long to pass. The widget waits about 43 seconds
 * for a frame that does not answer before it reports an error and loads the frame again, so
 * a shorter time ends the check just before that second try can pass.
 */
export const SECURITY_CHECK_RETRY_WINDOW_MS = 50_000

/** A script that did not load is loaded again one time, after this delay. */
export const SECURITY_CHECK_SCRIPT_RETRY_MS = 1_500

// Wrong or disabled site key, or a domain the key does not allow.
const UNAVAILABLE_CODES = new Set(["110100", "110110", "110200", "400020", "400021", "400070"])
const CLOCK_CODE = "200100"
const FRAME_LOAD_CODE = "200500"
// The challenge (11060x), or the person's answer to it (11062x), took too long.
const TIMEOUT_CODE = /^1106[02]\d$/

const toCode = (value: unknown): string | null => {
    if (typeof value !== "string" && typeof value !== "number") return null
    const code = String(value).trim()
    return /^\d{1,12}$/.test(code) ? code : null
}

/** Reads the value the widget hands to its error callback. */
export const classifyTurnstileError = (value: unknown): SecurityCheckError => {
    const code = toCode(value)
    if (code && UNAVAILABLE_CODES.has(code)) return {kind: "unavailable", code, retryable: false}
    if (code === CLOCK_CODE) return {kind: "clock", code, retryable: false}
    if (code === FRAME_LOAD_CODE) return {kind: "notLoaded", code, retryable: true}
    if (code && TIMEOUT_CODE.test(code)) return {kind: "timeout", code, retryable: true}
    return {kind: "rejected", code, retryable: true}
}

/** The errors of one run of the widget, from its render to a token or a failure. */
export interface SecurityCheckRun {
    errors: number
    firstErrorAt: number | null
    last: SecurityCheckFailure | null
}

export const newSecurityCheckRun = (): SecurityCheckRun => ({
    errors: 0,
    firstErrorAt: null,
    last: null,
})

/**
 * Counts one error. Returns the failure to show when the run is over, or null while the
 * widget may still pass on a later try.
 */
export const recordSecurityCheckError = (
    run: SecurityCheckRun,
    value: unknown,
    now: number,
): SecurityCheckFailure | null => {
    const {retryable, ...failure} = classifyTurnstileError(value)
    run.errors += 1
    run.firstErrorAt ??= now
    run.last = failure
    const outOfTries = run.errors >= SECURITY_CHECK_MAX_ERRORS
    const outOfTime = now - run.firstErrorAt >= SECURITY_CHECK_RETRY_WINDOW_MS
    return !retryable || outOfTries || outOfTime ? failure : null
}
