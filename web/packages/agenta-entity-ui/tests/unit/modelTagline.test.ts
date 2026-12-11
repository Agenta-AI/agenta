import {describe, expect, it} from "vitest"

import type {ModelCatalogEntry} from "../../src/DrillInView/SchemaControls/connectionUtils"
import {taglineFromFacts} from "../../src/DrillInView/SchemaControls/modelTagline"

const entry = (facts: Partial<ModelCatalogEntry> & {output?: number}): ModelCatalogEntry => {
    const {output, ...rest} = facts
    return {
        id: "x/y",
        provider: "x",
        source: "pi_generated",
        ...(output === undefined ? {} : {pricing: {input_per_mtok: 1, output_per_mtok: output}}),
        ...rest,
    }
}

describe("taglineFromFacts", () => {
    it.each([
        [{context_window: 1_000_000, output: 1.2}, "Long documents, low price"],
        [{modalities: ["text", "image"], output: 10}, "Reads images, mid price"],
        [{reasoning: true, output: 2.4}, "Careful reasoning, mid price"],
        [{output: 40}, "Everyday text, premium price"],
        [{}, "Everyday text"],
        [{id: "openrouter/x/y:free", output: 0}, "Everyday text, free"],
        // A zero-priced router: the price depends on the pick, so none is shown.
        [{id: "openrouter/auto", output: 0}, "Everyday text"],
        // Billed by the user's subscription: a token price would mislead.
        [{provider: "openai-codex", output: 40}, "Everyday text"],
    ])("names a strength, then a price: %j", (facts, tagline) => {
        expect(taglineFromFacts(entry(facts))).toBe(tagline)
    })
})
