import {describe, expect, it} from "vitest"

import {answerLinkedPaths, linkedFiles} from "../../../src/transcript/linkedFiles"

const MOUNT = "/var/lib/agenta/mounts/s"

describe("linkedFiles: the files an answer links to that have no change card", () => {
    it.each([
        ["a zip a shell built", "[z](templates/a-1.0.zip)", ["notes.md"], ["templates/a-1.0.zip"]],
        ["a file changed by its sandbox path", "[r](./report.md)", [`${MOUNT}/m/report.md`], []],
        ["the agent mount", "[p](agent-files/plan.md)", [`${MOUNT}/m-agent/plan.md`], []],
        [
            "a drive and the home drive",
            "[a](drives/price-lists/2026.md) [b](agent-files/plan.md)",
            [`${MOUNT}/m-drive-price-lists/2026.md`, `${MOUNT}/m-drive-quote-files/plan.md`],
            [],
        ],
        [
            "the home drive by its own name",
            "[plan](drives/quote-files/plan.md)",
            [`${MOUNT}/m-drive-quote-files/plan.md`],
            [],
        ],
        ["a shared name only", "[r](report.md)", [`${MOUNT}/m/notes/report.md`], ["report.md"]],
        ["one file linked twice", `[z](foo.zip) [same](${MOUNT}/m/foo.zip)`, [], ["foo.zip"]],
        ["a path outside the drive", "[hosts](/etc/hosts.txt)", [], []],
        // The answer shows a linked picture itself; a file card would show it twice.
        ["a picture the answer shows", "[chart](out/chart.png) [svg](logo.svg)", [], []],
    ])("%s", (_name, answer, changed, expected) => {
        expect(linkedFiles({answers: [answer], changed, homeSlug: "quote-files"})).toEqual(expected)
    })
})

describe("answerLinkedPaths", () => {
    it.each([
        ["[a](./out/a.zip) [b](b%20c.md) [again](out/a.zip#top)", ["out/a.zip", "b c.md"]],
        ["[zip](<launch kit.zip>) [p](out/a(1).zip)", ["launch kit.zip", "out/a(1).zip"]],
        ["[site](https://agenta.ai/x.zip) [host](//evil.com/x.zip) [top](#intro)", []],
        ["![chart](chart.png) [folder](templates/) [up](../secret.md)", []],
        ["`[code](a.zip)`\n```\n[block](b.zip)\n```\n~~~\n[tilde](c.zip)\n~~~", []],
    ])("%s", (text, expected) => {
        expect(answerLinkedPaths([text])).toEqual(expected)
    })
})
