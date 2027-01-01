import type {ReactNode} from "react"

import type {DockAccess, DockEntry} from "@agenta/chat/dock"

/** `@agenta/chat/dock` for host tests: the stack draws every entry, each dock a marker. */
const readOnly = (access: DockAccess) => (access.kind === "can-answer" ? "false" : "true")

export const dockModuleMock = () => ({
    DEFAULT_DOCK_FEATURES: {
        alwaysAllow: true,
        scopeSegment: true,
        childApprovals: true,
        batchApprovals: true,
        details: true,
        phoneSheet: true,
    },
    DockFeaturesProvider: ({children}: {children: ReactNode}) => children,
    DockStack: ({entries}: {entries: DockEntry[]}) => (
        <div data-testid="dock-stack">
            {entries.map((entry) => (
                <div key={entry.key}>{entry.render()}</div>
            ))}
        </div>
    ),
    // A wide window: the docks stand above the composer.
    useDockFoot: () => ({
        place: "both",
        onWaiting: () => undefined,
        show: () => undefined,
        reply: () => undefined,
        bringBack: () => undefined,
    }),
    useApprovalDockIdentity: () => ({name: "Tool", mark: null}),
    useApprovalDockKey: () => "approval",
    AgentMark: () => null,
    SecretMark: () => null,
    ConnectRequestMark: () => null,
    connectRequestName: () => "App",
    secretRequestName: () => "Secret",
    // A dock that answers whatever it is told to: the guard must not depend on it hiding buttons.
    ApprovalDock: ({
        access,
        respond,
        respondAll,
    }: {
        access: DockAccess
        respond: (id: string, approved: boolean) => Promise<void>
        respondAll: (ids: string[], approved: boolean) => Promise<void>
    }) => (
        <div data-testid="approval-card" data-read-only={readOnly(access)}>
            <button
                data-testid="approve"
                onClick={() =>
                    access.kind === "can-answer" ? void respond("gate-1", true) : undefined
                }
            />
            <button
                data-testid="approve-all"
                onClick={() =>
                    access.kind === "can-answer" ? void respondAll(["gate-1"], true) : undefined
                }
            />
        </div>
    ),
    QueueDock: ({children}: {children: ReactNode}) => children,
    QuestionDock: ({access}: {access: DockAccess}) => (
        <div data-testid="elicitation-dock" data-read-only={readOnly(access)} />
    ),
    SecretDock: ({access}: {access: DockAccess}) => (
        <div data-testid="secret-dock" data-read-only={readOnly(access)} />
    ),
    ConnectionDock: ({access}: {access: DockAccess}) => (
        <div data-testid="connection-dock" data-read-only={readOnly(access)} />
    ),
    ProviderKeyDock: () => <div data-testid="provider-key-dock" />,
})
