/** New skill: a late upload never takes over, and a partial import never creates a skill twice. */
import {act} from "react"

import type {SkillUpload} from "@agenta/entity-ui/drill-in"
import {expect, it, vi} from "vitest"

const {createSkill} = vi.hoisted(() => ({createSkill: vi.fn()}))
vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills", async (original) => ({
    ...(await original<object>()),
    createSkillWorkflow: createSkill,
}))
vi.mock("@agenta/skills/state", async () => ({
    invalidateSkillsListCache: () => undefined,
    skillsResolveDataAtom: (await import("jotai")).atom([]),
}))

import {useSkillCreateFlow, type CreatedSkill} from "../../src/useSkillCreateFlow"

import {render} from "./domHelpers"

let flow: ReturnType<typeof useSkillCreateFlow>
const onCreated = vi.fn((_skills: CreatedSkill[]) => undefined)
const onAdded = vi.fn((_skills: CreatedSkill[]) => undefined)
const Host = () => {
    flow = useSkillCreateFlow({projectId: "proj-1", onAdded, onCreated})
    return null
}
const scanOf = (...names: string[]): SkillUpload => ({
    candidates: names.map((name) => ({
        key: name,
        dir: name,
        skill: {name, description: "d", body: "b", files: []},
    })),
    skill: {files: []},
    skipped: [{path: "one/logo.png", reason: "binary"}],
})

it("drops a scan that ends after the person chose another way", async () => {
    await render(<Host />)
    let finish: (scan: SkillUpload) => void = () => undefined
    await act(async () => {
        void flow.upload({name: "a.zip", upload: new Promise((resolve) => (finish = resolve))})
    })
    expect(flow.read).toEqual({kind: "reading", name: "a.zip"})
    await act(async () => flow.setStep("import"))
    await act(async () => finish(scanOf("one")))
    expect(flow.step).toBe("import")
    expect(flow.draft.name).toBe("")
})

it.each([
    ["write", ["one"]],
    ["upload", ["one", "two"]],
])("the %s step of an upload says what was left out, until another start", async (step, names) => {
    await render(<Host />)
    await act(async () => flow.upload({name: "a.zip", upload: Promise.resolve(scanOf(...names))}))
    expect(flow.step).toBe(step)
    expect(flow.skipped).toEqual([{path: "one/logo.png", reason: "binary"}])
    await act(async () => flow.reset())
    expect(flow.skipped).toEqual([])
})

it("hands on the made skills of a partial import at once, and a retry makes only the failed ones", async () => {
    createSkill.mockImplementation(async ({skill}: {skill: {name: string}}) => {
        if (skill.name === "two" && createSkill.mock.calls.length < 4) throw new Error("network")
        return {slug: `${skill.name}-1`}
    })
    await render(<Host />)
    await act(async () =>
        flow.upload({name: "a.zip", upload: Promise.resolve(scanOf("one", "two", "three"))}),
    )
    expect(flow.step).toBe("upload")
    await act(async () => flow.setPicked(new Set(flow.uploadCandidates.map((c) => c.key))))
    await act(async () => void (await flow.importUploads()))
    const added = () => onAdded.mock.calls.map(([skills]) => skills.map((skill) => skill.name))
    expect(added()).toEqual([["one", "three"]])
    expect(onCreated).not.toHaveBeenCalled()
    expect(flow.error).toBe("1 skill was not added.")
    expect(flow.uploadCandidates.map((c) => c.title)).toEqual(["two"])
    expect(flow.picked.size).toBe(1)
    await act(async () => void (await flow.importUploads()))
    expect(createSkill).toHaveBeenCalledTimes(4)
    expect(added()).toEqual([["one", "three"], ["two"]])
    expect(onCreated.mock.calls[0][0].map((skill) => skill.name)).toEqual(["one", "three", "two"])
})
