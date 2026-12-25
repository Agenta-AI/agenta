// @vitest-environment jsdom
/** A new item's suggested name. A browser cuts a focused field's own placeholder with no "…". */
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, expect, it} from "vitest"

import {ItemHero} from "../../src/composed/layout/item-hero"

afterEach(cleanup)

const hero = (value: string) => (
    <ItemHero
        mark={null}
        title="Weekdays at 09:00 UTC"
        editable={{
            value,
            onChange: () => undefined,
            placeholder: "Weekdays at 09:00 UTC",
            "aria-label": "Name",
        }}
    />
)

it("draws the suggested name as its own line while the field is empty", () => {
    const {rerender} = render(hero(""))
    const field = screen.getByRole("textbox", {name: "Name"})
    expect(screen.getByText("Weekdays at 09:00 UTC").closest("[aria-hidden]")).toBeTruthy()
    rerender(hero("Digest"))
    expect(screen.queryByText("Weekdays at 09:00 UTC")).toBeNull()
    expect(screen.getByRole("textbox", {name: "Name"})).toBe(field)
})
