import {CustomSecretFormat} from "@agenta/entities/secret"
import {describe, expect, it} from "vitest"

import {readSecretContent} from "../../src/secret/SecretForm/content"
import type {KvRow} from "../../src/secret/SecretForm/primitives"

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
                    {key: "token", type: "string", text: "new-value"},
                    {key: "enabled", type: "boolean", text: "true"},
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
        const kvRows: KvRow[] = [
            {key: "token", type: "string", text: "a"},
            {key: " token ", type: "string", text: "b"},
        ]
        expect(readSecretContent({...hiddenFields, replacementSupplied: true, kvRows})).toEqual({
            kind: "incomplete",
        })
    })

    it("never sends 0 for a number that is empty or half typed", () => {
        const read = (text: string) =>
            readSecretContent({
                ...hiddenFields,
                replacementSupplied: true,
                kvRows: [{key: "port", type: "number", text}],
            })
        expect(read("")).toEqual({kind: "incomplete"})
        expect(read("-")).toEqual({kind: "incomplete"})
        expect(read("-1.5")).toEqual({kind: "replace", content: {port: -1.5}})
    })
})
