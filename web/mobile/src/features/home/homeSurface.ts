/**
 * Whether Home can be drawn yet, or we are still waiting to know what is in the project.
 *
 * Home is the surface for every project, empty or not. Two rules:
 *
 * - **An error is not evidence of emptiness.** A failed fetch must never be read as "no agents",
 *   so it falls through to Home, which is the retryable surface.
 * - **An empty list that is still resolving is not an empty project.** Opening on templates and
 *   then swapping to a roster is a flash on arrival, so hold instead.
 *
 * A cached non-empty list short-circuits the hold, so a returning user never waits behind a
 * skeleton for a question that is already answered.
 */
type HomeSurface = "loading" | "home"

export interface HomeSurfaceInput {
    agentCount: number
    isPending: boolean
    isError: boolean
}

export const resolveHomeSurface = ({
    agentCount,
    isPending,
    isError,
}: HomeSurfaceInput): HomeSurface => {
    if (isError) return "home"
    if (agentCount > 0) return "home"
    return isPending ? "loading" : "home"
}
