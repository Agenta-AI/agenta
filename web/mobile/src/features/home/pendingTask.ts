import {markSessionFresh} from "@agenta/chat/state"
import {registerLocalSessionAtom} from "@agenta/entities/session"
import type {FileUIPart} from "ai"
import {atom} from "jotai"

export interface PendingTask {
    /**
     * The agent to run it with — the session has no turns yet, so nothing else can name it. A
     * builder chat holds the builder's slug: the builder page runs it with its own revision.
     */
    agentId: string
    text: string
    /** The text the model reads, when it differs from `text` (the builder chat's context line). */
    executionText?: string
    parts?: FileUIPart[]
    delivery?: "sending" | "failed"
    /** Not sent because the model checks did not answer in time; it goes out once they do. */
    waitedOut?: boolean
}

/**
 * The Home composer's hand-off to the chat screen, keyed by the session id Home minted.
 *
 * A brand-new session exists only on this device until its first turn lands, so the message
 * cannot be sent from Home — the conversation engine mounts on the chat route and owns the
 * transport. Home stashes the task here and navigates; the chat screen sends it once and
 * clears the slot.
 */
export const pendingTasksAtom = atom<Record<string, PendingTask>>({})

export const stashPendingTaskAtom = atom(
    null,
    (get, set, {sessionId, task}: {sessionId: string; task: PendingTask}) => {
        // A session whose first message waits here is one this browser is creating: it has no
        // row yet, so it must not wait for a sharing state that cannot exist.
        markSessionFresh(sessionId)
        set(pendingTasksAtom, {...get(pendingTasksAtom), [sessionId]: task})
    },
)

export const takePendingTaskAtom = atom(null, (get, set, sessionId: string) => {
    const tasks = get(pendingTasksAtom)
    const task = tasks[sessionId]
    if (!task) return null
    const {[sessionId]: _taken, ...rest} = tasks
    set(pendingTasksAtom, rest)
    return task
})

export const failPendingTaskAtom = atom(null, (get, set, sessionId: string) => {
    const tasks = get(pendingTasksAtom)
    const task = tasks[sessionId]
    if (task && task.delivery !== "sending") {
        set(pendingTasksAtom, {
            ...tasks,
            [sessionId]: {...task, delivery: "failed", waitedOut: true},
        })
    }
})

/**
 * The chat screen of a session closed while its task was not on its way. A held task (the
 * transcript, the vault or the needs-setup check had not answered) has nothing left to send it, so it
 * waits as failed, which the chat screen offers again with a retry. A held or failed task keeps
 * the session listed in the rail, the user's only way back to a session the server does not know.
 * A task already sending is left to its own send.
 */
export const leaveHeldTaskAtom = atom(
    null,
    (get, set, {sessionId, projectId}: {sessionId: string; projectId: string}) => {
        const tasks = get(pendingTasksAtom)
        const task = tasks[sessionId]
        if (!task || task.delivery === "sending") return
        if (!task.delivery) {
            set(pendingTasksAtom, {...tasks, [sessionId]: {...task, delivery: "failed"}})
        }
        set(registerLocalSessionAtom, {
            sessionId,
            projectId,
            agentId: task.agentId,
            name: task.text,
        })
    },
)

export const sendPendingTaskAtom = atom(
    null,
    async (
        get,
        set,
        {
            sessionId,
            send,
            retry = false,
        }: {
            sessionId: string
            send: (task: PendingTask) => Promise<void>
            retry?: boolean
        },
    ) => {
        const task = get(pendingTasksAtom)[sessionId]
        if (!task || task.delivery === "sending" || (task.delivery === "failed" && !retry)) return
        const {waitedOut: _waitedOut, ...unsent} = task
        const sending: PendingTask = {...unsent, delivery: "sending"}
        set(pendingTasksAtom, {...get(pendingTasksAtom), [sessionId]: sending})
        // A refused message is the conversation's to keep, so the slot empties either way.
        try {
            await send(sending)
        } finally {
            const tasks = get(pendingTasksAtom)
            if (tasks[sessionId] === sending) {
                const {[sessionId]: _sent, ...rest} = tasks
                set(pendingTasksAtom, rest)
            }
        }
    },
)
