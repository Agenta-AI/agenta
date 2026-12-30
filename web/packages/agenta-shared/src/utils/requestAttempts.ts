/**
 * Spread into a Fern call's request options to send it once. The transport repeats a failed call
 * up to three times by default: a write would run again, and a read already has its query's retry.
 */
export const SINGLE_ATTEMPT = {maxRetries: 0} as const
