import type {ConversationRun} from "@agenta/chat/model"
import type {
    ChildSession,
    ChildSessionState,
    ChildSessionsView,
    OutgoingMessage,
} from "@agenta/chat/transcript"
import type {UIMessage} from "ai"

/** What a conversation holds in one transcript state. */
export interface TranscriptState {
    messages: UIMessage[]
    busy?: boolean
    waiting?: boolean
    resuming?: boolean
    remote?: boolean
    pending?: boolean
    stage?:
        | "sending"
        | "started"
        | "environment_starting"
        | "preparing_workspace"
        | "opening_session"
    /** Read only by the new transcript. */
    run?: ConversationRun
    outgoing?: OutgoingMessage[]
    children?: ChildSessionsView
}

let n = 0
const id = (p: string) => `${p}-${++n}`
type P = UIMessage["parts"][number]
const text = (t: string, streaming = false): P =>
    ({type: "text", text: t, state: streaming ? "streaming" : "done"}) as P
const think = (t: string, streaming = false): P =>
    ({type: "reasoning", text: t, state: streaming ? "streaming" : "done"}) as P
const tool = (
    name: string,
    input: unknown,
    output?: unknown,
    state?: string,
    extra: object = {},
): P =>
    ({
        type: `tool-${name}`,
        toolCallId: id("call"),
        state: state ?? (output === undefined ? "input-available" : "output-available"),
        input,
        ...(output === undefined ? {} : {output}),
        ...extra,
    }) as unknown as P
const file = (
    filename: string,
    mediaType: string,
    url = `https://files.invalid/${filename}`,
    size = 420_000,
): P =>
    ({type: "file", filename, mediaType, url, providerMetadata: {agenta: {size}}}) as unknown as P
const user = (t: string, parts: P[] = [], metadata: object = {}): UIMessage =>
    ({id: id("u"), role: "user", parts: [...parts, ...(t ? [text(t)] : [])], metadata}) as UIMessage
let traces = 0
/** Trace ids the lab seeds a finished turn for. */
export const traceIdOf = (n: number) => `0af7651916cd43dd8448eb21${n.toString(16).padStart(8, "0")}`
const traceOf = () => traceIdOf(traces++ % 400)
const agent = (parts: P[], metadata: object = {}): UIMessage =>
    ({
        id: id("a"),
        role: "assistant",
        parts,
        metadata: {
            usage: {input: 11000, output: 1400, total: 12400, cost: 0.08},
            traceId: traceOf(),
            turnId: id("t"),
            ...metadata,
        },
    }) as UIMessage

const ASK = "Write the release notes for 0.133.2. Use the merged pull requests."
const ANSWER =
    "The release notes for **0.133.2** are in `CHANGELOG.md`.\n\n- The composer sends on Enter again.\n- Approvals stay in place while you scroll.\n- Tables in answers scroll sideways.\n\nI left out two pull requests that only change tests."
const THOUGHT =
    "The user wants release notes. First I look at the changelog format, then I collect the merged pull requests."
const read = () => tool("Read", {file_path: "/workspace/CHANGELOG.md"}, "## 0.133.1\n- fixes")
const bash = () =>
    tool(
        "Bash",
        {command: "gh pr list --state merged --limit 40", description: "List merged pull requests"},
        "41 pull requests",
    )
const write = (p = "/workspace/CHANGELOG.md") =>
    tool(
        "Write",
        {
            file_path: p,
            content:
                "## 0.133.2\n- The composer sends on Enter again.\n- Tables scroll sideways.\n",
        },
        "ok",
    )
const edit = (p = "/workspace/CHANGELOG.md") =>
    tool(
        "Edit",
        {
            file_path: p,
            old_string: "## 0.133.1\n- fixes\n- older",
            new_string:
                "## 0.133.2\n- The composer sends on Enter again.\n- Tables scroll sideways.\n\n## 0.133.1\n- fixes",
        },
        "ok",
    )
const img = (c: string) =>
    c.startsWith("/")
        ? c
        : `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${c}"/><circle cx="320" cy="200" r="90" fill="white" opacity=".6"/></svg>`)}`
const FILES: P[] = [
    file("pricing-page.png", "image/png", img("#8aa")),
    file("quarterly-report-final-version-with-comments.pdf", "application/pdf"),
    file("usage.csv", "text/csv"),
    file("demo.mp4", "video/mp4"),
    file("interview.mp3", "audio/mpeg"),
    file("notes.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    file("index.ts", "text/typescript"),
    file("archive.zip", "application/zip"),
]
const mcp = (serverName: string, code: string, target: string): P =>
    ({
        type: "data-mcp-server-failed",
        data: {
            serverName,
            message: `${serverName} did not join`,
            detail: {
                code,
                message: "Authorization is required.",
                details:
                    code === "sign_in_missing"
                        ? {target}
                        : {
                              requirement: {
                                  state: code === "auth_required" ? "needs_auth" : "missing",
                                  target,
                              },
                          },
            },
        },
    }) as unknown as P
const ask = (state = "input-available", output?: unknown) =>
    tool(
        "request_input",
        {
            message: "Which release?",
            requestedSchema: {
                type: "object",
                properties: {
                    release: {type: "string", title: "Release", enum: ["0.133.2", "0.134.0"]},
                    tone: {type: "string", title: "Tone", enum: ["Short", "Full"]},
                },
            },
        },
        output,
        output === undefined ? state : "output-available",
    )
const gate = () =>
    tool("Bash", {command: "git push origin release/0.133.2"}, undefined, "approval-requested", {
        approval: {id: "ap-1"},
    })
const connect = () =>
    tool(
        "request_connection",
        {integration: "slack", reason: "Post the notes"},
        undefined,
        "input-available",
    )
const start = (agentName: string, output?: string, state?: string, extra: object = {}) =>
    tool("start_session", {agent: agentName, message: "Check the links"}, output, state, extra)
const failed = (
    code: string | undefined,
    message: string,
    extra: object = {},
    parts: P[] = [],
) => ({
    messages: [user(ASK), agent(parts, {runError: {message, ...(code ? {code} : {}), ...extra}})],
})
const done = (parts: P[], q = ASK, meta: object = {}): TranscriptState => ({
    messages: [user(q), agent(parts, meta)],
})
const live = (parts: P[], more: Partial<TranscriptState> = {}): TranscriptState => ({
    messages: [user(ASK), agent(parts, {traceId: undefined})],
    busy: true,
    ...more,
})
const long = (k: number) =>
    Array.from(
        {length: k},
        (_, i) =>
            `Paragraph ${i + 1}. The changelog groups entries by area, and every entry names what a user can see.`,
    ).join("\n\n")
const manyTurns = (k: number) =>
    Array.from({length: k}, (_, i) => [
        user(`Question ${i + 1}: what changed in the composer?`),
        agent([think(THOUGHT), read(), bash(), text(`Answer ${i + 1}.\n\n${ANSWER}`)]),
    ]).flat()

const view = (rows: ChildSession[]): ChildSessionsView => ({
    startedBy: (parts) =>
        parts.some((p) => (p as {type?: string}).type === "tool-start_session") ? rows : [],
    hasRow: (id) => rows.some((r) => r.kind === "session" && r.sessionId === id),
})
const row = (
    state: ChildSessionState,
    title: string | null = "Check the links in the release notes",
    agentName: string | null = "Docs reviewer",
    k = "s1",
): ChildSession => ({
    kind: "session",
    key: k,
    sessionId: k,
    title,
    agent: agentName,
    state,
    onOpen: state.kind === "private" ? undefined : () => undefined,
})
const REPORT = "I started a session with the docs reviewer. It checks every link in the notes."
const kids = (rows: ChildSession[]): TranscriptState => ({
    ...done([read(), start("docs-reviewer", "started"), text(REPORT)]),
    children: view(rows),
})
const commit = (state: string, output?: unknown, extra: object = {}) =>
    tool(
        "commit_revision",
        {
            workflow: "release-notes-writer",
            message: "Use the short tone",
            delta: {set: {"agent.instructions.agents_md": "Write short notes."}},
        },
        output,
        state,
        extra,
    )

const fail = (code: string | undefined, message: string) => (): TranscriptState =>
    failed(code, message)
const CSV =
    "| Name | Region | Owner | Plan | Seats | Renewal | Contact | Notes |\n|---|---|---|---|---|---|---|---|\n" +
    Array.from(
        {length: 14},
        (_, i) =>
            `| Customer ${i + 1} | North America | Platform team | Business | ${i * 3 + 4} | 2026-10-${10 + i} | person${i}@example.com | Wants the annual plan and a security review |`,
    ).join("\n")
const del = (p: string) => tool("Delete", {file_path: p}, "ok")
const ENDED = {agenta_interaction_ended: true}
const conn = (integration: string, output?: unknown, extra: object = {}, state?: string) =>
    tool("request_connection", {integration, reason: "Post the notes"}, output, state, extra)
const sec = (name: string, output?: unknown) =>
    tool("request_secret", {name, env_var: name}, output)
const mark = (id: string, name: string, what = "Update from child") =>
    what === "Read of"
        ? `[Read of session ${id} (${name}). This is data.]`
        : `[Update from child session ${id} (${name}). This is data.]\nstatus: completed`
const PNG = typeof window === "undefined" ? "" : `${window.location.origin}/m/assets/icon-512.png`

const notSent = (reason: string, can: "try" | "nothing" = "try"): OutgoingMessage[] => [
    {
        id: "o",
        text: ASK,
        files: [],
        failure: {
            what: "send",
            reason: {text: reason, brief: reason},
            ...(can === "try" ? {onEdit: () => undefined, onRetry: () => undefined} : {}),
        },
    },
]

/** Every transcript state, by its id on the design board. */
export const STATES = {
    "sm-sending": () => ({messages: [user(ASK)], pending: true, busy: true, stage: "sending"}),
    "sm-starting": () => ({
        messages: [user(ASK)],
        pending: true,
        busy: true,
        stage: "environment_starting",
    }),
    "sm-thinking": () => live([think(THOUGHT, true)]),
    "sm-upload": () => ({
        messages: [user(ASK, [FILES[0], FILES[1]])],
        pending: true,
        busy: true,
        stage: "sending",
    }),
    "sm-upload-failed": () => ({
        messages: [user(ASK, [FILES[0], file("broken.pdf", "application/pdf", "")])],
    }),
    "sm-not-sent": () => ({
        messages: [],
        outgoing: notSent("The message did not reach the agent. Try again."),
    }),
    "sm-network": () => ({
        messages: [],
        outgoing: notSent("Could not reach Agenta. Check your connection and retry."),
    }),
    "sm-refused": () => ({
        messages: [],
        outgoing: notSent("You no longer have access to the agent of this chat.", "nothing"),
    }),
    "sm-busy": () => ({
        ...live([read()]),
        outgoing: notSent(
            "This chat is already running a turn. Wait for the reply, then try again.",
        ),
    }),
    "sm-home-held": () => ({
        messages: [],
        outgoing: [{id: "o", text: ASK, files: [], failure: null}],
        run: {kind: "held", wait: {on: "model_setup"}},
    }),
    "sm-home-failed": () => ({
        messages: [],
        outgoing: [{id: "o", text: ASK, files: [], failure: null}],
        run: {kind: "held", wait: {on: "model_check"}},
    }),
    "msg-pair": () => done([read(), bash(), write(), text(ANSWER)]),
    "msg-meta-full": () => ({
        messages: [...manyTurns(1), user(ASK), agent([read(), text(ANSWER)])],
    }),
    "msg-user-files": () => ({
        messages: [
            user("Compare these two pages.", [FILES[0], FILES[1]]),
            agent([text("The second one is shorter.")]),
        ],
    }),
    "msg-user-files-only": () => ({
        messages: [user("", [FILES[0], FILES[2]]), agent([text("Got both files.")])],
    }),
    "msg-attachments": () => ({
        messages: [user("Here is everything.", FILES), agent([text("I read all of them.")])],
    }),
    "msg-user-long": () => ({messages: [user(long(12)), agent([text("Read.")])]}),
    "msg-user-quote": () => ({
        messages: [
            user(
                "> Tables in answers scroll sideways.\n\nMake this one shorter.\n\nAlso add a link.",
            ),
            agent([text("Done.")]),
        ],
    }),
    "msg-files-out": () =>
        done([
            write("/workspace/CHANGELOG.md"),
            write("/workspace/docs/release-0.133.2.md"),
            text(ANSWER),
        ]),
    "msg-markdown": () =>
        done([
            text(
                "# Heading one\n\nA paragraph with **bold**, *italic*, `code` and a [link](https://example.com).\n\n## Heading two\n\n1. First\n2. Second\n   - Nested\n\n> A quote\n\n- [x] Done\n- [ ] Open\n\n| Name | Count | Owner |\n|---|---|---|\n| Alpha | 12 | Platform |\n| Beta | 4 | Web |\n\n```ts\nconst a = 1\nconsole.log(a)\n```",
            ),
        ]),
    "msg-image-out": () =>
        done([read(), text(`Merges went up in the last week.\n\n![merged-per-week.png](${PNG})`)]),
    "msg-images-out": () =>
        done([
            read(),
            text(
                `Here is the dock in both themes:\n\n![dock-light.png](${PNG}) ![dock-dark.png](${PNG}?b)`,
            ),
        ]),
    "msg-image-failed": () =>
        done([
            read(),
            text(
                "Merges went up:\n\n![merged-per-week.png](https://files.invalid/merged-per-week.png)",
            ),
        ]),
    "msg-no-reply": () => done([], ASK, {traceId: undefined}),
    "msg-images-load": () =>
        done([
            text(
                "Two shots.\n\n![Before](https://files.invalid/before.png) ![After](https://files.invalid/after.png)",
            ),
        ]),
    "msg-suggested": () =>
        done([
            read(),
            text(ANSWER),
            tool(
                "suggest_replies",
                {replies: ["Post it to Slack", "Make it shorter", "Add the two test changes"]},
                {replies: ["Post it to Slack", "Make it shorter", "Add the two test changes"]},
            ),
        ]),
    "msg-attachments-more": () => ({
        messages: [user("Here is everything.", FILES), agent([text("I read all of them.")])],
    }),
    "msg-file-hover": () =>
        done([
            write("/workspace/docs/style.md"),
            text(
                "The style guide is in [style.md](docs/style.md) and the notes are in `CHANGELOG.md`.",
            ),
        ]),
    "msg-files-open": () =>
        done([write(), write("/workspace/docs/release-0.133.2.md"), text(ANSWER)]),
    "msg-image-load": () =>
        done([
            text(
                "Two shots.\n\n![Before](https://files.invalid/before.png) ![After](https://files.invalid/after.png)",
            ),
        ]),
    "msg-copied": () => done([text(ANSWER)]),
    "msg-feedback": () => done([read(), text(ANSWER)]),
    "msg-feedback-note": () => done([read(), text(ANSWER)]),
    "msg-user-hover": () => ({messages: manyTurns(2)}),
    "msg-user-long-open": () => ({messages: [user(long(12)), agent([text("Read.")])]}),
    "msg-table-wide": () =>
        done([text("Here are the customers.\n\n" + CSV + "\n\nThat is all of them.")]),
    "msg-table-expand": () => done([text(CSV)]),
    "msg-rich": () =>
        done([
            text(
                "## A long answer\n\nInline math $a^2+b^2=c^2$ and a very-long-unbroken-token-" +
                    "x".repeat(140) +
                    '.\n\n$$\\int_0^1 x^2 dx = 1/3$$\n\n```mermaid\ngraph LR; A[Pull requests] --> B[Notes]; B --> C[Release]\n```\n\n```json\n{"release": "0.133.2", "long": "' +
                    "value ".repeat(40) +
                    '"}\n```\n\n---\n\n<details><summary>More</summary>Hidden text</details>',
            ),
        ]),
    "run-fold-live": () => live([read(), tool("Bash", {command: "gh pr list --state merged"})]),
    "run-thoughts": () =>
        live([
            think(THOUGHT),
            read(),
            text("I have the format. Now I collect the pull requests."),
            tool("Bash", {command: "gh pr list --state merged"}),
        ]),
    "run-tail": () => live([text(long(14)), tool("Read", {file_path: "/workspace/CHANGELOG.md"})]),
    "run-answer-streaming": () =>
        live([
            think(THOUGHT),
            read(),
            bash(),
            text("The release notes for **0.133.2** are in `CHANGELOG", true),
        ]),
    "run-waiting": () => ({...live([read(), gate()]), busy: false, waiting: true}),
    "run-waiting-questions": () => live([read(), ask()], {busy: false, waiting: true}),
    "run-waiting-connect": () => ({...live([read(), connect()]), busy: false, waiting: true}),
    "run-waiting-secret": () => live([read(), sec("OPENAI_API_KEY")], {busy: false, waiting: true}),
    "run-waiting-tail": () => ({
        ...live([read(), text("The notes are ready to publish."), gate()]),
        busy: false,
        waiting: true,
    }),
    "run-resuming": () => ({
        ...live([
            read(),
            tool("Bash", {command: "git push"}, undefined, "approval-responded", {
                approval: {id: "x", approved: true},
            }),
        ]),
        busy: false,
        resuming: true,
    }),
    "run-stopping": () =>
        live([read(), tool("Bash", {command: "gh pr list"})], {run: {kind: "stopping"}}),
    "run-elsewhere": () => ({
        ...live([read(), tool("Bash", {command: "gh pr list"})]),
        busy: false,
        remote: true,
        run: {kind: "running", elsewhere: true},
    }),
    "run-scrolled": () => ({
        messages: [
            ...manyTurns(3),
            user(ASK),
            agent([text(long(16)), tool("Read", {file_path: "/workspace/CHANGELOG.md"})], {
                traceId: undefined,
            }),
        ],
        busy: true,
    }),
    "run-waiting-scrolled": () => ({
        messages: [
            ...manyTurns(3),
            user(ASK),
            agent([text(long(16)), gate()], {traceId: undefined}),
        ],
        waiting: true,
    }),
    "run-failed-scrolled": () => ({
        messages: [
            ...manyTurns(3),
            user(ASK),
            agent([text(long(16))], {runError: {message: "boom", code: "runner_error"}}),
        ],
    }),
    "run-jump": () => ({messages: manyTurns(5)}),
    "run-no-clock": () => done([read(), bash(), text(ANSWER)]),
    "run-settled": () => done([text("Yes. The composer sends on Enter again.")]),
    "run-step-tail": () =>
        live([
            read(),
            text("I have the format. Now I collect the pull requests."),
            tool("Bash", {command: "gh pr list --state merged"}),
        ]),
    "run-waiting-kinds": () => live([read(), conn("github")], {busy: false, waiting: true}),
    "run-jump-hover": () => ({messages: manyTurns(5)}),
    "act-closed": () => done([read(), bash(), write(), text(ANSWER)]),
    "act-live": () =>
        live([
            think(THOUGHT),
            read(),
            bash(),
            tool("Read", {file_path: "/workspace/docs/style.md"}),
        ]),
    "act-many": () =>
        done([
            ...Array.from({length: 12}, (_, i) =>
                tool("Read", {file_path: `/workspace/src/file-${i + 1}.ts`}, "ok"),
            ),
            text(ANSWER),
        ]),
    "act-nodes": () =>
        live(
            [
                read(),
                tool("mcp__github__CREATE_BRANCH", {name: "release"}, "ok", undefined, {
                    approval: {id: "x", approved: true},
                }),
                tool("mcp__linear__CREATE_ISSUE", {title: "Dock"}, undefined, "output-denied", {
                    approval: {id: "d", approved: false},
                }),
                ask("", {action: "accept", content: {release: "0.133.2", tone: "Short"}}),
                tool("WebSearch", {query: "semver"}, undefined, "output-error", {
                    errorText:
                        "DEFERRED_NOT_EXECUTED: Runs on the next turn, after you answer the approval.",
                }),
                tool("open_canvas", {file: "a"}, {status: "not_handled"}),
                tool(
                    "mcp__slack__SLACK_SEND_MESSAGE",
                    {channel: "#releases"},
                    undefined,
                    "approval-requested",
                    {approval: {id: "ap-2"}},
                ),
            ],
            {busy: false, waiting: true},
        ),
    "act-files": () =>
        done([
            write("/workspace/a.md"),
            write("/workspace/b.md"),
            write("/workspace/c.md"),
            write("/workspace/d.md"),
            write("/workspace/e.md"),
            text(ANSWER),
        ]),
    "act-answered": () =>
        live(
            [
                read(),
                tool("mcp__slack__SLACK_SEND_MESSAGE", {channel: "#releases"}, "ok", undefined, {
                    approval: {id: "x", approved: true},
                }),
                tool("mcp__linear__CREATE_ISSUE", {title: "Dock"}, undefined, "output-denied", {
                    approval: {id: "d", approved: false},
                }),
                ask("", {action: "accept", content: {release: "0.133.2", tone: "Short"}}),
                ask("", {action: "decline"}),
                ask("", ENDED),
                ask(),
            ],
            {busy: false, waiting: true},
        ),
    "act-mcp": () => done([text(ANSWER), mcp("Acme CRM", "auth_required", "custom/acme-crm")]),
    "act-mcp-own-sign-in": () =>
        done([mcp("linear", "sign_in_missing", "custom/linear"), text(ANSWER)]),
    "act-mcp-states": () =>
        done([read(), mcp("linear", "auth_required", "mcp:linear"), text(ANSWER)]),
    "act-connect": () =>
        live(
            [
                conn("figma", {connected: true}),
                conn(
                    "notion",
                    undefined,
                    {errorText: "DEFERRED_NOT_EXECUTED: later"},
                    "output-error",
                ),
                conn("slack", {connected: false, reason: "declined"}),
                conn("linear", {connected: false, reason: "The app refused the sign-in"}),
                conn("github"),
            ],
            {busy: false, waiting: true},
        ),
    "act-secret": () =>
        live(
            [
                sec("GITHUB_TOKEN", {status: "configured", env_var: "GITHUB_TOKEN"}),
                sec("LINEAR_API_KEY", {status: "skipped"}),
                sec("SLACK_TOKEN", ENDED),
                sec("OPENAI_API_KEY"),
            ],
            {busy: false, waiting: true},
        ),
    "act-mcp-many": () =>
        done([
            read(),
            mcp("linear", "auth_required", "mcp:linear"),
            mcp("notion", "failed", "mcp:notion"),
            text(ANSWER),
        ]),
    "act-open": () => done([think(THOUGHT), read(), bash(), write(), text(ANSWER)]),
    "act-step-open": () => done([think(THOUGHT), read(), bash(), write(), text(ANSWER)]),
    "act-thoughts": () =>
        done([
            think(THOUGHT),
            read(),
            text("I have the format. Now I collect the pull requests."),
            bash(),
            text(ANSWER),
        ]),
    "act-thought-live": () => live([read(), think(THOUGHT, true)]),
    "act-worked": () => done([read(), bash(), text(ANSWER)]),
    "chg-one": () => done([read(), edit(), text(ANSWER)]),
    "chg-many": () =>
        done([
            edit(),
            write("/workspace/docs/release-0.133.2.md"),
            edit("/workspace/package.json"),
            text(ANSWER),
        ]),
    "chg-md-diff": () =>
        done([
            text(
                "Here is the change I suggest. I did not apply it:\n\n```diff\n  ## v0.133\n- Docks: new approval shell.\n+ Docks: one shell for every request.\n```",
            ),
        ]),
    "chg-agent": () =>
        done([
            commit("output-available", {
                workflow_id: "w1",
                revision: {id: "r2", version: 3, workflow_id: "w1"},
            }),
            text("I changed the instructions to the short tone."),
        ]),
    "chg-saving": () => live([commit("input-available")]),
    "chg-conflict": () =>
        done([
            commit("output-available", {
                error: {code: "conflict", message: "The agent has a newer version."},
            }),
            text("The agent changed in the meantime."),
        ]),
    "chg-long": () =>
        done([
            write("/workspace/a.md"),
            tool(
                "Edit",
                {
                    file_path:
                        "/workspace/src/transcript/very/long/folder/name/TranscriptTimeline.tsx",
                    old_string: Array.from({length: 30}, (_, i) => `const before${i} = ${i}`).join(
                        "\n",
                    ),
                    new_string: Array.from(
                        {length: 44},
                        (_, i) =>
                            `const after${i} = ${i} // a longer comment that does not fit the width of the card at all`,
                    ).join("\n"),
                },
                "ok",
            ),
            text(ANSWER),
        ]),
    "chg-large": () =>
        done([
            write("/workspace/a.md"),
            tool(
                "Write",
                {
                    file_path: "/workspace/data/export.json",
                    content: Array.from({length: 9000}, (_, i) => `line ${i}`).join("\n"),
                },
                "ok",
            ),
            tool("Write", {file_path: "/workspace/logo.bin", content: "\u0000\u0001\u0002"}, "ok"),
            text(ANSWER),
        ]),
    "chg-failed": () =>
        done([tool("Edit", {file_path: "/workspace/CHANGELOG.md"}, "ok"), text(ANSWER)]),
    "chg-deleted": () => done([del("/workspace/old-notes.md"), edit(), text(ANSWER)]),
    "err-viewer": () => failed("provider_auth_failed", "The model provider rejected the key."),
    "err-key": () => failed("provider_auth_failed", "The model provider rejected the key."),
    "err-credits": fail(
        "wallet_balance_exhausted",
        "You have no credits left. Buy credits to keep going.",
    ),
    "err-starter": () => failed("starter_credits_exhausted", "You have used your starter credits."),
    "err-subscription": () =>
        failed("subscription_login_required", "Your Claude subscription sign-in has expired."),
    "err-rate": () =>
        failed("rate_limited", "The model provider is rate-limiting requests right now."),
    "err-network": () =>
        failed(undefined, "Could not reach Agenta. Check your connection and retry.", {
            transport: true,
        }),
    "err-setup": () => failed("agent_needs_setup", "This agent needs setup."),
    "err-generic": () =>
        failed(
            "runner_error",
            "Error: sandbox exited with code 137\n    at Runner.exec (runner.ts:212)\n    at async run (session.ts:88)",
        ),
    "err-after-steps": () =>
        failed("runner_error", "The sandbox closed.", {}, [
            read(),
            bash(),
            text("I have the format. Next are the pull requests."),
        ]),
    "err-older": () => ({
        messages: [
            ...failed("rate_limited", "The model provider is rate-limiting requests right now.")
                .messages,
            user("Try it again."),
            agent([read(), text(ANSWER)]),
        ],
    }),
    "err-stopped": () =>
        done(
            [
                text(
                    "The changelog stops at v0.132, so everything merged after the tag belongs here.",
                ),
                read(),
                text("The dock work spans six pull requests."),
                tool("Bash", {command: "gh pr list"}, undefined, "output-error", {
                    errorText: "aborted",
                }),
            ],
            ASK,
            {runStopped: true},
        ),
    "err-stopped-partial": () =>
        done([read(), text("The release notes for **0.133.2** are")], ASK, {runStopped: true}),
    "err-stopped-empty": () => done([], ASK, {runStopped: true, traceId: undefined}),
    "err-stop-failed": () =>
        live([read(), text("I have the format."), tool("Bash", {command: "gh pr list"})], {
            run: {
                kind: "stop_failed",
                failure: {
                    what: "stop",
                    reason: {text: "The server did not answer. Try again.", brief: "No answer"},
                    onRetry: () => undefined,
                },
            },
        }),
    "err-stop-finished": () =>
        live([read(), text("I have the format."), bash()], {
            run: {
                kind: "stop_failed",
                failure: {
                    what: "stop",
                    reason: {
                        text: "That run had already finished. This is a newer one.",
                        brief: "Already finished",
                    },
                },
            },
        }),
    "err-stop-unknown": () => ({messages: [user(ASK)], run: {kind: "stopping"}}),
    "err-plain": fail(undefined, "The model declined this request."),
    "err-model": fail(
        "provider_error",
        "The model provider refused the request (HTTP 404): The model `claude-x` does not exist.",
    ),
    "err-provider-credits": fail(
        "upstream_rejected",
        '402: {"message":"This request requires more credits. To increase, visit https://openrouter.ai/settings/credits","code":402}',
    ),
    "err-outage": fail(
        "upstream_error",
        "The model provider could not answer (HTTP 529): Overloaded. Try again in a moment.",
    ),
    "err-too-long": fail(
        "run_time_limit_reached",
        "The run reached its time limit of 30 minutes. Send a message to go on.",
    ),
    "err-too-many": fail(
        "concurrent_turns_limit",
        "Your Hobby plan allows 2 agents at a time, and 2 are running. We didn't start this request or charge you. Resend when one finishes, or upgrade to Pro for 10 at a time.",
    ),
    "ch-running": () => kids([row({kind: "running"})]),
    "ch-steps": () =>
        done([
            tool(
                "start_session",
                {agent: "a", message: "Audit"},
                mark("c1", "Design Audit Greeter"),
            ),
            tool(
                "send_session_message",
                {session_id: "c1", message: "Also check images"},
                mark("c1", "Design Audit Greeter"),
            ),
            tool("read_session", {session_id: "c1"}, mark("c1", "Design Audit Greeter", "Read of")),
            tool(
                "wait_for_sessions",
                {session_ids: ["c1", "c2"]},
                mark("c1", "Design Audit Greeter"),
            ),
            tool("cancel_session", {session_id: "c2"}, undefined, "output-error", {
                errorText: "not found",
            }),
            tool("start_session", {agent: "b", message: "Triage"}, undefined, "output-error", {
                errorText: "no agent",
            }),
            text("Both audits are running."),
        ]),
    "ch-update": () => ({
        messages: [
            user(ASK),
            agent([text("Started.")]),
            user("data", [], {childUpdate: {sessionId: "c9", turnId: null, status: "completed"}}),
            agent([text("The link check is done: 3 links are broken.")]),
        ],
    }),
    "ch-starting": () => ({
        ...live([read(), start("docs-reviewer")]),
        children: view([{kind: "loading", key: "a"}]),
    }),
    "ch-done": () =>
        kids([row({kind: "done"}), row({kind: "running"}, "Draft the email", "Writer", "s2")]),
    "ch-needs-you": () => kids([row({kind: "needs_approval"})]),
    "ch-needs-open": () => kids([row({kind: "asked"})]),
    "ch-lost": () => kids([row({kind: "lost"})]),
    "ch-failed": () => kids([row({kind: "failed"})]),
    "ch-stopped": () => kids([row({kind: "cancelled"})]),
    "ch-stale": () => kids([row({kind: "stale", minutes: 12})]),
    "ch-untitled": () => kids([row({kind: "running"}, null, null)]),
    "ch-unavailable": () => kids([{kind: "unavailable", key: "a"}]),
    "ch-private": () => kids([row({kind: "private"}, "Check the links", null)]),
    "ch-many": () =>
        kids(
            ["running", "done", "done", "needs_approval", "failed", "cancelled"].map((k, i) =>
                row(
                    {kind: k} as ChildSessionState,
                    i === 1
                        ? "Compare every claim in the release notes with the merged pull requests and the changelog"
                        : `Session ${i + 1}`,
                    "Docs reviewer",
                    `s${i}`,
                ),
            ),
        ),
    "ch-wait-all": () => ({
        ...live([
            start("docs-reviewer", "started"),
            tool("wait_for_sessions", {session_ids: ["s1", "s2"]}),
        ]),
        children: view([
            row({kind: "running"}),
            row({kind: "done"}, "Draft the email", "Writer", "s2"),
        ]),
    }),
    "ch-report": () => ({
        messages: [
            user(ASK),
            agent([start("docs-reviewer", "started"), text(REPORT)]),
            user("data", [], {childUpdate: {sessionId: "s1", turnId: null, status: "completed"}}),
            agent([read(), text("The link check is done: 3 links are broken.")]),
        ],
        children: view([row({kind: "done"})]),
    }),
    "ch-report-failed": () => ({
        messages: [
            user(ASK),
            agent([text("Started.")]),
            user("data", [], {childUpdate: {sessionId: "c9", turnId: null, status: "failed"}}),
            agent([text("The check failed. I try it again.")]),
        ],
    }),
    "ch-report-live": () => ({
        messages: [
            user(ASK),
            agent([start("docs-reviewer", "started"), text(REPORT)]),
            user("data", [], {childUpdate: {sessionId: "s1", turnId: null, status: "completed"}}),
            agent([tool("read_session", {session_id: "s1"})], {traceId: undefined}),
        ],
        busy: true,
        children: view([row({kind: "done"})]),
    }),
    "ch-steps-live": () => ({
        ...live([
            start("docs-reviewer", "started"),
            tool("send_session_message", {session_id: "s1", message: "Also check images"}),
        ]),
        children: view([row({kind: "running"})]),
    }),
    "ro-reconnecting": () =>
        live([read(), tool("Bash", {command: "gh pr list"})], {
            run: {kind: "reconnecting", running: true},
        }),
    "ro-reconnecting-idle": () => ({
        ...done([read(), text(ANSWER)]),
        run: {kind: "reconnecting", running: false},
    }),
    "q-sent-many": () => ({
        messages: [
            user(
                "> Tables in answers scroll sideways.\n\nMake this one shorter.\n\n> Approvals stay in place while you scroll.\n\nName the dock.\n\nAlso add a link.",
            ),
            agent([text("Done.")]),
        ],
    }),
} satisfies Record<string, () => TranscriptState>
