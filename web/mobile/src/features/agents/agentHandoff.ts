/**
 * Does this create carry a first turn?
 *
 * Attachments alone count. The composer submits `""` on purpose once staged files have settled
 * (`SendButton`'s force-enabled send), so reading the text alone would drop a picture-only first
 * message on the floor and open the session with nothing to send.
 */
export const isSeededCreate = ({seed, partCount}: {seed: string; partCount: number}): boolean =>
    seed.length > 0 || partCount > 0

/** `?agent=` rides along because a session with no turns cannot name its agent from records. */
export const agentHandoffPath = ({
    base,
    appId,
    sessionId,
}: {
    /** `/w/:workspace/p/:project` */
    base: string
    appId: string
    sessionId: string
}): string => `${base}/sessions/${sessionId}?agent=${appId}`
