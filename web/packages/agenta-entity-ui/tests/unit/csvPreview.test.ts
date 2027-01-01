import {describe, expect, it} from "vitest"

import {csvCell, parseCsv} from "../../src/drive/previews/csv"

describe("parseCsv", () => {
    it.each([
        [
            "plain rows",
            "a,b\n1,2",
            [
                ["a", "b"],
                ["1", "2"],
            ],
        ],
        [
            "Windows line ends",
            "a,b\r\n1,2\r\n",
            [
                ["a", "b"],
                ["1", "2"],
            ],
        ],
        ["a delimiter in quotes", 'a,"x, y"', [["a", "x, y"]]],
        [
            "a quote inside a cell as text",
            '5" pipe,b\nc,d',
            [
                ['5" pipe', "b"],
                ["c", "d"],
            ],
        ],
        ["an escaped quote", '"say ""hi""",b', [['say "hi"', "b"]]],
        [
            "a new line in quotes",
            '"one\ntwo",b\nc,d',
            [
                ["one\ntwo", "b"],
                ["c", "d"],
            ],
        ],
        [
            "empty cells",
            "a,,c\n,,",
            [
                ["a", "", "c"],
                ["", "", ""],
            ],
        ],
        [
            "blank lines",
            "a,b\n\n1,2\n\n",
            [
                ["a", "b"],
                ["1", "2"],
            ],
        ],
        ["an empty file", "", []],
    ])("reads %s", (_name, text, rows) => {
        expect(parseCsv(text, 10)).toEqual({rows, total: rows.length})
    })

    it("splits on tabs for a .tsv, and keeps the commas", () => {
        expect(parseCsv("a,b\tc", 10, "\t").rows).toEqual([["a,b", "c"]])
    })

    it("keeps the first rows and counts them all", () => {
        expect(parseCsv("a\nb\nc\nd", 2)).toEqual({rows: [["a"], ["b"]], total: 4})
    })
})

describe("csvCell", () => {
    it.each(["120", "-3.5", "1,200.50", "25.6%", "$1,200", "-$5", "12 €", "(1,200)", " 7 "])(
        "marks %s numeric, and keeps its text",
        (value) => expect(csvCell(value)).toEqual({value, numeric: true}),
    )

    it.each(["", "North", "-", "2026-10-22", "12:30", "3 apples", "Q1"])(
        "leaves %s as text",
        (value) => expect(csvCell(value)).toEqual({value}),
    )
})
