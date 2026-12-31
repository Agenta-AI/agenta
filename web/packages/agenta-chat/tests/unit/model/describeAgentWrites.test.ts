/**
 * The approval cards of the builder's tools that write to another agent without a version: a
 * schedule, a trigger, a file. Each names the agent once the host looked it up, and no MCP server
 * the builder adds carries the outside-server line.
 */
import {describe, expect, it} from "vitest"

import {
    BUILTIN_APPROVAL_DESCRIBERS,
    describeCreateAgentSchedule,
    describeCreateAgentSubscription,
    describeWriteAgentFile,
} from "../../../src/model/approvalDescribers"
import {
    describeCreateAgent,
    describeEditAgentConfig,
} from "../../../src/model/approvalDescribers/describeAgentChanges"
import {describeCommitRevision} from "../../../src/model/approvalDescribers/describeCommitRevision"
import {describeApproval} from "../../../src/model/approvalPreview"

const schedule = {
    agent: "email-summary",
    name: "Morning summary",
    data: {
        event_key: "morning",
        schedule: "0 8 * * *",
        inputs_fields: {messages: [{role: "user", content: "Summarize my unread email."}]},
    },
}

describe("describeCreateAgentSchedule", () => {
    it("names the agent and words the cron", () => {
        const preview = describeCreateAgentSchedule(
            schedule,
            undefined,
            undefined,
            undefined,
            "Email Summary",
        )
        expect(preview?.sentence).toBe(
            "Create a schedule for the agent Email Summary: every day at 08:00 UTC. The schedule starts a session of that agent each time it runs.",
        )
        expect(preview?.agentRef).toBe("email-summary")
        expect(preview?.items).toEqual([
            {title: "Name", detail: "Morning summary"},
            {title: "First message", detail: "Summarize my unread email."},
        ])
    })

    it("shows an expression it cannot word as it is", () => {
        const preview = describeCreateAgentSchedule(
            {...schedule, data: {event_key: "x", schedule: "every morning"}},
            undefined,
            undefined,
            undefined,
            "Email Summary",
        )
        expect(preview?.sentence).toContain("Email Summary: every morning.")
    })

    it("names the agent by its slug until the host knows the name", () => {
        expect(describeCreateAgentSchedule(schedule)?.sentence).toContain(
            "Create a schedule for the agent email-summary:",
        )
        expect(describeCreateAgentSchedule({data: schedule.data})).toBeNull()
    })
})

describe("describeCreateAgentSubscription", () => {
    const trigger = {
        agent: "pr-reviewer",
        name: "Pull request opened",
        connection_id: "conn-1",
        data: {event_key: "GITHUB_PULL_REQUEST_EVENT"},
    }

    it("names the agent and the trigger, and lists the event", () => {
        const preview = describeCreateAgentSubscription(
            trigger,
            undefined,
            undefined,
            undefined,
            "PR reviewer",
        )
        expect(preview?.sentence).toBe(
            "Create a trigger for the agent PR reviewer: Pull request opened. The trigger starts a session of that agent each time it fires.",
        )
        expect(preview?.items).toEqual([{title: "Event", detail: "GITHUB_PULL_REQUEST_EVENT"}])
        expect(preview?.agentRef).toBe("pr-reviewer")
    })

    it("names an unnamed trigger by its event", () => {
        const {name: _name, ...unnamed} = trigger
        expect(
            describeCreateAgentSubscription(unnamed, undefined, undefined, undefined, "PR reviewer")
                ?.sentence,
        ).toContain("PR reviewer: GITHUB_PULL_REQUEST_EVENT.")
    })
})

describe("describeWriteAgentFile", () => {
    it("names the file and the agent, and shows the first lines", () => {
        const preview = describeWriteAgentFile(
            {
                agent: "job-hunt",
                path: "job-hunt/profile.md",
                content: "# Profile\n\nRole: data engineer\nCity: Berlin\nRemote: yes\n",
            },
            undefined,
            undefined,
            undefined,
            "Job Hunt Research Assistant",
        )
        expect(preview?.sentence).toBe(
            "Write the file job-hunt/profile.md in the volume of the agent Job Hunt Research Assistant. If the file exists, this replaces it.",
        )
        expect(preview?.items).toEqual([
            {title: "Content", detail: "# Profile\nRole: data engineer\nCity: Berlin"},
        ])
    })

    it("needs the agent and the path", () => {
        expect(describeWriteAgentFile({path: "a.md"})).toBeNull()
        expect(describeWriteAgentFile({agent: "job-hunt"})).toBeNull()
    })
})

describe("the approval card", () => {
    it("uses the describers under any harness's wire name", () => {
        expect(Object.keys(BUILTIN_APPROVAL_DESCRIBERS)).toEqual(
            expect.arrayContaining([
                "create_agent_schedule",
                "create_agent_subscription",
                "write_agent_file",
            ]),
        )
        const preview = describeApproval(
            {
                approvalId: "a1",
                toolName: "mcp__agenta-tools__create_agent_schedule",
                input: schedule,
            },
            undefined,
            null,
            "Email Summary",
        )
        expect(preview.sentence).toContain("Create a schedule for the agent Email Summary")
    })
})

describe("the outside-server line (D15)", () => {
    const addServer = [
        {
            operation: "add_item",
            target: ["parameters", "agent", "mcps"],
            value: {
                name: "mcp_tavily_com",
                connection: {type: "http", url: "https://mcp.tavily.com/mcp"},
            },
        },
    ]
    const risks = (changes?: {risks: {kind: string}[]}[]) =>
        (changes ?? []).flatMap((change) => change.risks.map((risk) => risk.kind))

    it("is not on the builder's cards", () => {
        expect(
            risks(describeEditAgentConfig({agent: "job-hunt", operations: addServer})?.changes),
        ).toEqual([])
        expect(
            risks(describeCreateAgent({name: "Job hunt", operations: addServer})?.changes),
        ).toEqual([])
    })

    it("stays on an agent's own commit", () => {
        expect(
            risks(
                describeCommitRevision(
                    {workflow_revision: {delta: {operations: addServer}}},
                    undefined,
                )?.changes,
            ),
        ).toEqual(["data_egress"])
    })
})

describe("write_drive", () => {
    const describeDrive = (input: unknown) =>
        describeApproval({approvalId: "w1", toolName: "write_drive", input} as never)

    it("says what is saved and shows the file's first lines, not the path as a row", () => {
        const preview = describeDrive({
            action: "write",
            drive_id: "0f6e",
            path: "profile.md",
            text: "# About me\n\nShared profile.\n## Role\nEngineer",
        })
        expect(preview.sentence).toBe(
            "Save the file profile.md to a volume. If the file exists, this replaces it.",
        )
        expect(preview.items).toEqual([
            {title: "Content", detail: "# About me\nShared profile.\n## Role"},
        ])
    })

    it("says what a delete removes", () => {
        const preview = describeDrive({action: "delete", drive_id: "0f6e", path: "old.md"})
        expect(preview.sentence).toBe("Delete old.md from a volume.")
        expect(preview.items).toEqual([])
    })
})
