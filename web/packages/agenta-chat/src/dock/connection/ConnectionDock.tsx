import {useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {useConnectFlow} from "@agenta/entity-ui/clientTools"
import {richText, useT} from "@agenta/i18n"
import connectionDockCatalog from "@agenta/i18n/catalogs/chat.connectionDock"
import {declinedConnectOutput} from "@agenta/shared/clientTools"
import {
    DockBanner,
    ScopeSegment,
    defaultDockScope,
    scopeSheetItems,
    useDockPhone,
    type DockScope,
} from "@agenta/ui/dock"
import {Spinner} from "@agenta/ui/ui"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {useAccessFooter} from "../access"
import {DockShell, type DockAction} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot, useSelfClose, useSettleAnswer} from "../slot"
import type {DockAccess} from "../types"

import {AppMark} from "./marks"

export interface ConnectionDockProps {
    meta: ClientToolMeta
    settle: ClientToolOutputHandler
    /** The agent is shared with the project: the scope defaults to Project. */
    agentShared: boolean
    /** The project lets people connect their own accounts (the Only you scope exists). */
    personalAccounts: boolean
    /** The viewer has edit_tools. */
    canConnect: boolean
    /** Its place among the apps the agent asked for together ("1 of 3"). */
    position?: {index: number; total: number}
    access: DockAccess
}

/** The dock for an app the agent needs a sign-in for (`request_connection` with an integration). */
export const ConnectionDock = ({
    meta,
    settle,
    agentShared,
    personalAccounts,
    canConnect,
    position,
    access,
}: ConnectionDockProps) => {
    const t = useT(connectionDockCatalog)
    const slot = useDockSlot()
    const phone = useDockPhone()
    const features = useDockFeatures()
    const [chosenScope, setScope] = useState<DockScope>(() => defaultDockScope(agentShared))
    const scope: DockScope = personalAccounts ? chosenScope : "project"
    const flow = useConnectFlow(meta, scope)
    const {integration, slug, label: name, logo, phase, problem, modeResolving} = flow

    const answer = useSettleAnswer(meta, settle)
    const answerConnected = useCallback(
        () =>
            answer(
                {connected: true, integration, slug},
                {outcome: t("chat.connectionDock.connected")},
            ),
        [answer, integration, slug, t],
    )
    const skip = () =>
        answer(declinedConnectOutput(meta.input) as Record<string, unknown>, {
            outcome: t("chat.connectionDock.notConnected"),
        })

    // A connection that lands closes the dock; a failed answer brings it back with Try again.
    const answered = useRef(false)
    useEffect(() => {
        if (phase !== "connected" || answered.current) return
        answered.current = true
        void answerConnected()
    }, [phase, answerConnected])

    // Connected somewhere else: say so, then answer for the user.
    const lost = flow.connectedElsewhere
    useSelfClose(
        lost,
        () =>
            settle({
                toolName: meta.toolName,
                toolCallId: meta.toolCallId,
                output: {connected: true, integration, slug},
            }),
        t("chat.connectionDock.connected"),
    )

    const connecting = phase === "connecting"
    useEffect(() => {
        slot.setActivity(connecting ? t("chat.connectionDock.activity") : null)
    }, [connecting, slot, t])

    const showScope = personalAccounts && canConnect && features.scopeSegment
    const metaLine = [
        personalAccounts ? null : t("chat.connectionDock.forThisProject"),
        position && position.total > 1
            ? t("chat.connectionDock.position", {index: position.index, total: position.total})
            : null,
    ]
        .filter(Boolean)
        .join(" · ")
    const header = {
        mark: <AppMark logo={logo} pulse={modeResolving} />,
        title: name,
        meta: metaLine || undefined,
    }

    const skipAction: DockAction = {
        label: t("chat.connectionDock.skip"),
        role: "dismiss",
        variant: "ghost",
        onPress: () => void skip(),
    }

    // An answer that did not land: Try again sends the same answer when the app is connected.
    const retryAnswer = phase === "connected" && Boolean(slot.failure)
    const primary: DockAction = {
        label:
            problem?.kind === "failed" || retryAnswer
                ? t("chat.connectionDock.tryAgain")
                : t("chat.connectionDock.connectApp", {name}),
        role: "primary",
        disabled: modeResolving,
        icon: modeResolving ? <Spinner size="small" /> : undefined,
        onPress: () => void (retryAnswer ? answerConnected() : flow.runConnect()),
    }

    const footer = useAccessFooter(access, [skipAction, primary])

    if (lost) {
        return (
            <DockShell
                {...header}
                ended={{
                    tag: t("chat.connectionDock.lostTag"),
                    line: t("chat.connectionDock.lostLine", {name}),
                }}
            />
        )
    }

    const body = (
        <p className="m-0 [text-wrap:pretty]">
            {richText(
                t(phone ? "chat.connectionDock.bodyPhone" : "chat.connectionDock.body", {name}),
                {name: (text) => <span className="font-medium">{text}</span>},
            )}
            {showScope && scope === "project" && agentShared
                ? ` ${t("chat.connectionDock.bodyShared")}`
                : null}
        </p>
    )

    if (footer.lock || !canConnect) {
        return (
            <DockShell
                {...header}
                lock={
                    footer.lock ?? {
                        line: t("chat.connectionDock.locked", {name}),
                        action: skipAction,
                    }
                }
            >
                {body}
            </DockShell>
        )
    }

    let {footerStart, actions = []} = footer
    if (footer.canAnswer && connecting) {
        footerStart = (
            <>
                <Spinner size="small" />
                <span className="min-w-0 truncate">{t("chat.connectionDock.waiting")}</span>
                <button
                    type="button"
                    onClick={flow.reopen}
                    className="shrink-0 cursor-pointer rounded-sm border-0 bg-transparent p-0 font-[inherit] text-meta text-link underline underline-offset-4 focus-ring"
                >
                    {t("chat.connectionDock.openAgain")}
                </button>
            </>
        )
        actions = [{label: t("chat.connectionDock.cancel"), role: "dismiss", onPress: flow.cancel}]
    }

    let banner: ReactNode = undefined
    if (problem && !slot.failure) {
        banner =
            problem.kind === "cancelled" ? (
                <DockBanner tone="info">{t("chat.connectionDock.cancelled", {name})}</DockBanner>
            ) : (
                <DockBanner tone="error">
                    {problem.kind === "blocked"
                        ? t("chat.connectionDock.blocked")
                        : problem.kind === "timeout"
                          ? t("chat.connectionDock.timeout")
                          : problem.detail
                            ? t("chat.connectionDock.failedDetail", {name, detail: problem.detail})
                            : t("chat.connectionDock.failed", {name})}
                </DockBanner>
            )
    }

    const sheet = showScope ? scopeSheetItems(scope, setScope) : undefined

    return (
        <DockShell
            {...header}
            headerEnd={
                showScope ? (
                    <ScopeSegment value={scope} onChange={setScope} disabled={connecting} />
                ) : undefined
            }
            sheet={connecting ? undefined : sheet}
            banner={banner}
            footerStart={footerStart}
            actions={actions}
        >
            {body}
        </DockShell>
    )
}
