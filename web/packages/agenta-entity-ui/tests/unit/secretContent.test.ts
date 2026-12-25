import {CustomSecretFormat} from "@agenta/entities/secret"
import {describe, expect, it} from "vitest"

import {readSecretContent} from "../../src/secret/SecretForm/content"

const hiddenFields = {
    format: CustomSecretFormat.Json,
    originalFormat: CustomSecretFormat.Json,
    valueHidden: true,
    replacementSupplied: false,
    textValue: "",
    kvRows: [],
}

describe("readSecretContent", () => {
    it("keeps the stored value of a write-only secret until the person enters one", () => {
        expect(readSecretContent(hiddenFields)).toEqual({kind: "keep"})
        expect(
            readSecretContent({
                ...hiddenFields,
                replacementSupplied: true,
                kvRows: [
                    {key: "token", value: "new-value"},
                    {key: "enabled", value: true},
                ],
            }),
        ).toEqual({kind: "replace", content: {token: "new-value", enabled: true}})
    })

    it("needs a new value when the format changes", () => {
        expect(readSecretContent({...hiddenFields, format: CustomSecretFormat.Text})).toEqual({
            kind: "incomplete",
        })
    })

    it("never sends fields with a repeated key, since one value would be lost", () => {
        const kvRows = [
            {key: "token", value: "a"},
            {key: " token ", value: "b"},
        ]
        expect(readSecretContent({...hiddenFields, replacementSupplied: true, kvRows})).toEqual({
            kind: "incomplete",
        })
    })
})
