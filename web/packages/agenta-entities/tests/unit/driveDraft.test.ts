import {describe, expect, it} from "vitest"

import {
    applyDriveDraftChange,
    commitDriveDraft,
    driveDraftTextToSave,
    isDriveDraftConflict,
    isDriveDraftDirty,
    receiveDriveText,
    seedDriveDraft,
} from "../../src/drive/driveDraft"

describe("driveDraft", () => {
    it("is clean on open, whatever the editor would normalise", () => {
        const d = seedDriveDraft("# Title\n\n- a\n")
        expect(isDriveDraftDirty(d)).toBe(false)
    })

    it("the first emission that differs from the seed is dirty", () => {
        const d = applyDriveDraftChange(seedDriveDraft("hello"), "hello world")
        expect(isDriveDraftDirty(d)).toBe(true)
        expect(d.value).toBe("hello world")
    })

    // The code editor drops the trailing newline and echoes the text back on hydration.
    it("a hydration echo (seed minus trailing newlines) is the baseline, not an edit", () => {
        const d = applyDriveDraftChange(seedDriveDraft("a\nb\n"), "a\nb")
        expect(isDriveDraftDirty(d)).toBe(false)
        expect(applyDriveDraftChange(d, "a\nbc").value).toBe("a\nbc")
        expect(isDriveDraftDirty(applyDriveDraftChange(d, "a\nbc"))).toBe(true)
    })

    it("typing back to the saved text is clean again", () => {
        let d = applyDriveDraftChange(seedDriveDraft("hello"), "hello!")
        d = applyDriveDraftChange(d, "hello")
        expect(isDriveDraftDirty(d)).toBe(false)
    })

    it("an unchanged emission returns the same draft", () => {
        const d = applyDriveDraftChange(seedDriveDraft("x"), "y")
        expect(applyDriveDraftChange(d, "y")).toBe(d)
    })

    it("saving keeps the file's trailing newline the editor dropped", () => {
        const d = applyDriveDraftChange(seedDriveDraft("a\n"), "ab")
        expect(driveDraftTextToSave(d)).toBe("ab\n")
        expect(driveDraftTextToSave(applyDriveDraftChange(seedDriveDraft("a"), "ab"))).toBe("ab")
    })

    it("commit re-seeds from the saved text and keeps keystrokes typed meanwhile", () => {
        const edited = applyDriveDraftChange(seedDriveDraft("v1\n"), "v2")
        const committed = commitDriveDraft(edited, "v2\n")
        expect(committed.seed).toBe("v2\n")
        expect(isDriveDraftDirty(committed)).toBe(false)
        const typedMeanwhile = commitDriveDraft(applyDriveDraftChange(edited, "v2x"), "v2\n")
        expect(typedMeanwhile.value).toBe("v2x")
        expect(isDriveDraftDirty(typedMeanwhile)).toBe(true)
    })

    // Opening CLAUDE.md in the rich view wrote the file back with no edit.
    it("text the editor produces on its own never makes the draft dirty", () => {
        const opened = applyDriveDraftChange(
            seedDriveDraft("Line one\nline two\n"),
            "Line one\n\nline two",
            false,
        )
        expect(isDriveDraftDirty(opened)).toBe(false)
        expect(opened.value).toBe("Line one\n\nline two")
        const echoedThenReserialised = applyDriveDraftChange(
            applyDriveDraftChange(seedDriveDraft("a\nb\n"), "a\nb"),
            "a\n\nb",
            false,
        )
        expect(isDriveDraftDirty(echoedThenReserialised)).toBe(false)
    })

    it("an edit after the editor's own output is dirty against that output", () => {
        const opened = applyDriveDraftChange(seedDriveDraft("a\nb\n"), "a\n\nb", false)
        const edited = applyDriveDraftChange(opened, "a\n\nbc")
        expect(isDriveDraftDirty(edited)).toBe(true)
        expect(edited.value).toBe("a\n\nbc")
    })

    it("editor output during an unsaved edit keeps the draft dirty", () => {
        const edited = applyDriveDraftChange(seedDriveDraft("a"), "ab")
        expect(isDriveDraftDirty(applyDriveDraftChange(edited, "ab\n", false))).toBe(true)
    })
})

describe("new text for an open file", () => {
    it("starts a draft, and a draft with no edits takes the new text", () => {
        expect(receiveDriveText(null, "v1").value).toBe("v1")
        const received = receiveDriveText(seedDriveDraft("v1"), "v2")
        expect(received.value).toBe("v2")
        expect(isDriveDraftDirty(received)).toBe(false)
    })

    it("never replaces unsaved edits", () => {
        const edited = applyDriveDraftChange(seedDriveDraft("v1"), "mine")
        expect(receiveDriveText(edited, "theirs")).toBe(edited)
    })

    it("the text it was opened with changes nothing", () => {
        const opened = applyDriveDraftChange(seedDriveDraft("a\n"), "a")
        expect(receiveDriveText(opened, "a\n")).toBe(opened)
    })

    it("is a conflict only under unsaved edits that differ from it", () => {
        const edited = applyDriveDraftChange(seedDriveDraft("v1"), "mine")
        expect(isDriveDraftConflict(edited, "theirs")).toBe(true)
        expect(isDriveDraftConflict(edited, "v1")).toBe(false)
        expect(isDriveDraftConflict(edited, "mine")).toBe(false)
        expect(isDriveDraftConflict(seedDriveDraft("v1"), "theirs")).toBe(false)
        expect(isDriveDraftConflict(null, "theirs")).toBe(false)
    })
})
