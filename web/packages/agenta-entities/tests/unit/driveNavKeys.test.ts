import {describe, expect, it} from "vitest"

import {driveNavAction} from "../../src/drive/driveNavKeys"

const ev = (key: string, mods: Partial<Parameters<typeof driveNavAction>[0]> = {}) => ({
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    editable: false,
    ...mods,
})

describe("driveNavAction", () => {
    it("maps history to alt+left and mod+brackets", () => {
        expect(driveNavAction(ev("ArrowLeft", {altKey: true}))).toBe("back")
        expect(driveNavAction(ev("[", {metaKey: true}))).toBe("back")
        expect(driveNavAction(ev("]", {ctrlKey: true}))).toBe("forward")
    })

    it("maps up a level to backspace and mod+up, and Esc to closing the file", () => {
        expect(driveNavAction(ev("Backspace"))).toBe("up")
        expect(driveNavAction(ev("ArrowUp", {metaKey: true}))).toBe("up")
        expect(driveNavAction(ev("Escape"))).toBe("close")
    })

    it.each([
        ["ArrowLeft", {altKey: true}],
        ["ArrowRight", {altKey: true}],
        ["ArrowUp", {metaKey: true}],
        ["ArrowUp", {ctrlKey: true}],
        ["[", {metaKey: true}],
        ["]", {ctrlKey: true}],
        ["ArrowLeft", {metaKey: true}],
        ["ArrowRight", {metaKey: true}],
        ["ArrowLeft", {ctrlKey: true}],
        ["ArrowRight", {ctrlKey: true}],
        ["ArrowLeft", {altKey: true, shiftKey: true}],
        ["ArrowRight", {metaKey: true, shiftKey: true}],
        ["F2", {}],
        ["Delete", {}],
    ])("leaves %s with modifiers %j to the focused editor", (key, mods) => {
        expect(driveNavAction(ev(key, {...mods, editable: true}))).toBeNull()
    })

    it("maps rename and delete to F2 and Delete", () => {
        expect(driveNavAction(ev("F2"))).toBe("rename")
        expect(driveNavAction(ev("Delete"))).toBe("delete")
        expect(driveNavAction(ev("Delete", {metaKey: true}))).toBeNull()
    })

    it.each([false, true])("searches and comments, in an editor too (editable: %s)", (editable) => {
        expect(driveNavAction(ev("f", {metaKey: true, editable}))).toBe("search")
        expect(driveNavAction(ev("µ", {code: "KeyM", altKey: true, editable}))).toBe("comment")
        expect(driveNavAction(ev("f", {editable}))).toBeNull()
    })

    it("leaves backspace and Esc to a text field, and ignores shifted or plain keys", () => {
        expect(driveNavAction(ev("Backspace", {editable: true}))).toBeNull()
        expect(driveNavAction(ev("Escape", {editable: true}))).toBeNull()
        expect(driveNavAction(ev("ArrowLeft", {altKey: true, shiftKey: true}))).toBeNull()
        expect(driveNavAction(ev("ArrowLeft"))).toBeNull()
        expect(driveNavAction(ev("a"))).toBeNull()
    })
})
