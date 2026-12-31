/**
 * How the transcript moves to a new position. A glide longer than a screen or two is slow and
 * shows nothing the reader can follow, so a long move lands one screen short at once and glides
 * the last screen: it reads as smooth however far the end is.
 */
/** A move up to this many screens glides the whole way. */
const GLIDE_MAX_VIEWPORTS = 2

export const glidePlan = ({
    from,
    to,
    viewport,
    smooth,
}: {
    from: number
    to: number
    viewport: number
    smooth: boolean
}): {land: number | null; glide: number | null} => {
    const distance = Math.abs(to - from)
    if (!smooth || distance <= 1) return {land: to, glide: null}
    if (distance <= viewport * GLIDE_MAX_VIEWPORTS) return {land: null, glide: to}
    return {land: to > from ? to - viewport : to + viewport, glide: to}
}
