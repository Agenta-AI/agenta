/** What a child session does, as its parent chat knows it. */
export type ChildSessionState =
    | {kind: "starting"}
    | {kind: "running"}
    | {kind: "done"}
    | {kind: "needs_approval"}
    | {kind: "asked"}
    | {kind: "failed"}
    | {kind: "cancelled"}
    | {kind: "lost"}
    /** It runs, but nothing came from it for a while. */
    | {kind: "stale"; minutes: number}
    /** The reader may not open its agent. */
    | {kind: "private"}

export type ChildSession =
    /** The call is out and no session exists yet: a placeholder with the row's size. */
    | {kind: "loading"; key: string}
    | {kind: "unavailable"; key: string}
    | {
          kind: "session"
          key: string
          sessionId: string
          /** Null while the session has no name. */
          title: string | null
          /** Null while the agent's name loads, and for the chat's own agent. */
          agent: string | null
          state: ChildSessionState
          onOpen?: () => void
      }

export interface ChildSessionsView {
    /** The sessions a turn's calls started, in call order. */
    startedBy: (parts: readonly unknown[]) => ChildSession[]
    /** The session has a row in this chat, so its update needs no line of its own. */
    hasRow: (sessionId: string) => boolean
}
