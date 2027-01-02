import type {ReactNode} from "react"

import {useAutomations} from "@agenta/automation-ui"
import {AgentMark} from "@agenta/chat/dock"
import {richText, useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {IconTile} from "@agenta/ui/composed"
import {AutomationIcon} from "@agenta/ui/icons"
import {ChatsIcon, CodeIcon} from "@phosphor-icons/react"
import Link from "next/link"

import {useCallingSession} from "../agent-layout/useCallingSession"
import {sentAtLabel} from "../builder/sentAtLabel"

import {ChatDivider, DIVIDER_NAME} from "./ChatDivider"
import {chatOriginOf, type ChatOrigin} from "./chatOrigin"
import {useSessionHeader} from "./useSessionHeader"

// The name's dotted line turns solid on hover and on keyboard focus; focus has no ring.
const LINK =
    "group/og inline-flex min-w-0 max-w-full items-center gap-2 text-inherit no-underline outline-none"
const NAME = "font-medium text-foreground"
const LINKED_NAME = `${NAME} underline decoration-border decoration-dotted underline-offset-[3px] group-hover/og:decoration-current group-hover/og:decoration-solid group-focus-visible/og:decoration-current group-focus-visible/og:decoration-solid`

const tile = (icon: ReactNode) => (
    <IconTile size={16} aria-hidden>
        {icon}
    </IconTile>
)

/** The line over the first message of a chat that another chat, an automation or the API started. */
export const ChatOriginLine = ({
    projectId,
    base,
    sessionId,
}: {
    projectId: string
    /** `/w/<workspace>/p/<project>`. */
    base: string
    sessionId: string
}) => {
    const session = useSessionHeader(projectId, sessionId).data
    const calling = useCallingSession(projectId, session)
    const origin = chatOriginOf(session, calling)
    const created = session?.created_at ? Date.parse(session.created_at) : NaN
    const at = Number.isNaN(created) ? undefined : sentAtLabel(created)
    if (!origin) return null
    if (origin.kind === "automation")
        return <AutomationOrigin origin={origin} base={base} at={at} />
    return <OriginLine origin={origin} base={base} at={at} />
}

const AutomationOrigin = ({
    origin,
    base,
    at,
}: {
    origin: Extract<ChatOrigin, {kind: "automation"}>
    base: string
    at?: string
}) => {
    const {automations, isLoading, failed} = useAutomations()
    const found = automations.find((automation) => automation.id === origin.id)
    // Gone only when the lists loaded and it is in neither.
    const gone = !found && !isLoading && !failed
    return <OriginLine origin={origin} name={found?.name || null} gone={gone} base={base} at={at} />
}

const OriginLine = ({
    origin,
    name = null,
    gone = false,
    base,
    at,
}: {
    origin: ChatOrigin
    /** The automation's name. */
    name?: string | null
    gone?: boolean
    base: string
    at?: string
}) => {
    const t = useT(chatTranscriptCatalog)
    const agentLabel = (agent: string | null) => agent || t("chat.transcript.originUnnamedAgent")
    const line = (() => {
        switch (origin.kind) {
            case "session":
                return {
                    text: t("chat.transcript.originBy", {name: agentLabel(origin.agent)}),
                    mark: <AgentMark workflowId={origin.agentId ?? undefined} size={16} />,
                    href: `${base}/sessions/${origin.id}`,
                    open: t("chat.transcript.openOriginChat"),
                }
            case "gone":
                return {
                    text: t("chat.transcript.originByDeleted", {name: agentLabel(origin.agent)}),
                    mark: <AgentMark workflowId={origin.agentId ?? undefined} size={16} />,
                    href: null,
                    open: null,
                }
            case "automation": {
                const label = name || t("chat.transcript.originUnnamedAutomation")
                return {
                    text: gone
                        ? t("chat.transcript.originByDeleted", {name: label})
                        : t("chat.transcript.originBy", {name: label}),
                    mark: tile(<AutomationIcon />),
                    href: gone ? null : `${base}/automations/${origin.id}`,
                    open: gone ? null : t("chat.transcript.openOriginAutomation"),
                }
            }
            case "api":
                return {
                    text: t("chat.transcript.originApi"),
                    mark: tile(<CodeIcon />),
                    href: null,
                    open: null,
                }
            case "hidden":
                return {
                    text: t("chat.transcript.originHidden"),
                    mark: tile(<ChatsIcon />),
                    href: null,
                    open: null,
                }
            default: {
                const _exhaustive: never = origin
                return _exhaustive
            }
        }
    })()
    const plain = line.text.replace(/<\/?name>/g, "")
    const label = richText(line.text, {
        name: (words) => <b className={line.href ? LINKED_NAME : NAME}>{words}</b>,
    })
    return (
        <ChatDivider
            role="note"
            data-testid="chat-origin"
            ariaLabel={at ? `${plain} · ${at}` : plain}
            tooltip={plain}
            mark={line.href ? undefined : line.mark}
            label={
                line.href ? (
                    <Link href={line.href} aria-label={`${line.open}: ${plain}`} className={LINK}>
                        {line.mark}
                        <span className={DIVIDER_NAME}>{label}</span>
                    </Link>
                ) : (
                    <span className={DIVIDER_NAME}>{label}</span>
                )
            }
            at={at}
        />
    )
}
