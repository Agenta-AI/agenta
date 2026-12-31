import Papa from "papaparse"
import {expect, it} from "vitest"

import {serializeTraceRows} from "../../src/etl/exportWriter"

it("quotes formula text in trace fields and evaluator metrics while preserving numbers", () => {
    const csv = serializeTraceRows(
        ["Name", "Inputs", "Score", "Cost"],
        [
            {Name: "  =1", Inputs: '=1,\n"two"', Score: "＋2", Cost: -5},
            {Name: "'=1", Inputs: "plain", Score: "-1", Cost: 0},
        ],
    )
    expect(Papa.parse(csv).data).toEqual([
        ["'  =1", '\'=1,\n"two"', "'＋2", "-5"],
        ["'=1", "plain", "'-1", "0"],
    ])
})
