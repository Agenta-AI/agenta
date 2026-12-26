import {describe, expect, it, vi} from "vitest"

import type {ViewDef} from "../../src/shell/view-stack"
import {viewCrumbs} from "../../src/shell/view-stack/viewCrumbs"

const view = (over: Partial<ViewDef<unknown>> = {}): ViewDef<unknown> => ({
    id: "test",
    apply: "immediate",
    Component: () => null,
    ...over,
})

const crumbsOf = (entries: {key: number; view: ViewDef<unknown>}[], onView = vi.fn()) =>
    viewCrumbs({
        rootTitle: "Automations",
        section: null,
        entries,
        titles: {
            1: {text: "New automation", mono: false},
            2: {text: "Add an app trigger", mono: true},
        },
        step: undefined,
        onRoot: vi.fn(),
        onView,
        onStepBack: vi.fn(),
    })

describe("viewCrumbs", () => {
    it("leaves out the view under one that covers its opener", () => {
        const under = {key: 1, view: view()}
        const names = (over: Partial<ViewDef<unknown>>) =>
            crumbsOf([under, {key: 2, view: view(over)}]).map(
                ({title}) => title.kind === "text" && title.text,
            )
        expect(names({})).toEqual(["Automations", "New automation", "Add an app trigger"])
        expect(names({coversOpener: true})).toEqual(["Automations", "Add an app trigger"])
    })

    it("starts at the parent for a view that shows only its parent", () => {
        const names = crumbsOf([
            {key: 1, view: view()},
            {key: 2, view: view({parentCrumbOnly: true})},
        ]).map(({title}) => title.kind === "text" && title.text)
        expect(names).toEqual(["New automation", "Add an app trigger"])
    })

    it("carries the mono look of a title", () => {
        const crumbs = crumbsOf([{key: 2, view: view()}])
        expect(crumbs.at(-1)?.title).toEqual({
            kind: "text",
            text: "Add an app trigger",
            mono: true,
        })
    })
})
