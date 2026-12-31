import {describe, expect, it} from "vitest"

import {arrangePages, setPageShown} from "@/features/nav/pageLayout"
import {readHiddenSections, setSidebarSectionShown} from "@/features/nav/sidebarSections"

const KEYS = ["home", "agents", "templates", "prompts"]
const DEFAULT_HIDDEN = new Set(["templates", "prompts"])

describe("setPageShown", () => {
    it("puts a page shown again back in its default place", () => {
        const saved = {visible: ["agents", "templates"], hidden: ["home", "prompts"]}
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, saved, "home", true)).toEqual({
            visible: ["home", "agents", "templates"],
            hidden: ["prompts"],
        })
    })

    it("shows a hidden page after the pages before it", () => {
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, null, "prompts", true)).toEqual({
            visible: ["home", "agents", "prompts"],
            hidden: ["templates"],
        })
    })

    it("moves a visible page to More", () => {
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, null, "home", false)).toEqual({
            visible: ["agents"],
            hidden: ["templates", "prompts", "home"],
        })
    })

    it("keeps the last visible page", () => {
        const saved = {visible: ["home"], hidden: ["agents", "templates", "prompts"]}
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, saved, "home", false)).toEqual(saved)
    })

    it("does not reorder a page that is already shown", () => {
        const saved = {visible: ["agents", "home"], hidden: ["templates", "prompts"]}
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, saved, "agents", true)).toEqual(saved)
    })

    it("keeps the saved place of pages absent today", () => {
        const saved = {visible: ["home", "evaluation"], hidden: ["agents", "traces"]}
        expect(setPageShown(["home", "agents"], new Set(), saved, "agents", true)).toEqual({
            visible: ["home", "agents", "evaluation"],
            hidden: ["traces"],
        })
    })
})

describe("sidebar sections", () => {
    it("hides and shows a section once", () => {
        const hidden = setSidebarSectionShown([], "sessions", false)
        expect(setSidebarSectionShown(hidden, "sessions", false)).toEqual(["sessions"])
        expect(setSidebarSectionShown(hidden, "sessions", true)).toEqual([])
    })

    it("reads only known keys from storage", () => {
        expect(readHiddenSections(["credits", "bogus", 3])).toEqual(["credits"])
        expect(readHiddenSections({visible: "x"})).toEqual([])
        expect(readHiddenSections(null)).toEqual([])
        expect(readHiddenSections("sessions")).toEqual([])
    })
})

describe("arrangePages with a malformed saved layout", () => {
    it("falls back to the default", () => {
        const bad = {visible: "x", hidden: null} as unknown as Parameters<typeof setPageShown>[2]
        expect(setPageShown(KEYS, DEFAULT_HIDDEN, bad, "templates", true)).toEqual({
            visible: ["home", "agents", "templates"],
            hidden: ["prompts"],
        })
    })
})

describe("arrangePages never leaves the sidebar empty", () => {
    it("shows the first default page when every saved page is gone or hidden", () => {
        const saved = {visible: ["developer-only"], hidden: ["home", "agents", "templates"]}
        expect(
            arrangePages(["home", "agents", "templates"], new Set(["templates"]), saved),
        ).toEqual({
            visible: ["home"],
            hidden: ["agents", "templates"],
        })
    })
})
