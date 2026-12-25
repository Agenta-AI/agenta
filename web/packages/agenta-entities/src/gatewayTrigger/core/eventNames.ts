const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)

/** "GITHUB_STAR_ADDED_EVENT" → the app and the event's own words; "EVENT" at the end adds nothing. */
export const eventWords = (
    eventKey: string | null | undefined,
): {app: string; words: string} | null => {
    const parts = (eventKey ?? "")
        .trim()
        .split(/[_\s./-]+/)
        .filter(Boolean)
        .map((part) => part.toLowerCase())
    if (parts.length > 1 && parts[parts.length - 1] === "event") parts.pop()
    const [app, ...rest] = parts
    return app ? {app: capitalize(app), words: rest.join(" ")} : null
}

/** "GITHUB_STAR_ADDED_EVENT" → "Star added", for a place that already names the app. */
export const eventName = (eventKey: string | null | undefined): string => {
    const event = eventWords(eventKey)
    return event ? capitalize(event.words || event.app) : ""
}
