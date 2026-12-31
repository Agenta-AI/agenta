import {CustomSecretFormat, type NamedSecretRow} from "@agenta/entities/secret"
import {describe, expect, it} from "vitest"

import {maskContent} from "../../src/secrets/maskContent"

const row = (fields: Partial<NamedSecretRow>) => fields as NamedSecretRow

describe("maskContent", () => {
    it("shows the server preview when the API returns no text value", () => {
        expect(maskContent(row({format: CustomSecretFormat.Text, keyPreview: "rea****ue"}))).toBe(
            "rea*******ue",
        )
    })

    it("shows stars, not an empty object, for a JSON secret the API returns without a value", () => {
        expect(maskContent(row({format: CustomSecretFormat.Json}))).toBe("*******")
    })

    it("still lists the keys of a JSON value when one is present", () => {
        expect(maskContent(row({format: CustomSecretFormat.Json, content: {a: "1", b: "2"}}))).toBe(
            "{ a, b }",
        )
    })
})
