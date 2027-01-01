/**
 * The file editors' draft model (pure). Dirty = the editor emitted text that differs from the
 * baseline; the first emission after a seed is the baseline when it is only the seed normalised
 * (the code editor drops a trailing newline on hydration), else an edit.
 */
export interface DriveDraft {
    /** The saved text the draft was seeded from. */
    seed: string
    /** What edits compare against; null until the editor has emitted. */
    baseline: string | null
    value: string
    /**
     * The text the editor was given. A save keeps it, so saved text never lands on newer typing.
     * `round` tells the same text given again from the first time.
     */
    given: {text: string; round: number}
}

/** `draft`: the one this text replaces. */
export const seedDriveDraft = (text: string, draft: DriveDraft | null = null): DriveDraft => ({
    seed: text,
    baseline: null,
    value: text,
    given: {text, round: (draft?.given.round ?? 0) + (draft?.given.text === text ? 1 : 0)},
})

const stripTrailingNewlines = (text: string) => {
    let end = text.length
    while (end > 0 && text[end - 1] === "\n") end--
    return text.slice(0, end)
}

/**
 * The editor emitted text. `edit: false` marks text the editor produced on its own (a rich view
 * re-serialising the file): it moves a clean baseline instead of making the draft dirty, so
 * opening a file never writes it.
 */
export const applyDriveDraftChange = (draft: DriveDraft, text: string, edit = true): DriveDraft => {
    if (!edit && !isDriveDraftDirty(draft)) return {...draft, baseline: text, value: text}
    if (draft.baseline === null) {
        // A hydration echo (the seed, normalised) is the baseline, not an edit.
        const echo = stripTrailingNewlines(text) === stripTrailingNewlines(draft.seed)
        return {...draft, baseline: echo ? text : draft.seed, value: text}
    }
    if (draft.value === text) return draft
    return {...draft, value: text}
}

export const isDriveDraftDirty = (draft: DriveDraft | null | undefined): boolean =>
    draft != null && draft.baseline !== null && draft.value !== draft.baseline

/** The file has new text: a draft with no edits takes it, edits stay. */
export const receiveDriveText = (draft: DriveDraft | null, text: string): DriveDraft =>
    draft === null || (draft.seed !== text && !isDriveDraftDirty(draft))
        ? seedDriveDraft(text, draft)
        : draft

/** Someone else changed the file under edits that are not saved yet. */
export const isDriveDraftConflict = (draft: DriveDraft | null, text: string): boolean =>
    draft !== null && isDriveDraftDirty(draft) && draft.seed !== text && draft.value !== text

/** The value, with the saved file's trailing newline restored if the editor dropped it. */
export const driveDraftTextToSave = (draft: DriveDraft): string =>
    draft.seed.endsWith("\n") && !draft.value.endsWith("\n") ? `${draft.value}\n` : draft.value

/** After a save: `saved` becomes seed + baseline; keystrokes typed mid-write stay dirty. */
export const commitDriveDraft = (draft: DriveDraft, saved: string): DriveDraft => ({
    ...draft,
    seed: saved,
    baseline:
        stripTrailingNewlines(draft.value) === stripTrailingNewlines(saved) ? draft.value : saved,
})
