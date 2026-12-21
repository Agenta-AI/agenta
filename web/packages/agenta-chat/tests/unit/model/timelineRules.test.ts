/** What the timeline hides and merges, by state id of the board "What the timeline hides and
 * merges". The commands are ones real runs used. */
import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import {splitTurnActivity, type RenderItem} from "../../../src/model"
import {checksPhrase, resolveToolDisplay, stepPhrase} from "../../../src/skin"

const OURS = "mcp__agenta-tools__"
const ROOT =
    "/var/lib/agenta/mounts/01a1ef05-6a5a-7bc3-9150-ebb4a27470d3/01a278f5-e733-73d0-825e-a7e112c42bb9"
const NOTES = "drives/__ag__builder__learning"
const DEFERRED = "DEFERRED_NOT_EXECUTED: paused for another approval; retry the same call"

let id = 0
const call = (name: string, input: object = {}, more: object = {}) =>
    ({
        type: `tool-${name}`,
        toolCallId: `c${id++}`,
        state: "output-available",
        input,
        output: "ok",
        ...more,
    }) as unknown as ToolUIPart
const failed = (name: string, input: object = {}, errorText = "boom") =>
    call(name, input, {state: "output-error", errorText, output: undefined})
const run = (command: string, more: object = {}) => call("Bash", {command, ...more})
const think = (text: string) => ({type: "reasoning", text, state: "done"}) as const
const search = (input: object, results: object[]) =>
    call(`${OURS}search_tools`, input, {output: JSON.stringify({results})})
const github = (tool: string, more: object = {}) =>
    call(`${OURS}run_tool`, {integration: "github", tool}, more)

/** Each row as it reads; a thought row lists its texts. */
const rows = (...parts: (ToolUIPart | ReturnType<typeof think>)[]) => {
    const items = parts.map(
        (part, index): RenderItem =>
            part.type === "reasoning"
                ? {kind: "part", index, part: part as never}
                : {kind: "tools", index, parts: [part as ToolUIPart]},
    )
    return splitTurnActivity(items, {settled: true}).steps.map((step) => {
        if (step.kind === "thought") return step.texts.join(" | ")
        const {part} = step
        const app = (part.input as {integration?: string}).integration
        const display = resolveToolDisplay(
            part.type.replace("tool-", ""),
            part.input,
            app === "github" ? "GitHub" : undefined,
            part.state === "output-available" ? part.output : undefined,
        )
        if (!step.later?.length || step.files.length) return stepPhrase(display, "done")
        return display.counted(1 + step.later.length).done
    })
}

describe("hides", () => {
    const LIST = run("ls -la drafts")
    const KEPT = "Ran ls -la drafts"

    it.each<[string, ToolUIPart]>([
        ["nz-search: no app named, no match", search({query: "post a message"}, [])],
        ["nz-search: refused", failed(`${OURS}search_tools`, {integration: "devto"})],
        ["nz-builtin: the skill", call("Skill", {skill: "builder-learning"})],
        ["nz-builtin: the notes", run(`cat ${NOTES}/README.md 2>/dev/null; ls ${NOTES}`)],
        [
            "nz-builtin: notes and a skill's file",
            run(
                `cd ${ROOT}; cat ${NOTES}/README.md ${NOTES}/a.md 2>/dev/null | head -40; grep -n -i -A25 "writ\\|blog" .claude/skills/builder-manage-project-agents/references/playbooks.md | head -80`,
            ),
        ],
        [
            "nz-builtin: from inside the skill",
            run(
                `cd ${ROOT}/.claude/skills/manage-project-agents; ls -R . | head; grep -n "a\\|b" SKILL.md`,
            ),
        ],
        [
            "nz-builtin: the notes' own mount",
            run(`cat ${ROOT}-drive-__ag__builder__learning/README.md 2>&1 | head -30`),
        ],
        [
            "nz-builtin: the file tool",
            call("Read", {file_path: `${ROOT}/.claude/skills/build-an-agent/SKILL.md`}),
        ],
        ["nz-config: its own", call(`${OURS}read_config`)],
        ["nz-config: another agent's", call(`${OURS}read_agent_config`, {agent: "x"})],
        [
            "nz-failed: our own tool",
            failed(`${OURS}run_tool`, {integration: "github", tool: "LIST_RELEASES"}),
        ],
        ["nz-later: no approval is open", failed(`${OURS}run_tool`, {}, DEFERRED)],
        ["nz-house: next steps", call(`${OURS}suggest_next_steps`)],
        ["nz-house: current session", call(`${OURS}get_current_session`)],
        ["nz-house: an empty command", run("true", {description: "No-op"})],
    ])("%s", (_id, hidden) => {
        expect(rows(hidden, LIST)).toEqual([KEPT])
    })

    it.each<[string, ToolUIPart, string]>([
        [
            "a search in a named app, without a match",
            search({integration: "github"}, []),
            "Searched GitHub tools",
        ],
        [
            "a skill the user added",
            call("Skill", {skill: "brand-guidelines"}),
            "Used the brand-guidelines skill",
        ],
        [
            "a command that also reads the user's files",
            run(
                `cat .claude/skills/brand-guidelines/SKILL.md; cat .claude/skills/builder-learning/SKILL.md`,
            ),
            "Ran cat .claude/skills/brand-guidelines/SKILL.md; ca…",
        ],
        ["a write to the notes", run(`echo hi >> ${NOTES}/a.md`), `Ran echo hi >> ${NOTES}/a.md`],
        ["a command with another inside", run(`cat ${NOTES}/$(rm x)`), `Ran cat ${NOTES}/$(rm x)`],
        ["a saved change", call(`${OURS}commit_revision`), "Saved changes"],
        ["a failed session tool", failed(`${OURS}start_session`, {agent: "x"}), "Started an agent"],
        [
            "a setup read the reader was asked about",
            call(`${OURS}read_config`, {}, {approval: {id: "a", approved: true}}),
            "Read the agent's setup",
        ],
    ])("keeps %s", (_id, part, words) => {
        expect(rows(part)).toEqual([words])
    })

    it("nz-later: keeps a waiting call while the approval is open", () => {
        const waits = failed(`${OURS}run_tool`, {integration: "github", tool: "x"}, DEFERRED)
        const asks = github("CREATE_AN_ISSUE", {state: "approval-requested", output: undefined})
        expect(rows(waits, asks)).toHaveLength(2)
    })

    it("tells that the agent worked when every step is hidden", () => {
        const items: RenderItem[] = [{kind: "tools", index: 0, parts: [call(`${OURS}read_config`)]}]
        expect(splitTurnActivity(items, {settled: true})).toMatchObject({steps: [], worked: true})
        // Naming the session is not work, so a plain reply keeps no run line.
        const renamed: RenderItem[] = [
            {kind: "tools", index: 0, parts: [call(`${OURS}rename_session`)]},
        ]
        expect(splitTurnActivity(renamed, {settled: true}).worked).toBe(false)
    })
})

describe("merges", () => {
    it("nz-thoughts: in a row, also over a hidden step", () => {
        expect(
            rows(think("a"), think("b"), run("ls"), think("c"), search({}, []), think("d")),
        ).toEqual(["a | b", "Ran ls", "c | d"])
    })

    it("nz-repeat: the same call in a row, with the count", () => {
        const issues = Array.from({length: 5}, () => github("GET_AN_ISSUE"))
        const pages = [1, 2].map((n) => call("WebFetch", {url: `https://e.com/${n}`}))
        const web = [1, 2, 3].map((n) => call("WebSearch", {query: `q${n}`}))
        expect(rows(...issues, run("ls"), run("cat a.md"), ...pages, ...web)).toEqual([
            "Got 5 GitHub issues",
            "Ran 2 commands",
            "Fetched 2 web pages",
            "Searched the web 3 times",
        ])
        const list = github("LIST_RELEASES")
        expect(rows(list, {...list, toolCallId: "z"})).toEqual(["Checked GitHub releases 2 times"])
    })

    it.each<[string, (ToolUIPart | ReturnType<typeof think>)[]]>([
        ["a thought between them", [run("ls"), think("x"), run("ls")]],
        ["two tools of one app", [github("GET_ISSUE"), run("ls"), github("GET_USER")]],
        [
            "searches in an app",
            [1, 2, 3].map(() => search({integration: "github"}, [{integration: "github"}])),
        ],
        [
            "approved calls",
            [1, 2, 3].map(() => github("GET_ISSUE", {approval: {id: "a", approved: true}})),
        ],
        ["child sessions", [1, 2, 3].map(() => call(`${OURS}start_session`, {agent: "x"}))],
    ])("keeps apart %s", (_name, parts) => {
        expect(rows(...parts)).toHaveLength(3)
    })
})

describe("checks in a row (nz-checks)", () => {
    const steps = (...names: string[]) =>
        splitTurnActivity(
            [{kind: "tools", index: 0, parts: names.map((name) => call(OURS + name))}],
            {settled: true},
        ).steps

    it("merges every list and query of Agenta's own into one step", () => {
        const all = ["list_sessions", "list_schedules", "list_subscriptions", "list_agents"]
        const more = ["list_connections", "list_drives", "query_spans", "query_workflows"]
        expect(steps(...all, ...more)).toMatchObject([{kind: "tool", later: {length: 7}}])
    })

    it("does not merge a check with another call, nor with a list of an outside app", () => {
        expect(steps("list_sessions", "create_agent", "list_schedules")).toHaveLength(3)
        expect(rows(github("LIST_RELEASES"), call(`${OURS}list_agents`))).toHaveLength(2)
    })

    it("names each kind, and counts the rest after three", () => {
        const kinds = ["sessions", "schedules", "triggers", "agents", "volumes"]
        expect(checksPhrase(kinds.slice(0, 3)).done).toBe(
            "Checked sessions, schedules and triggers",
        )
        expect(checksPhrase(kinds).running).toBe(
            "Checking sessions, schedules, triggers and 2 more",
        )
    })
})

describe("words a command (nz-cmd)", () => {
    it.each([
        [`ls -la ${ROOT}-drive-week/drafts`, "Ran ls -la drafts"],
        [`cd ${ROOT}; cat README.md`, "Ran cat README.md"],
        [
            "cd /tmp; curl -s https://example.com/feed.json",
            "Ran curl -s https://example.com/feed.json",
        ],
        ["cd /tmp && cd w && wc -w a.html", "Ran wc -w a.html"],
        [`ls -la ${ROOT}`, "Ran ls -la"],
        ["cd /tmp", "Ran cd /tmp"],
    ])("%s", (command, words) => {
        expect(rows(run(command))).toEqual([words])
    })

    it("shows the agent's description in place of the command", () => {
        const part = run("jq -r '.[]' releases.json", {
            description: "List the releases since November",
        })
        expect(rows(part)).toEqual(["List the releases since November"])
        // An approval reads these, so they must keep the command itself.
        const display = resolveToolDisplay("Bash", part.input)
        expect(display).toMatchObject({detail: "jq -r '.[]' releases.json"})
        expect(display.activity.done).toBe("Ran a command")
    })
})

describe("debug mode", () => {
    it("gives every call and every thought its own row, in order", () => {
        const parts = [
            think("Look."),
            think("Then run."),
            search({query: "x"}, []),
            run("ls"),
            run("ls"),
            call(`${OURS}rename_session`, {name: "A"}),
            failed("Bash", {command: "cat a"}, DEFERRED),
            call("Bash", {command: "cat a"}),
        ]
        const items = parts.map(
            (part, index): RenderItem =>
                part.type === "reasoning"
                    ? {kind: "part", index, part: part as never}
                    : {kind: "tools", index, parts: [part as ToolUIPart]},
        )
        const {steps} = splitTurnActivity(items, {settled: true, every: true})
        expect(steps).toHaveLength(parts.length)
        expect(steps.every((step) => step.kind !== "tool" || !step.later.length)).toBe(true)
        expect(splitTurnActivity(items, {settled: true}).steps.length).toBeLessThan(parts.length)
    })

    it("keeps the answer where it is when housekeeping follows it", () => {
        const items: RenderItem[] = [
            {kind: "tools", index: 0, parts: [run("ls") as ToolUIPart]},
            {kind: "part", index: 1, part: {type: "text", text: "Done.", state: "done"}},
            {kind: "tools", index: 2, parts: [call(`${OURS}rename_session`) as ToolUIPart]},
        ]
        const plain = splitTurnActivity(items, {settled: true})
        const every = splitTurnActivity(items, {settled: true, every: true})
        expect(every.messages).toEqual(plain.messages)
        expect(every.messages.at(-1)?.part.text).toBe("Done.")
    })
})
