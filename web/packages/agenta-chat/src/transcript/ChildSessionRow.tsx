import type {ComponentType} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import sessionsStatusCatalog from "@agenta/i18n/catalogs/sessions.status"
import {SimpleTooltip} from "@agenta/ui/composed"
import {cn, LIFT} from "@agenta/ui/styles"
import {SkeletonBlock, Spinner} from "@agenta/ui/ui"
import {
    CheckCircle,
    Hourglass,
    LockSimple,
    Question,
    StopCircle,
    WarningCircle,
    type IconProps,
} from "@phosphor-icons/react"

import type {ChildSession, ChildSessionState} from "./childSessions"

const PulseDots = () => (
    <span className="ag-pulse-dots">
        <i />
        <i />
        <i />
    </span>
)

const GLYPHS = {
    done: CheckCircle,
    needs_approval: Hourglass,
    asked: Hourglass,
    failed: WarningCircle,
    lost: Question,
    cancelled: StopCircle,
    private: LockSimple,
} as const satisfies Partial<Record<ChildSessionState["kind"], ComponentType<IconProps>>>

const Mark = ({state}: {state: ChildSessionState}) => {
    switch (state.kind) {
        case "starting":
            return <Spinner className="size-3.5" />
        case "running":
        case "stale":
            return <PulseDots />
        default: {
            const Glyph = GLYPHS[state.kind]
            return <Glyph size={14} />
        }
    }
}

const STATE_KEYS = {
    starting: "chat.transcript.childRunning",
    running: "chat.transcript.childRunning",
    done: "chat.transcript.childDone",
    needs_approval: "chat.transcript.childApproval",
    asked: "chat.transcript.childAsked",
    failed: "chat.transcript.childFailed",
    cancelled: "chat.transcript.childCancelled",
    lost: "chat.transcript.childLost",
    stale: "chat.transcript.childStale",
    private: "chat.transcript.childPrivate",
} as const satisfies Record<ChildSessionState["kind"], string>

const Connector = () => (
    <span
        aria-hidden
        className="mb-2 ml-1 size-3.5 shrink-0 self-center rounded-bl-lg border-0 border-b border-l border-solid border-border-strong"
    />
)

// The whole row width, with the small radius: it hovers as the composer menu rows do (ROW-HOVER).
const ROW =
    "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-sm border-0 bg-transparent pr-2 text-left text-label"

/** A session this chat started: one quiet link. It says its state with a mark, never with words. */
export const ChildSessionRow = ({child}: {child: ChildSession}) => {
    const t = useT(chatTranscriptCatalog, sessionsStatusCatalog)
    if (child.kind === "loading")
        return (
            <div aria-hidden className={ROW}>
                <Connector />
                <SkeletonBlock active className="ml-6 h-3 w-40 rounded-control-sm" />
            </div>
        )
    if (child.kind === "unavailable")
        return (
            <div className={cn(ROW, "text-muted-foreground")}>
                <Connector />
                <span className="flex size-[18px] shrink-0 items-center justify-center">
                    <WarningCircle aria-hidden size={14} />
                </span>
                <span className={cn("min-w-0 truncate", LIFT.label)}>
                    {t("chat.transcript.childUnavailable")}
                </span>
            </div>
        )
    const title = child.title ?? t("sessions.status.untitledSession")
    const status = t(STATE_KEYS[child.state.kind], {
        count: child.state.kind === "stale" ? child.state.minutes : 0,
    })
    const body = (
        <>
            <Connector />
            <span
                key={child.state.kind}
                aria-hidden
                className="ag-fade-in flex size-[18px] shrink-0 items-center justify-center text-muted-foreground"
            >
                <Mark state={child.state} />
            </span>
            <span
                className={cn(
                    "min-w-0 truncate",
                    LIFT.label,
                    child.state.kind === "cancelled" ? "text-muted-foreground" : "text-foreground",
                )}
            >
                {title}
            </span>
            {/* A narrow column keeps its width for the title. */}
            {child.agent ? (
                <span
                    className={cn(
                        "ml-0.5 hidden shrink-0 text-meta text-muted-foreground @[608px]:inline",
                        LIFT.meta,
                    )}
                >
                    {child.agent}
                </span>
            ) : null}
        </>
    )
    return (
        <SimpleTooltip title={status} side="top">
            {child.onOpen ? (
                <button
                    type="button"
                    aria-label={t("chat.transcript.openChild", {name: title, status})}
                    onClick={child.onOpen}
                    className={cn(ROW, "ag-menu-row focus-ring cursor-pointer")}
                >
                    {body}
                </button>
            ) : (
                <div
                    tabIndex={0}
                    role="group"
                    aria-label={t("chat.transcript.openChild", {name: title, status})}
                    className={cn(ROW, "ag-menu-row focus-ring")}
                >
                    {body}
                </div>
            )}
        </SimpleTooltip>
    )
}
