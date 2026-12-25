import {useEffect, useMemo, useState} from "react"

import {type AppAccess, type FsRequest, type MockHtmlAppHostOptions} from "@agenta/entities/drive"
import {
    DriveToolbar,
    KIT_CSS,
    RunView,
    accessLabel,
    resolveHostKitTokens,
} from "@agenta/entity-ui/drive"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {
    APP_DIR,
    BOARD_APP,
    BOARD_APP_NO_DATA,
    BROKEN_APP,
    SITE,
    SITE_DIR,
    createStoryHost,
    fixtureIo,
    type StoryHost,
} from "../../../fixtures/htmlApp"

/**
 * The Run tab on the mock host: the states a reviewer cannot click into on a live drive —
 * read-only vs read-write, a bridge rejection and a script error on the badge, a conflict
 * retried, the agent editing a file underneath the app, a sibling-page navigation with the back
 * stack, `not_found` data, `too_large`.
 *
 * The app in the iframe runs on the real stub against the mock host. The driver buttons send what
 * the stub would (`host.handle(FsRequest)`, a nav href, a script error) so each state is one click
 * away. The controls portal into the drive's real file toolbar (`DriveToolbar`, row 2), and the
 * mock host hands the app the same kit tokens the real host does. Stories that only show a state
 * seed it on mount and draw no driver row, so the capture is the Files pane content alone.
 */
const meta = {
    title: "@agenta/entity-ui/Drive/HtmlApp/RunView",
    component: RunView,
    parameters: {layout: "padded"},
    tags: ["!autodocs"],
} satisfies Meta<typeof RunView>

export default meta
type Story = StoryObj<typeof meta>

const Frame = ({children}: {children: React.ReactNode}) => (
    <div className="flex h-[440px] w-[760px] flex-col overflow-hidden rounded-lg border border-solid border-colorBorderSecondary bg-colorBgContainer">
        {children}
    </div>
)

const FILE_ACTIONS = {
    onRename: () => undefined,
    renameTo: async () => true,
    validateName: () => null,
    onDuplicate: () => undefined,
    onDelete: () => undefined,
}

let nextId = 1
const req = (method: FsRequest["method"], path: string, body?: string, force?: boolean) =>
    ({v: 1, id: nextId++, method, path, body, force}) as FsRequest

interface DriverAction {
    label: string
    run: (host: StoryHost) => void | Promise<unknown>
}

/** A RunView on a fresh story host, with buttons that stand in for the stub. */
const RunStory = ({
    files,
    dir = APP_DIR,
    entry = "index.html",
    grant = "read",
    actions = [],
    latencyMs,
    failWith,
    seedErrors,
    afterMount,
    driver = true,
}: {
    files: Record<string, string>
    dir?: string
    entry?: string
    grant?: AppAccess
    actions?: DriverAction[]
    latencyMs?: number
    failWith?: MockHtmlAppHostOptions["failWith"]
    /** Run once after mount — the story opens already showing the state. */
    seedErrors?: (host: StoryHost) => void
    /**
     * Run once the frame is up, for a state that a driver button would raise: the story opens
     * showing it, with no driver row. `waitForApp` waits for the app's first bridge call, so a
     * message to the app reaches it.
     */
    afterMount?: {run: (host: StoryHost) => void; waitForApp?: boolean}
    /** The driver buttons and their log under the frame; off for stories that only show a state. */
    driver?: boolean
}) => {
    const host = useMemo(() => {
        // The real host sends the page's kit tokens in its hello; without them the stub clears
        // the assembled tokens and the kit falls back to the browser's defaults.
        const h = createStoryHost(files, {
            grant,
            dir,
            latencyMs,
            failWith,
            tokens: resolveHostKitTokens(),
        })
        seedErrors?.(h)
        return h
        // Fixtures are static per story.
    }, [])
    const io = useMemo(() => fixtureIo(host, dir), [host, dir])
    const [log, setLog] = useState<string[]>([])
    const [changed, setChanged] = useState<string[]>([])
    const [slot, setSlot] = useState<HTMLDivElement | null>(null)
    // What `useChangedHint` does in the drive: the host's `changed` paths feed the pill.
    useEffect(() => host.onChanged?.(setChanged), [host])
    useEffect(() => {
        if (!afterMount) return
        const timer = window.setInterval(() => {
            if (afterMount.waitForApp && host.log.length === 0) return
            window.clearInterval(timer)
            afterMount.run(host)
        }, 100)
        return () => window.clearInterval(timer)
        // Once per story mount.
    }, [host])

    const run = async (action: DriverAction) => {
        const before = host.log.length
        await action.run(host)
        const lines = host.log.slice(before).map((r) => `${r.method} ${r.path}`)
        setLog((prev) => [...prev, `▸ ${action.label}`, ...lines].slice(-8))
    }

    return (
        <div className="flex flex-col gap-3 text-xs">
            <Frame>
                <DriveToolbar
                    variant="other"
                    path={`${dir}/${entry}`}
                    actions={FILE_ACTIONS}
                    appView={{
                        code: false,
                        onToggle: () => undefined,
                        access: {label: accessLabel(grant), onOpen: () => undefined},
                    }}
                    controlsRef={setSlot}
                />
                <RunView
                    host={host}
                    dir={dir}
                    entryPath={`${dir}/${entry}`}
                    entryContent={files[entry] ?? ""}
                    io={io}
                    kitCss={KIT_CSS}
                    changedPaths={changed}
                    onReload={() => setChanged([])}
                    onNavigate={(p) => setLog((prev) => [...prev, `→ drive: ${p}`].slice(-8))}
                    controlsContainer={slot}
                />
            </Frame>
            {driver && actions.length > 0 ? (
                <div className="flex w-[760px] flex-wrap items-start gap-2">
                    {actions.map((a) => (
                        <button
                            key={a.label}
                            type="button"
                            onClick={() => void run(a)}
                            className="cursor-pointer rounded border border-solid border-colorBorder bg-colorBgContainer px-2 py-1 text-xs text-colorText hover:bg-colorFillTertiary"
                        >
                            {a.label}
                        </button>
                    ))}
                    {log.length > 0 ? (
                        <pre className="m-0 w-full whitespace-pre-wrap rounded bg-colorFillQuaternary p-2 font-mono text-[11px] text-colorTextSecondary">
                            {log.join("\n")}
                        </pre>
                    ) : null}
                </div>
            ) : null}
        </div>
    )
}

/** Acceptance: a read grant — reads land, a write is refused with `read_only`. */
export const RunningReadOnly: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read"
            driver={false}
            actions={[
                {label: "Read board.json", run: (h) => h.handle(req("readJSON", "board.json"))},
                {
                    label: "Write board.json (refused)",
                    run: (h) => h.handle(req("writeJSON", "board.json", "{}")),
                },
            ]}
        />
    ),
}

/** No file access (never asked, or refused) — every call fails `unavailable`. */
export const RunningNoAccess: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="none"
            driver={false}
            actions={[
                {
                    label: "Read board.json (refused)",
                    run: (h) => h.handle(req("readJSON", "board.json")),
                },
            ]}
        />
    ),
}

/** Acceptance: a read-write grant — writes land. */
export const RunningReadWrite: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read-write"
            actions={[
                {label: "Read board.json", run: (h) => h.handle(req("readJSON", "board.json"))},
                {
                    label: "Write board.json",
                    run: (h) =>
                        h.handle(req("writeJSON", "board.json", '{"columns":[],"cards":[]}')),
                },
                {label: "List app dir", run: (h) => h.handle(req("list", ""))},
            ]}
        />
    ),
}

/** Acceptance: the error badge — a bridge rejection and a script error, expandable, copyable. */
export const ErrorStrip: Story = {
    render: () => (
        <RunStory
            files={BROKEN_APP}
            grant="read"
            driver={false}
            seedErrors={(h) => {
                void h.handle(req("write", "notes.txt", "x"))
                h.emitError({
                    kind: "script",
                    message: "Uncaught Error: boom on load",
                    line: 8,
                })
            }}
            actions={[
                {
                    label: "Another bridge rejection (scope)",
                    run: (h) => h.handle(req("read", "../secrets.env")),
                },
                {
                    label: "Another script error",
                    run: (h) =>
                        h.emitError({kind: "script", message: "x is not defined", line: 12}),
                },
            ]}
        />
    ),
}

/** Acceptance: a conflict — the agent edited `board.json` after the app read it; the app's write
 * gets `conflict`, re-reads, and the retry succeeds. */
export const ConflictRetried: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read-write"
            actions={[
                {
                    label: "1. App reads board.json",
                    run: (h) => h.handle(req("readJSON", "board.json")),
                },
                {
                    label: "Agent writes board.json underneath",
                    run: (h) => h.externalWrite("board.json", '{"columns":[],"cards":[]}'),
                },
                {
                    label: "2. App writes (conflict)",
                    run: (h) => h.handle(req("writeJSON", "board.json", '{"cards":[1]}')),
                },
                {label: "3. App re-reads", run: (h) => h.handle(req("readJSON", "board.json"))},
                {
                    label: "4. App writes again (ok)",
                    run: (h) => h.handle(req("writeJSON", "board.json", '{"cards":[1]}')),
                },
            ]}
        />
    ),
}

/** Acceptance: `changed` hint pending — the drive moved underneath the app; the toolbar offers
 * Reload, and the mock queues the `changed` message for the iframe. */
export const ChangedHintPending: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read"
            actions={[
                {
                    label: "Agent writes board.json underneath",
                    run: (h) =>
                        h.externalWrite(
                            "board.json",
                            JSON.stringify({
                                columns: [{id: "new", title: "From the agent"}],
                                cards: [{id: "n1", column: "new", title: "Fresh card"}],
                            }),
                        ),
                },
            ]}
        />
    ),
}

/** Acceptance: navigation inside the app dir — `guide.html` is fetched, assembled and shown with a
 * "‹ back" control; a link outside the dir goes to the drive (logged below). */
export const NavigationBackStack: Story = {
    render: () => (
        <RunStory
            files={SITE}
            dir={SITE_DIR}
            grant="read"
            actions={[
                {label: "App clicks guide.html", run: (h) => h.emitNav("guide.html")},
                {label: "App clicks index.html", run: (h) => h.emitNav("index.html")},
                {label: "App clicks ../notes.md (outside)", run: (h) => h.emitNav("../notes.md")},
                {label: "App clicks #top (ignored)", run: (h) => h.emitNav("#top")},
            ]}
        />
    ),
}

/** The `changed` hint as the Files pane shows it: the agent wrote board.json under the running
 * app, and the toolbar offers Reload. No driver row. */
export const ChangedHintShown: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read"
            driver={false}
            afterMount={{
                waitForApp: true,
                run: (h) =>
                    h.externalWrite(
                        "board.json",
                        JSON.stringify({
                            columns: [{id: "new", title: "From the agent"}],
                            cards: [{id: "n1", column: "new", title: "Fresh card"}],
                        }),
                    ),
            }}
        />
    ),
}

/** The back stack as the Files pane shows it: the app opened `guide.html` inside its dir, and the
 * toolbar shows "‹ back". No driver row. */
export const NavigationBackShown: Story = {
    render: () => (
        <RunStory
            files={SITE}
            dir={SITE_DIR}
            grant="read"
            driver={false}
            afterMount={{run: (h) => h.emitNav("guide.html")}}
        />
    ),
}

/** Acceptance: `not_found` data — the board without `board.json` shows its own empty state, and
 * the read is reported on the error badge. */
export const NotFoundData: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP_NO_DATA}
            grant="read"
            seedErrors={(h) => void h.handle(req("readJSON", "board.json"))}
        />
    ),
}

/** Acceptance: `too_large` — a read over the 4 MB cap. */
export const TooLarge: Story = {
    render: () => (
        <RunStory
            files={BOARD_APP}
            grant="read"
            failWith={{read: "too_large"}}
            seedErrors={(h) => void h.handle(req("read", "board.json"))}
            actions={[{label: "Read again", run: (h) => h.handle(req("read", "board.json"))}]}
        />
    ),
}
