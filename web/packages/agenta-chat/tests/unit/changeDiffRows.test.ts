import {describe, expect, it} from "vitest"

import {diffRows} from "../../src/components/ChangeSections"

const unified = (diff: string) =>
    diffRows({kind: "text_diff", diff} as Parameters<typeof diffRows>[0])

describe("diffRows of a unified diff", () => {
    it("counts the unchanged lines each hunk header hides", () => {
        const {full} = unified(
            [
                "--- a/instructions",
                "+++ b/instructions",
                "@@ -5,2 +5,2 @@",
                " keep",
                "-old",
                "+new",
                "@@ -20,1 +20,1 @@",
                "-tail",
                "+end",
            ].join("\n"),
        )
        expect(full.filter((row) => row.type === "fold")).toEqual([
            {type: "fold", content: "", foldedLineCount: 4},
            {type: "fold", content: "", foldedLineCount: 13},
        ])
    })

    it("shows no fold when a hunk starts at the first line", () => {
        const {full} = unified(["@@ -1,1 +1,1 @@", "-a", "+b"].join("\n"))
        expect(full).toEqual([
            {type: "removed", content: "a"},
            {type: "added", content: "b"},
        ])
    })
})
