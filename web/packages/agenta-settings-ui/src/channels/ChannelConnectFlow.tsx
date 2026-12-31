import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {richText, useT, createT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import channelsLinearCatalog from "@agenta/i18n/catalogs/channels.linear"
import channelsTeamsCatalog from "@agenta/i18n/catalogs/channels.teams"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {IconTile, InputAffix, PasswordInput, SimpleTooltip} from "@agenta/ui/composed"
import {scrollBehavior} from "@agenta/ui/styles"
import {Alert, Button, Field, Input, Spinner, Textarea} from "@agenta/ui/ui"
import {PaneFooter, ViewStep} from "@agenta/ui/view-stack"
import {
    AppWindow,
    ArrowClockwise,
    ArrowLeft,
    ArrowSquareOut,
    At,
    Broadcast,
    Chats,
    Check,
    Clock,
    DownloadSimple,
    Eye,
    LinkSimple,
    Plus,
    QrCode as QrCodeIcon,
} from "@phosphor-icons/react"

import {ChoiceCards, type ChoiceCardOption} from "./ChoiceCards"
import {CodeBlock} from "./CodeBlock"
import {
    BLOCK_TITLE,
    NOOP_ACTIONS,
    SECTION_LABEL,
    SLACK_APP_DESCRIPTION_MAX,
    SLACK_APP_NAME_MAX,
    SLACK_BOT_HANDLE_MAX,
    defaultSlackIdentity,
    errorMessage,
    fieldPatternError,
    linearSetupOf,
    platformLabel,
    slackHandleFrom,
    unescapeUnicode,
} from "./helpers"
import {platformLogo} from "./icons"
import {QrCode} from "./qr"
import {TeamsAppSetup} from "./TeamsAppSetup"
import type {
    ChannelConnection,
    ChannelInstallMode,
    ChannelPlatform,
    ChannelSetupField,
    ChannelSetupInfo,
    ChannelsActions,
    HostedTelegramLink,
} from "./types"
import {CopyField, WhatsAppWebhook, copyText} from "./WhatsAppWebhook"

const tNow = createT(channelsConnectCatalog, commonCatalog)

/** Teams setup links for the Developer Portal path; the docs cover the Azure portal path. */
const TEAMS_DEVELOPER_PORTAL_URL = "https://dev.teams.microsoft.com/bots"
const ENTRA_ADMIN_CENTER_URL = "https://entra.microsoft.com"

/**
 * The connect flow for one platform, shared by the desktop drawer and the /m sheet.
 *
 * Hosted Telegram: mint the one-time link, show it as a QR code and a button, then wait for
 * the /start in Telegram to bind the chat (polled through `actions`). Hosted Slack: open the
 * install redirect in a new window and wait for a new connection to appear. Custom app/bot:
 * render the fields the backend declares, create the connection, point it at this agent.
 * Discord: the user's own bot only; after the token is checked, the flow shows the invite link.
 * Teams: the user's own bot only; after connect, the flow shows the endpoint and the app download.
 * Linear: the user's own app only, made in a Linear form that the setup document fills in.
 */

export interface ChannelConnectFlowProps {
    platform: ChannelPlatform
    /** Unset when the agent has no name yet; the Slack app is then created as "your agent". */
    agentName?: string
    /** Seeds the description of a new Slack or Linear app. */
    agentDescription?: string | null
    workspaceName?: string
    /** The hosted bot/app handle to show, e.g. "@newagentabot". */
    hostedHandle?: string
    actions?: ChannelsActions
    /** Which method the flow opens on. "custom" is how an agent gets a bot of its own. */
    initialMode?: ChannelInstallMode
    /** Connected connection ids before this attempt; the hosted Slack wait looks for a new one. */
    knownConnectionIds?: string[]
    /** This agent already answers through the Agenta bot, so that method is off. */
    hostedConnectedHere?: boolean
    /** The agent already has a connection on this platform; this one adds to it. */
    adding?: boolean
    /** Called once a connection is confirmed; the host reloads and shows manage. */
    onConnected: () => Promise<void> | void
    /** Polling cadence for the hosted waits, ms. Exposed for tests and stories. */
    pollIntervalMs?: number
}

/** Where a self-hosted deployment learns to run the Agenta Telegram bot itself. */
const TELEGRAM_HOSTED_DOCS = "https://docs.agenta.ai/self-host/channels/telegram-hosted-bot"

type SlackCustomStep = "choose" | "name" | "guide" | "creds"
const SCREEN_ORDER: SlackCustomStep[] = ["choose", "name", "guide", "creds"]
type SlackAppChoice = "new" | "existing"
type TelegramHostedStep =
    | "idle"
    | "preparing"
    | "qr"
    | "waiting"
    | "linked"
    | "expired"
    | "unavailable"

/** Example values for declared setup fields; the backend sends none. */
const FIELD_PLACEHOLDERS: Partial<Record<ChannelPlatform, Record<string, string>>> = {
    telegram: {bot_token: "123456789:AAH…"},
    teams: {
        app_id: "00000000-0000-0000-0000-000000000000",
        tenant_id: "00000000-0000-0000-0000-000000000000",
    },
}

/** How long the hosted Slack install wait runs before giving up, ms. */
const SLACK_INSTALL_TIMEOUT_MS = 5 * 60 * 1000

const META_APPS_URL = "https://developers.facebook.com/apps"
const DISCORD_APPS_URL = "https://discord.com/developers/applications"
const WHATSAPP_PRICING_URL =
    "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing"

/** A step's number in a small square: filled for the current and done steps, toned for the rest. */
const StepNumber = ({index, state}: {index: number; state: "current" | "done" | "upcoming"}) => (
    <span
        className={`flex size-5 flex-none items-center justify-center rounded-sm text-caption font-medium transition-colors duration-[var(--duration-fast)] ${
            state === "upcoming"
                ? "bg-secondary text-muted-foreground"
                : "bg-primary text-primary-foreground"
        }`}
    >
        {state === "done" ? <Check size={12} /> : index}
    </span>
)

const StepRow = ({
    index,
    total,
    active,
    title,
    body,
    children,
}: {
    index: number
    total: number
    /** The step the user is on; its number is filled. */
    active: boolean
    title: string
    body?: React.ReactNode
    children?: React.ReactNode
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const last = index === total
    return (
        <div className="flex gap-3">
            <div className="flex flex-none flex-col items-center">
                <StepNumber index={index} state={active ? "current" : "upcoming"} />
                {last ? null : <span className="mt-2 w-px flex-1 bg-border" aria-hidden="true" />}
            </div>
            <div className={`flex min-w-0 flex-1 flex-col gap-2.5 ${last ? "" : "pb-6"}`}>
                <div className="flex flex-col gap-1">
                    <span className="pt-0.5 text-meta text-muted-foreground">
                        {t("channels.connect.stepLabel", {index})}
                    </span>
                    <span className={BLOCK_TITLE}>{title}</span>
                    {body ? <span className="text-label text-muted-foreground">{body}</span> : null}
                </div>
                {children}
            </div>
        </div>
    )
}

/** An inline command, e.g. /newbot. */
const Command = ({children}: {children: React.ReactNode}) => (
    <code className="rounded bg-muted px-1.5 py-0.5 text-code-sm text-foreground">{children}</code>
)

const StepsBar = ({steps, current}: {steps: string[]; current: number}) => (
    <ol className="m-0 flex list-none items-center gap-2 p-0" data-testid="channels-steps">
        {steps.map((step, i) => (
            <li
                key={step}
                className={`flex min-w-0 items-center gap-2 ${
                    i < steps.length - 1 ? "flex-1" : "flex-none"
                }`}
            >
                <StepNumber
                    index={i + 1}
                    state={i < current ? "done" : i === current ? "current" : "upcoming"}
                />
                <span
                    className={`truncate text-label ${
                        i === current ? "text-foreground" : "text-muted-foreground"
                    }`}
                >
                    {step}
                </span>
                {i < steps.length - 1 ? (
                    <span className="h-px min-w-3 flex-1 bg-border" aria-hidden="true" />
                ) : null}
            </li>
        ))}
    </ol>
)

/** Draws the QR code's svg onto a white canvas and saves it as a PNG. */
const downloadQrPng = (svg: SVGSVGElement | null, filename: string) => {
    if (!svg) return
    const source = new XMLSerializer().serializeToString(svg)
    const image = new Image()
    image.onload = () => {
        const size = 480
        const canvas = document.createElement("canvas")
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext("2d")
        if (!context) return
        context.fillStyle = "#fff"
        context.fillRect(0, 0, size, size)
        context.drawImage(image, 0, 0, size, size)
        const link = document.createElement("a")
        link.href = canvas.toDataURL("image/png")
        link.download = filename
        link.click()
    }
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
}

const formatCountdown = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 1000))
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export const ChannelConnectFlow = ({
    platform,
    agentName: agentNameProp,
    agentDescription,
    hostedHandle = "@agenta",
    actions = NOOP_ACTIONS,
    initialMode = "hosted",
    knownConnectionIds = [],
    hostedConnectedHere = false,
    adding = false,
    onConnected,
    pollIntervalMs = 2500,
}: ChannelConnectFlowProps) => {
    const t = useT(
        channelsConnectCatalog,
        channelsLinearCatalog,
        channelsTeamsCatalog,
        commonCatalog,
    )
    const agentName = agentNameProp ?? t("channels.connect.yourAgent")
    const isSlack = platform === "slack"
    const isTelegram = platform === "telegram"
    // WhatsApp has no Agenta-hosted number: the customer always brings their own.
    const isWhatsApp = platform === "whatsapp"
    // Discord, Teams and Linear have no Agenta-hosted app either: the customer always brings their own.
    const isDiscord = platform === "discord"
    const isTeams = platform === "teams"
    const isLinear = platform === "linear"
    // The platforms with one method only show no method choice.
    const customOnly = isWhatsApp || isDiscord || isTeams || isLinear
    const name = platformLabel(platform)

    const [mode, setMode] = useState<ChannelInstallMode>(
        customOnly || hostedConnectedHere ? "custom" : initialMode,
    )
    // A new WhatsApp or Teams connection, kept on screen for its setup steps after connect.
    const [created, setCreated] = useState<ChannelConnection | null>(null)
    // A new Discord bot, held on screen until the user adds it to a server with its invite link.
    const [discordConnectionId, setDiscordConnectionId] = useState<string | null>(null)
    const [discordInviteUrl, setDiscordInviteUrl] = useState<string | null>(null)
    const [discordInviteError, setDiscordInviteError] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    // Changes with the method and with what connecting it showed.
    const methodKey = [mode, created ? "created" : "", discordConnectionId ? "invite" : ""].join()

    // --- custom app/bot: the declared setup ---------------------------------- //
    const [setup, setSetup] = useState<ChannelSetupInfo | null>(null)
    const [setupLoading, setSetupLoading] = useState(false)
    const [values, setValues] = useState<Record<string, string>>({})
    const [saving, setSaving] = useState(false)
    const [slackStep, setSlackStep] = useState<SlackCustomStep>("choose")
    const [slackApp, setSlackApp] = useState<SlackAppChoice>("new")

    // --- custom Slack app: how it presents itself --------------------------- //
    const [slackIdentity, setSlackIdentity] = useState(() =>
        // Saved into the Slack app, so the fallback stays English.
        defaultSlackIdentity(agentNameProp ?? "your agent", agentDescription),
    )
    // The handle follows the name until the user edits it by hand.
    const [handleEdited, setHandleEdited] = useState(false)
    // Kept apart from `setup`, whose first load (no identity) may land after this one.
    const [namedManifest, setNamedManifest] = useState<string | null>(null)
    const [manifestLoading, setManifestLoading] = useState(false)

    // --- hosted Slack ---------------------------------------------------------- //
    const [authorizing, setAuthorizing] = useState(false)
    const [slackInstallUrl, setSlackInstallUrl] = useState<string | null>(null)

    // --- hosted Telegram ------------------------------------------------------- //
    // "idle" until the person asks: minting the link creates a pending connection on the server.
    const [tgStep, setTgStep] = useState<TelegramHostedStep>("idle")
    const [tgLink, setTgLink] = useState<HostedTelegramLink | null>(null)
    const [tgBaseline, setTgBaseline] = useState(0)
    // The link's expiry, fixed once at mint: going back to the QR does not extend it.
    const [tgExpiresAt, setTgExpiresAt] = useState(0)
    const [now, setNow] = useState(() => Date.now())
    const [linkCopied, setLinkCopied] = useState(false)
    const qrRef = useRef<HTMLDivElement>(null)
    // The minted deep link names the real bot (t.me/<bot>?start=…); prefer it to the default.
    const telegramHandle = useMemo(() => {
        if (!tgLink) return hostedHandle
        try {
            const bot = new URL(tgLink.url).pathname.replace(/^\/+/, "")
            return bot ? `@${bot}` : hostedHandle
        } catch {
            return hostedHandle
        }
    }, [tgLink, hostedHandle])

    const alive = useRef(true)
    // The error sits above a form taller than the panel, while the button that failed is at
    // its bottom: bring the error into view, or it goes unseen.
    const errorRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (error)
            errorRef.current?.scrollIntoView?.({block: "nearest", behavior: scrollBehavior()})
    }, [error])
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    // The polls below call the latest `onConnected` without restarting on every render.
    const onConnectedRef = useRef(onConnected)
    onConnectedRef.current = onConnected
    const knownRef = useRef(knownConnectionIds)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
            clearTimeout(timer.current)
            clearTimeout(feedbackTimer.current)
        }
    }, [])

    const later = (fn: () => void, ms: number) => {
        clearTimeout(timer.current)
        timer.current = setTimeout(fn, ms)
    }

    const feedbackLater = (fn: () => void, ms: number) => {
        clearTimeout(feedbackTimer.current)
        feedbackTimer.current = setTimeout(fn, ms)
    }

    // Load the declared fields the first time the custom mode opens; the guard is a ref so
    // the effect does not cancel its own request.
    const setupRequested = useRef(false)
    // Bumped by "Try again": WhatsApp, Discord, Teams and Linear have no method switch to re-run the load.
    const [setupAttempt, setSetupAttempt] = useState(0)
    // Linear's form is filled in with the agent; the Slack app is named in its own step.
    const formName = isLinear ? agentNameProp : undefined
    const formDescription = (isLinear && agentDescription) || undefined
    useEffect(() => {
        if (mode !== "custom" || setupRequested.current) return
        setupRequested.current = true
        let cancelled = false
        setSetupLoading(true)
        actions
            .loadSetup(
                platform,
                isLinear ? {name: formName, description: formDescription} : undefined,
            )
            .then((info) => {
                if (!cancelled) setSetup(info)
            })
            .catch((e) => {
                if (cancelled) return
                setupRequested.current = false // let a retry (mode switch) load again
                setError(errorMessage(e, tNow("channels.connect.loadSetupError", {platform: name})))
            })
            .finally(() => {
                if (!cancelled) setSetupLoading(false)
            })
        return () => {
            cancelled = true
            // The response is discarded, so the next visit must load again.
            setupRequested.current = false
        }
    }, [mode, actions, platform, name, setupAttempt, isLinear, formName, formDescription])

    // --- hosted Telegram: mint, then wait for the /start ---------------------- //
    const mintingTelegramLink = useRef(false)
    const mintTelegramLink = useCallback(async () => {
        if (mintingTelegramLink.current) return
        mintingTelegramLink.current = true
        setTgStep("preparing")
        setError(null)
        try {
            const link = await actions.connectHostedTelegram()
            const baseline = await actions
                .countHostedTelegramBindings(link.connectionId)
                .catch(() => 0)
            if (!alive.current) return
            setTgLink(link)
            setTgExpiresAt(Date.now() + link.expiresInSeconds * 1000)
            setTgBaseline(baseline)
            setTgStep("qr")
        } catch (e) {
            if (!alive.current) return
            setTgLink(null)
            setTgStep("unavailable")
            setError(errorMessage(e, tNow("channels.connect.telegramUnavailable")))
        } finally {
            mintingTelegramLink.current = false
        }
    }, [actions])

    // Poll the bindings while the link is on screen: a scan from a phone never clicks the button.
    useEffect(() => {
        if (
            !isTelegram ||
            mode !== "hosted" ||
            (tgStep !== "waiting" && tgStep !== "qr") ||
            !tgLink
        )
            return
        let cancelled = false
        const deadline = tgExpiresAt
        const tick = async () => {
            if (cancelled) return
            try {
                const count = await actions.countHostedTelegramBindings(tgLink.connectionId)
                if (cancelled) return
                if (count > tgBaseline) {
                    setTgStep("linked")
                    await onConnectedRef.current()
                    return
                }
            } catch {
                /* a failed poll is retried on the next tick */
            }
            if (Date.now() > deadline) {
                setTgStep("expired")
                return
            }
            later(tick, pollIntervalMs)
        }
        later(tick, pollIntervalMs)
        return () => {
            cancelled = true
            clearTimeout(timer.current)
        }
    }, [isTelegram, mode, tgStep, tgLink, tgBaseline, tgExpiresAt, actions, pollIntervalMs])

    // The countdown under the QR code.
    useEffect(() => {
        if (tgStep !== "qr" && tgStep !== "waiting") return
        const interval = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(interval)
    }, [tgStep])

    // --- hosted Slack: open the install, then wait for the connection --------- //
    const startSlackInstall = async () => {
        setError(null)
        setAuthorizing(true)
        let url: string | null = null
        try {
            url = await actions.hostedSlackInstallUrl()
        } catch (e) {
            if (!alive.current) return
            setAuthorizing(false)
            setError(errorMessage(e, t("channels.connect.slackInstallStartError")))
            return
        }
        if (!alive.current) return
        if (!url) {
            setAuthorizing(false)
            setError(t("channels.connect.noHostedSlack"))
            return
        }
        // Opened after an await: a popup blocker may hold it, so the link also shows while waiting.
        setSlackInstallUrl(url)
        window.open(url, "_blank", "noopener")
    }

    useEffect(() => {
        if (!isSlack || mode !== "hosted" || !authorizing || !slackInstallUrl) return
        let cancelled = false
        const deadline = Date.now() + SLACK_INSTALL_TIMEOUT_MS
        const tick = async () => {
            if (cancelled) return
            try {
                const connections = await actions.reload()
                if (cancelled) return
                const rows: (ChannelConnection | null)[] = connections.allConnections ?? [
                    connections.slack,
                ]
                // Only a connection that was not live before this attempt is the new install.
                const installed = rows.find(
                    (c) =>
                        c?.platform === "slack" &&
                        c.connectionId &&
                        c.kind === "hosted" &&
                        c.status === "connected" &&
                        !knownRef.current.includes(c.connectionId),
                )
                if (installed?.connectionId) {
                    await actions.connectHere("slack", installed.connectionId)
                    await actions.reload()
                    if (cancelled) return
                    setAuthorizing(false)
                    await onConnectedRef.current()
                    return
                }
            } catch (e) {
                if (cancelled) return
                setAuthorizing(false)
                setError(errorMessage(e, tNow("channels.connect.slackInstallUnfinished")))
                return
            }
            if (Date.now() > deadline) {
                setAuthorizing(false)
                setError(tNow("channels.connect.slackInstallTimeout"))
                return
            }
            later(tick, pollIntervalMs)
        }
        later(tick, pollIntervalMs)
        return () => {
            cancelled = true
            clearTimeout(timer.current)
        }
    }, [isSlack, mode, authorizing, slackInstallUrl, actions, pollIntervalMs])

    // --- custom Slack: build the manifest for the chosen identity -------------- //
    const identityValid = Boolean(slackIdentity.name.trim() && slackIdentity.handle)

    const buildNamedManifest = async () => {
        setError(null)
        setManifestLoading(true)
        try {
            const info = await actions.loadSetup(platform, {
                name: slackIdentity.name.trim(),
                handle: slackIdentity.handle,
                description: slackIdentity.description.trim() || undefined,
            })
            if (!alive.current) return
            setNamedManifest(info.manifest ? unescapeUnicode(info.manifest) : null)
            setSlackStep("guide")
        } catch (e) {
            if (!alive.current) return
            setError(errorMessage(e, t("channels.connect.loadSetupError", {platform: name})))
        } finally {
            if (alive.current) setManifestLoading(false)
        }
    }

    // --- custom: submit the declared fields ----------------------------------- //
    const fields: ChannelSetupField[] = setup?.fields ?? []
    const fieldsValid = fields.every(
        (field) =>
            (!field.required || values[field.name]?.trim()) &&
            fieldPatternError(field, values[field.name] ?? "") === null,
    )

    const linearSetup = isLinear && setup ? linearSetupOf(setup) : null
    // The one place that hides the steps and the fields when Linear cannot reach this Agenta.
    const linearBlocked = linearSetup !== null && !linearSetup.link
    // The backend joins the words of a name with one space.
    const linearRenamed =
        !!linearSetup?.appName &&
        !!agentNameProp &&
        linearSetup.appName !== agentNameProp.split(/\s+/).filter(Boolean).join(" ")

    // The bot answers in a server only after it is invited, so a failed read offers a retry
    // instead of skipping the step. A retry reads the link again; it never connects again.
    const loadDiscordInvite = async (connectionId: string) => {
        setDiscordInviteError(null)
        const fallback = tNow("channels.connect.loadInviteFailed")
        try {
            const url = await actions.discordInviteUrl(connectionId)
            if (!alive.current) return
            if (url) setDiscordInviteUrl(url)
            else setDiscordInviteError(fallback)
        } catch (e) {
            if (alive.current) setDiscordInviteError(errorMessage(e, fallback))
        }
    }

    const submitCustom = async () => {
        setSaving(true)
        setError(null)
        try {
            const connection = await actions.connectCustom(platform, values)
            if (!alive.current) return
            if (isDiscord && connection?.connectionId) {
                setDiscordConnectionId(connection.connectionId)
                await loadDiscordInvite(connection.connectionId)
                return
            }
            const keep = isWhatsApp
                ? !!(connection?.webhookUrl && connection.webhookVerifyToken)
                : isTeams && !!connection?.connectionId
            if (keep) setCreated(connection)
            else await onConnected()
        } catch (e) {
            if (!alive.current) return
            setError(errorMessage(e, t("channels.connect.credentialsRejected", {platform: name})))
        } finally {
            if (alive.current) setSaving(false)
        }
    }

    const changeMode = (next: ChannelInstallMode) => {
        clearTimeout(timer.current)
        setMode(next)
        setError(null)
        setAuthorizing(false)
        setSaving(false)
    }

    const methodOptions: ChoiceCardOption<ChannelInstallMode>[] = isSlack
        ? [
              {
                  value: "hosted",
                  title: t("channels.connect.agentaApp"),
                  desc: t("channels.connect.agentaAppDesc", {handle: hostedHandle}),
                  icon: <Broadcast />,
                  recommended: true,
              },
              {
                  value: "custom",
                  title: t("channels.connect.ownApp"),
                  desc: t("channels.connect.ownAppDesc"),
                  icon: <AppWindow />,
              },
          ]
        : [
              {
                  value: "hosted",
                  title: t("channels.connect.agentaBot"),
                  desc: hostedConnectedHere
                      ? t("channels.connect.agentaBotConnected", {handle: hostedHandle})
                      : t("channels.connect.agentaBotDesc"),
                  icon: <Broadcast />,
                  recommended: !hostedConnectedHere,
                  disabled: hostedConnectedHere,
              },
              {
                  value: "custom",
                  title: t("channels.connect.ownBot"),
                  desc: t("channels.connect.ownBotDesc"),
                  icon: <AppWindow />,
              },
          ]

    // The token step becomes the current one once the user starts filling it in.
    const tokenEntered = fields.some((field) => values[field.name]?.trim())

    // A step whose title already names the field hides the field's own label.
    const renderFields = (hideLabels = false) => (
        <div className="flex flex-col gap-4">
            {/* Only before the fields exist: a later load must not push them down. */}
            {setupLoading && !fields.length ? (
                <div className="flex items-center gap-2 text-label text-muted-foreground">
                    <Spinner size="small" /> {t("channels.connect.loadingSetup", {platform: name})}
                </div>
            ) : null}
            {fields.map((field) => (
                <SetupFieldInput
                    key={field.name}
                    field={field}
                    value={values[field.name] ?? ""}
                    onChange={(value) => setValues((v) => ({...v, [field.name]: value}))}
                    placeholder={FIELD_PLACEHOLDERS[platform]?.[field.name]}
                    hideLabel={hideLabels}
                />
            ))}
        </div>
    )

    const errorAlert = error ? (
        <div ref={errorRef}>
            <Alert
                type="error"
                showIcon
                message={t("channels.connect.notConnectedError", {platform: name})}
                description={error}
                data-testid="channels-connect-error"
            />
        </div>
    ) : null

    // Which screen shows; its place in SCREEN_ORDER says which way the user moved.
    const screen: SlackCustomStep =
        isSlack && mode === "custom" && slackStep !== "choose" ? slackStep : "choose"

    // --- Slack custom app: the steps after the method choice ---------------------- //
    if (screen !== "choose") {
        const steps =
            slackApp === "new"
                ? [t("common.name"), t("channels.connect.stepCreateApp"), t("common.connect")]
                : null
        const current = slackStep === "name" ? 0 : slackStep === "guide" ? 1 : 2
        const goBack = () => {
            setError(null)
            if (slackStep === "creds" && slackApp === "new") setSlackStep("guide")
            else if (slackStep === "guide") setSlackStep("name")
            else setSlackStep("choose")
        }
        return (
            <ViewStep
                step={screen}
                index={SCREEN_ORDER.indexOf(screen)}
                className="flex min-h-full flex-1 flex-col"
            >
                <div className="flex min-h-full flex-1 flex-col gap-6">
                    {steps ? <StepsBar steps={steps} current={current} /> : null}
                    {errorAlert}

                    {slackStep === "name" ? (
                        <div className="flex flex-col gap-4" data-testid="channels-slack-identity">
                            <div className="flex flex-col gap-0.5">
                                <span className={BLOCK_TITLE}>
                                    {t("channels.connect.identityTitle")}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.identityMention", {
                                        handle:
                                            slackIdentity.handle ||
                                            t("channels.connect.handleFallback"),
                                    })}
                                </span>
                            </div>
                            <IdentityField
                                label={t("common.name")}
                                length={slackIdentity.name.length}
                                max={SLACK_APP_NAME_MAX}
                            >
                                <Input
                                    value={slackIdentity.name}
                                    maxLength={SLACK_APP_NAME_MAX}
                                    onChange={(e) => {
                                        const next = e.target.value
                                        setSlackIdentity((current) => ({
                                            ...current,
                                            name: next,
                                            handle: handleEdited
                                                ? current.handle
                                                : slackHandleFrom(next),
                                        }))
                                    }}
                                    data-testid="channels-slack-app-name"
                                />
                            </IdentityField>
                            <IdentityField
                                label={t("channels.connect.handle")}
                                length={slackIdentity.handle.length}
                                max={SLACK_BOT_HANDLE_MAX}
                                help={t("channels.connect.handleHelp")}
                            >
                                <InputAffix
                                    prefix={<At size={14} className="text-muted-foreground" />}
                                    value={slackIdentity.handle}
                                    maxLength={SLACK_BOT_HANDLE_MAX}
                                    onValueChange={(next) => {
                                        setHandleEdited(true)
                                        setSlackIdentity((current) => ({
                                            ...current,
                                            handle: slackHandleFrom(next),
                                        }))
                                    }}
                                    data-testid="channels-slack-app-handle"
                                />
                            </IdentityField>
                            <IdentityField
                                label={t("common.description")}
                                length={slackIdentity.description.length}
                                max={SLACK_APP_DESCRIPTION_MAX}
                            >
                                <Textarea
                                    value={slackIdentity.description}
                                    maxLength={SLACK_APP_DESCRIPTION_MAX}
                                    rows={3}
                                    onChange={(e) => {
                                        const next = e.target.value
                                        setSlackIdentity((current) => ({
                                            ...current,
                                            description: next,
                                        }))
                                    }}
                                    data-testid="channels-slack-app-description"
                                />
                            </IdentityField>
                        </div>
                    ) : null}

                    {slackStep === "guide" ? (
                        <div className="flex flex-col gap-3.5">
                            <div className="flex flex-col gap-0.5">
                                <span className={BLOCK_TITLE}>
                                    {t("channels.connect.manifestTitle")}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.manifestBody")}
                                </span>
                            </div>
                            {namedManifest ? (
                                <CodeBlock
                                    label={
                                        namedManifest.trimStart().startsWith("{")
                                            ? "manifest.json"
                                            : "manifest.yml"
                                    }
                                    code={namedManifest}
                                    wrap
                                    data-testid="channels-manifest"
                                />
                            ) : (
                                <span className="text-label text-warning">
                                    {t("channels.connect.noManifest")}
                                </span>
                            )}
                            <div>
                                <Button variant="outline" asChild>
                                    <a
                                        href="https://api.slack.com/apps"
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        <ArrowSquareOut data-icon="inline-start" />
                                        {t("channels.connect.openSlackSettings")}
                                    </a>
                                </Button>
                            </div>
                        </div>
                    ) : null}

                    {slackStep === "creds" ? (
                        <div className="flex flex-col gap-4">
                            <div className="flex flex-col gap-0.5">
                                <span className={BLOCK_TITLE}>
                                    {t("channels.connect.credsTitle")}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.credsBody")}
                                </span>
                            </div>
                            {renderFields()}
                        </div>
                    ) : null}

                    <PaneFooter>
                        <div className="flex gap-2">
                            <Button variant="outline" onClick={goBack}>
                                <ArrowLeft data-icon="inline-start" />
                                {t("common.back")}
                            </Button>
                            {slackStep === "name" ? (
                                <Button
                                    disabled={!identityValid || manifestLoading}
                                    onClick={() => void buildNamedManifest()}
                                    data-testid="channels-slack-identity-next"
                                >
                                    {manifestLoading ? t("common.preparing") : t("common.next")}
                                </Button>
                            ) : slackStep === "guide" ? (
                                <Button onClick={() => setSlackStep("creds")}>
                                    {t("common.next")}
                                </Button>
                            ) : (
                                <Button
                                    disabled={!fieldsValid || saving || fields.length === 0}
                                    onClick={() => void submitCustom()}
                                    data-testid="channels-connect-custom"
                                >
                                    {saving
                                        ? t("common.connecting")
                                        : t("channels.connect.connectApp")}
                                </Button>
                            )}
                        </div>
                    </PaneFooter>
                </div>
            </ViewStep>
        )
    }

    // --- the method choice and what each method needs ------------------------------ //
    const expiresIn = tgExpiresAt ? formatCountdown(tgExpiresAt - now) : ""
    const tgShowsCode = tgStep === "qr" || tgStep === "waiting"

    let cta: React.ReactNode = null
    let note = ""
    if (isSlack) {
        note = adding ? t("channels.connect.slackNoteAdding") : t("channels.connect.slackNote")
        cta =
            mode === "hosted" ? (
                <Button
                    disabled={authorizing}
                    onClick={() => void startSlackInstall()}
                    data-testid="channels-add-to-slack"
                >
                    {authorizing
                        ? t("channels.connect.waitingForSlack")
                        : t("channels.connect.addToSlack")}
                </Button>
            ) : (
                <Button
                    onClick={() => setSlackStep(slackApp === "new" ? "name" : "creds")}
                    data-testid="channels-slack-custom-continue"
                >
                    {t("common.continue")}
                </Button>
            )
    } else if (isDiscord) {
        note = t("channels.connect.discordNote")
        cta = discordConnectionId ? (
            <Button onClick={() => void onConnected()} data-testid="channels-discord-done">
                {t("common.done")}
            </Button>
        ) : (
            <Button
                disabled={!fieldsValid || saving || fields.length === 0}
                onClick={() => void submitCustom()}
                data-testid="channels-connect-custom"
            >
                {saving ? t("common.connecting") : t("channels.connect.connectBot")}
            </Button>
        )
    } else if (isTeams) {
        note = t("channels.connect.telegramCustomNote")
        cta = created ? (
            <Button onClick={() => void onConnected()} data-testid="channels-teams-done">
                {t("common.done")}
            </Button>
        ) : (
            <Button
                disabled={!fieldsValid || saving || fields.length === 0}
                onClick={() => void submitCustom()}
                data-testid="channels-connect-custom"
            >
                {saving ? t("common.connecting") : t("channels.connect.connectBot")}
            </Button>
        )
    } else if (isLinear) {
        cta = linearBlocked ? null : (
            <Button
                disabled={!fieldsValid || saving || fields.length === 0}
                onClick={() => void submitCustom()}
                data-testid="channels-connect-custom"
            >
                {saving ? t("channels.linear.checking") : t("channels.linear.connect")}
            </Button>
        )
    } else if (isWhatsApp) {
        note = t("channels.connect.whatsappNote")
        cta = created ? (
            <Button onClick={() => void onConnected()}>{t("common.done")}</Button>
        ) : (
            <Button
                disabled={!fieldsValid || saving || fields.length === 0}
                onClick={() => void submitCustom()}
                data-testid="channels-connect-custom"
            >
                {saving ? t("common.connecting") : t("channels.connect.connectWhatsApp")}
            </Button>
        )
    } else {
        note =
            mode === "hosted"
                ? t("channels.connect.telegramHostedNote")
                : t("channels.connect.telegramCustomNote")
        if (mode === "custom") {
            cta = (
                <Button
                    disabled={!fieldsValid || saving || fields.length === 0}
                    onClick={() => void submitCustom()}
                    data-testid="channels-connect-custom"
                >
                    {saving ? t("common.connecting") : t("channels.connect.connectBot")}
                </Button>
            )
        } else if (tgShowsCode && tgLink) {
            cta = (
                <Button asChild>
                    <a
                        href={tgLink.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => setTgStep("waiting")}
                        data-testid="channels-continue-in-telegram"
                    >
                        <ArrowSquareOut data-icon="inline-start" />
                        {t("channels.connect.openInTelegram")}
                    </a>
                </Button>
            )
        } else if (tgStep === "idle") {
            cta = (
                <Button
                    onClick={() => void mintTelegramLink()}
                    data-testid="channels-get-telegram-link"
                >
                    {t("channels.connect.getLink")}
                </Button>
            )
        } else if (tgStep === "expired") {
            cta = (
                <Button onClick={() => void mintTelegramLink()}>
                    {t("channels.connect.getNewLink")}
                </Button>
            )
        } else if (tgStep === "unavailable") {
            cta = (
                <div className="flex gap-2">
                    <Button variant="outline" onClick={() => void mintTelegramLink()}>
                        {t("common.tryAgain")}
                    </Button>
                    <Button onClick={() => changeMode("custom")}>
                        {t("channels.connect.useOwnBot")}
                    </Button>
                </div>
            )
        }
    }

    return (
        <ViewStep
            step={screen}
            index={SCREEN_ORDER.indexOf(screen)}
            className="flex min-h-full flex-1 flex-col"
        >
            <div className="flex min-h-full flex-1 flex-col gap-6">
                {errorAlert}

                {customOnly ? null : (
                    <div className="flex flex-col gap-2">
                        <span className={SECTION_LABEL}>{t("channels.connect.connectWith")}</span>
                        <ChoiceCards
                            options={methodOptions}
                            value={mode}
                            onChange={changeMode}
                            testId="channels-method"
                        />
                        <span
                            className="text-meta text-muted-foreground"
                            data-testid="channels-connect-note"
                        >
                            {note}
                        </span>
                    </div>
                )}

                {/* The method's content enters when the method changes (MOTION-01). */}
                <ViewStep step={methodKey} className="flex flex-col gap-6">
                    {/* SLACK · hosted */}
                    {isSlack && mode === "hosted" ? (
                        <div className="flex flex-col gap-2">
                            <span className={SECTION_LABEL}>
                                {t("channels.connect.whatToExpect")}
                            </span>
                            <div className="flex flex-col gap-2">
                                {[
                                    {
                                        icon: <Eye size={16} />,
                                        title: t("channels.connect.factReadsTitle"),
                                        body: t("channels.connect.factReadsBody"),
                                    },
                                    {
                                        icon: <Chats size={16} />,
                                        title: t("channels.connect.factThreadsTitle"),
                                        body: t("channels.connect.factThreadsBody", {
                                            handle: hostedHandle,
                                            agent: agentName,
                                        }),
                                    },
                                    {
                                        icon: <ArrowClockwise size={16} />,
                                        title: t("channels.connect.factMaintainTitle"),
                                        body: t("channels.connect.factMaintainBody"),
                                    },
                                ].map((fact) => (
                                    // The same row shape as the choices above (CONS-02).
                                    <div
                                        key={fact.title}
                                        className="flex min-h-row-double items-center gap-3 py-1.5"
                                    >
                                        <IconTile size={32}>{fact.icon}</IconTile>
                                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span className="text-label font-medium text-foreground">
                                                {fact.title}
                                            </span>
                                            <span className="text-label text-muted-foreground">
                                                {fact.body}
                                            </span>
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}

                    {isSlack && mode === "hosted" && authorizing ? (
                        <div className="flex flex-col gap-1.5 text-label text-muted-foreground">
                            <div className="flex items-center gap-2">
                                <Spinner size="small" /> {t("channels.connect.finishInSlack")}
                                <Button
                                    variant="link"
                                    size="xs"
                                    onClick={() => {
                                        clearTimeout(timer.current)
                                        setAuthorizing(false)
                                    }}
                                >
                                    {t("common.cancel")}
                                </Button>
                            </div>
                            {slackInstallUrl ? (
                                <a
                                    href={slackInstallUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-label text-foreground underline underline-offset-2"
                                >
                                    {t("channels.connect.slackDidNotOpen")}
                                </a>
                            ) : null}
                        </div>
                    ) : null}

                    {/* SLACK · custom: a new app, or one already made */}
                    {isSlack && mode === "custom" ? (
                        <div className="flex flex-col gap-2">
                            <span className={SECTION_LABEL}>{t("channels.connect.yourApp")}</span>
                            <ChoiceCards
                                options={[
                                    {
                                        value: "new" as const,
                                        title: t("channels.connect.newApp"),
                                        desc: t("channels.connect.newAppDesc", {
                                            agent: agentName,
                                        }),
                                        icon: <Plus />,
                                    },
                                    {
                                        value: "existing" as const,
                                        title: t("channels.connect.existingApp"),
                                        desc: t("channels.connect.existingAppDesc"),
                                        icon: <AppWindow />,
                                    },
                                ]}
                                value={slackApp}
                                onChange={setSlackApp}
                                testId="channels-slack-app"
                            />
                        </div>
                    ) : null}

                    {/* TELEGRAM · hosted */}
                    {isTelegram && mode === "hosted" ? (
                        <div className="overflow-hidden rounded-lg bg-muted">
                            <div className="relative flex flex-col items-center px-5 pb-2 pt-7">
                                {/* Each link state enters in place; the actions stay put. */}
                                <div
                                    key={tgShowsCode ? "code" : tgStep}
                                    className="ag-view-enter flex w-full flex-col items-center gap-4"
                                >
                                    {tgStep === "idle" ? (
                                        <div className="flex h-50 flex-col items-center justify-center gap-3 text-center text-label text-muted-foreground">
                                            <QrCodeIcon size={32} aria-hidden />
                                            {t("channels.connect.getLinkBody", {
                                                handle: telegramHandle,
                                            })}
                                        </div>
                                    ) : null}
                                    {tgStep === "preparing" ? (
                                        <div className="flex h-50 items-center justify-center gap-2 text-label text-muted-foreground">
                                            <Spinner size="small" />{" "}
                                            {t("channels.connect.preparingLink")}
                                        </div>
                                    ) : null}
                                    {tgShowsCode && tgLink ? (
                                        <>
                                            <div
                                                ref={qrRef}
                                                className="relative box-border w-fit rounded-lg bg-white p-3.5 text-black"
                                            >
                                                <QrCode
                                                    value={tgLink.url}
                                                    size={144}
                                                    label={t("channels.connect.qrLabel", {
                                                        handle: telegramHandle,
                                                    })}
                                                />
                                                <span className="absolute left-1/2 top-1/2 flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md bg-white">
                                                    {platformLogo("telegram", 26)}
                                                </span>
                                            </div>
                                            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-background px-2.5 text-meta text-muted-foreground">
                                                <Clock size={12} />
                                                {richText(
                                                    t("channels.connect.expiresIn", {
                                                        time: expiresIn,
                                                    }),
                                                    {
                                                        time: (text) => (
                                                            <span className="font-medium tabular-nums text-foreground">
                                                                {text}
                                                            </span>
                                                        ),
                                                    },
                                                )}
                                            </span>
                                        </>
                                    ) : null}
                                    {tgStep === "expired" ? (
                                        <div className="flex h-50 w-full items-center">
                                            <Alert
                                                type="warning"
                                                showIcon
                                                className="w-full"
                                                message={t("channels.connect.linkExpiredTitle")}
                                                description={t("channels.connect.linkExpiredBody")}
                                            />
                                        </div>
                                    ) : null}
                                    {tgStep === "unavailable" ? (
                                        <div className="flex h-50 items-center">
                                            <a
                                                href={TELEGRAM_HOSTED_DOCS}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="flex items-center gap-1 text-label text-foreground"
                                            >
                                                {t("channels.connect.hostedDocsLink")}
                                                <ArrowSquareOut size={12} />
                                            </a>
                                        </div>
                                    ) : null}
                                    {tgStep === "linked" ? (
                                        <div
                                            className="flex h-50 items-center gap-2 text-label text-foreground"
                                            data-testid="channels-telegram-linked"
                                        >
                                            <Check size={14} className="text-success" />
                                            {t("channels.connect.telegramLinked", {
                                                agent: agentName,
                                            })}
                                        </div>
                                    ) : null}
                                </div>
                                {tgShowsCode && tgLink ? (
                                    <div className="absolute right-3 top-3 flex gap-1.5">
                                        <SimpleTooltip title={t("channels.connect.downloadQr")}>
                                            <Button
                                                variant="outline"
                                                size="icon-sm"
                                                aria-label={t("channels.connect.downloadQr")}
                                                onClick={() =>
                                                    downloadQrPng(
                                                        qrRef.current?.querySelector("svg") ?? null,
                                                        "telegram-agenta-qr.png",
                                                    )
                                                }
                                            >
                                                <DownloadSimple />
                                            </Button>
                                        </SimpleTooltip>
                                        <SimpleTooltip
                                            title={
                                                linkCopied
                                                    ? t("channels.connect.linkCopied")
                                                    : t("channels.connect.copyLink")
                                            }
                                        >
                                            <Button
                                                variant="outline"
                                                size="icon-sm"
                                                aria-label={t("channels.connect.copyLink")}
                                                onClick={async () => {
                                                    const ok = await copyText(tgLink.url)
                                                    setLinkCopied(ok)
                                                    feedbackLater(() => setLinkCopied(false), 1800)
                                                }}
                                                data-testid="channels-copy-telegram-link"
                                            >
                                                {linkCopied ? <Check /> : <LinkSimple />}
                                            </Button>
                                        </SimpleTooltip>
                                    </div>
                                ) : null}
                            </div>
                            <div className="flex flex-col gap-1 px-5 pb-5 pt-4 text-center">
                                <span className={BLOCK_TITLE}>
                                    {t("channels.connect.scanTitle")}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.scanBody", {
                                        handle: telegramHandle,
                                        agent: agentName,
                                    })}
                                </span>
                                {tgStep === "waiting" ? (
                                    <div
                                        className="flex flex-col items-center gap-1.5 pt-1.5"
                                        data-testid="channels-telegram-waiting"
                                    >
                                        <span className="flex items-center gap-2 text-label text-muted-foreground">
                                            <Spinner size="small" />{" "}
                                            {t("channels.connect.waitingTelegram")}
                                        </span>
                                        <Button
                                            variant="link"
                                            size="xs"
                                            onClick={() => void onConnected()}
                                        >
                                            {t("channels.connect.alreadyLinked")}
                                        </Button>
                                    </div>
                                ) : null}
                            </div>
                        </div>
                    ) : null}

                    {/* TELEGRAM · custom */}
                    {isTelegram && mode === "custom" ? (
                        <div className="flex flex-col">
                            <StepRow
                                index={1}
                                total={2}
                                active={!tokenEntered}
                                title={t("channels.connect.botFatherTitle")}
                                body={richText(t("channels.connect.botFatherBody"), {
                                    cmd: (text) => <Command>{text}</Command>,
                                })}
                            >
                                <div>
                                    <Button variant="outline" size="sm" asChild>
                                        <a
                                            href="https://t.me/BotFather"
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            <ArrowSquareOut data-icon="inline-start" />
                                            {t("channels.connect.openBotFather")}
                                        </a>
                                    </Button>
                                </div>
                            </StepRow>
                            <StepRow
                                index={2}
                                total={2}
                                active={tokenEntered}
                                title={t("channels.connect.pasteTokenTitle")}
                                body={t("channels.connect.pasteTokenBody")}
                            >
                                {renderFields(true)}
                            </StepRow>
                        </div>
                    ) : null}

                    {/* DISCORD · your own bot */}
                    {isDiscord && !discordConnectionId ? (
                        <div className="flex flex-col">
                            <StepRow
                                index={1}
                                total={3}
                                active={!tokenEntered}
                                title={t("channels.connect.discordCreateBotTitle")}
                                body={t("channels.connect.discordCreateBotBody")}
                            >
                                <div>
                                    <Button variant="outline" size="sm" asChild>
                                        <a href={DISCORD_APPS_URL} target="_blank" rel="noreferrer">
                                            <ArrowSquareOut data-icon="inline-start" />
                                            {t("channels.connect.openDeveloperPortal")}
                                        </a>
                                    </Button>
                                </div>
                            </StepRow>
                            <StepRow
                                index={2}
                                total={3}
                                active={false}
                                title={t("channels.connect.discordIntentTitle")}
                                body={t("channels.connect.discordIntentBody")}
                            />
                            <StepRow
                                index={3}
                                total={3}
                                active={tokenEntered}
                                title={t("channels.connect.pasteTokenTitle")}
                                body={t("channels.connect.discordPasteTokenBody")}
                            >
                                {renderFields(true)}
                                {!setup && !setupLoading ? (
                                    <div>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                setError(null)
                                                setSetupAttempt((n) => n + 1)
                                            }}
                                        >
                                            {t("common.tryAgain")}
                                        </Button>
                                    </div>
                                ) : null}
                            </StepRow>
                            <span
                                className="pt-2 text-meta text-muted-foreground"
                                data-testid="channels-connect-note"
                            >
                                {note}
                            </span>
                        </div>
                    ) : null}

                    {isDiscord && discordConnectionId ? (
                        <div className="flex flex-col gap-4" data-testid="channels-discord-invite">
                            <div className="flex items-center gap-2 rounded-lg bg-success/10 p-3 text-label text-foreground">
                                <Check size={14} className="text-success" />
                                {t("channels.connect.discordConnected")}
                            </div>
                            <div className="flex flex-col gap-2">
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.discordInviteSteps")}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {t("channels.connect.discordPrivateChannelHint")}
                                </span>
                                {discordInviteError ? (
                                    <Alert
                                        type="error"
                                        showIcon
                                        message={discordInviteError}
                                        data-testid="channels-discord-invite-error"
                                    />
                                ) : null}
                                <div>
                                    {discordInviteUrl ? (
                                        <Button variant="outline" size="sm" asChild>
                                            <a
                                                href={discordInviteUrl}
                                                target="_blank"
                                                rel="noreferrer"
                                                data-testid="channels-discord-invite-link"
                                            >
                                                <ArrowSquareOut data-icon="inline-start" />
                                                {t("channels.connect.addToServer")}
                                            </a>
                                        </Button>
                                    ) : discordInviteError ? (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() =>
                                                discordConnectionId &&
                                                void loadDiscordInvite(discordConnectionId)
                                            }
                                        >
                                            {t("common.tryAgain")}
                                        </Button>
                                    ) : (
                                        <Spinner size="small" />
                                    )}
                                </div>
                            </div>
                        </div>
                    ) : null}

                    {/* TEAMS · your own bot */}
                    {isTeams && !created ? (
                        <div className="flex flex-col">
                            <StepRow
                                index={1}
                                total={4}
                                active={!tokenEntered}
                                title={t("channels.teams.registerTitle")}
                                body={t("channels.teams.registerBody")}
                            >
                                <div>
                                    <Button variant="outline" size="sm" asChild>
                                        <a
                                            href={TEAMS_DEVELOPER_PORTAL_URL}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            <ArrowSquareOut data-icon="inline-start" />
                                            {t("channels.teams.registerLink")}
                                        </a>
                                    </Button>
                                </div>
                            </StepRow>
                            <StepRow
                                index={2}
                                total={4}
                                active={false}
                                title={t("channels.teams.secretTitle")}
                                body={t("channels.teams.secretBody")}
                            />
                            <StepRow
                                index={3}
                                total={4}
                                active={false}
                                title={t("channels.teams.tenantTitle")}
                                body={t("channels.teams.tenantBody")}
                            >
                                <div>
                                    <Button variant="outline" size="sm" asChild>
                                        <a
                                            href={ENTRA_ADMIN_CENTER_URL}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            <ArrowSquareOut data-icon="inline-start" />
                                            {t("channels.teams.tenantLink")}
                                        </a>
                                    </Button>
                                </div>
                            </StepRow>
                            <StepRow
                                index={4}
                                total={4}
                                active={tokenEntered}
                                title={t("channels.teams.pasteTitle")}
                                body={t("channels.teams.pasteBody")}
                            >
                                {renderFields()}
                                {!setup && !setupLoading ? (
                                    <div>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                setError(null)
                                                setSetupAttempt((n) => n + 1)
                                            }}
                                        >
                                            {t("common.tryAgain")}
                                        </Button>
                                    </div>
                                ) : null}
                            </StepRow>
                            <span
                                className="pt-2 text-meta text-muted-foreground"
                                data-testid="channels-connect-note"
                            >
                                {note}
                            </span>
                        </div>
                    ) : null}

                    {isTeams && created ? (
                        <div className="flex flex-col gap-4">
                            <div
                                className="flex items-center gap-2 rounded-lg bg-success/10 p-3 text-label text-foreground"
                                data-testid="channels-teams-connected"
                            >
                                <Check size={14} className="text-success" />
                                {t("channels.teams.connected")}
                            </div>
                            <TeamsAppSetup connection={created} actions={actions} />
                        </div>
                    ) : null}

                    {/* LINEAR · your own app */}
                    {linearBlocked ? (
                        <Alert
                            type="error"
                            showIcon
                            message={t("channels.linear.unreachableTitle")}
                            description={t("channels.linear.unreachableBody", {
                                address: linearSetup.address,
                            })}
                            data-testid="channels-linear-unreachable"
                        />
                    ) : isLinear ? (
                        <div className="flex flex-col">
                            <StepRow
                                index={1}
                                total={2}
                                active={!tokenEntered}
                                title={t("channels.linear.createTitle")}
                                body={t("channels.linear.createBody")}
                            >
                                {linearRenamed ? (
                                    <span
                                        className="text-label text-foreground"
                                        data-testid="channels-linear-renamed"
                                    >
                                        {t("channels.linear.nameChanged", {
                                            agent: agentName,
                                            name: linearSetup.appName ?? "",
                                        })}
                                    </span>
                                ) : null}
                                <div>
                                    {linearSetup?.link ? (
                                        <Button variant="outline" size="sm" asChild>
                                            <a
                                                href={linearSetup.link}
                                                target="_blank"
                                                rel="noreferrer"
                                            >
                                                <ArrowSquareOut data-icon="inline-start" />
                                                {t("channels.linear.openForm")}
                                            </a>
                                        </Button>
                                    ) : (
                                        <Button variant="outline" size="sm" disabled>
                                            <ArrowSquareOut data-icon="inline-start" />
                                            {t("channels.linear.openForm")}
                                        </Button>
                                    )}
                                </div>
                                {linearSetup?.link ? (
                                    <div className="flex flex-col gap-3 pt-2">
                                        <div className="flex flex-col gap-0.5">
                                            <span className={BLOCK_TITLE}>
                                                {t("channels.linear.adminTitle")}
                                            </span>
                                            <span className="text-label text-muted-foreground">
                                                {t("channels.linear.adminBody")}
                                            </span>
                                        </div>
                                        <CopyField
                                            label={t("channels.linear.linkLabel")}
                                            value={linearSetup.link}
                                            testId="channels-linear-form-link"
                                        />
                                        <span className="text-meta text-muted-foreground">
                                            {t("channels.linear.adminReturn")}
                                        </span>
                                    </div>
                                ) : null}
                            </StepRow>
                            <StepRow
                                index={2}
                                total={2}
                                active={tokenEntered}
                                title={t("channels.connect.credsTitle")}
                                body={t("channels.linear.pasteBody")}
                            >
                                {setup || setupLoading ? (
                                    renderFields()
                                ) : (
                                    <div>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                setError(null)
                                                setSetupAttempt((n) => n + 1)
                                            }}
                                        >
                                            {t("common.tryAgain")}
                                        </Button>
                                    </div>
                                )}
                            </StepRow>
                        </div>
                    ) : null}

                    {/* WHATSAPP · your own number */}
                    {isWhatsApp && !created ? (
                        <div className="flex flex-col gap-6">
                            <Alert
                                type="info"
                                showIcon
                                data-testid="channels-connect-note"
                                message={
                                    <>
                                        {note}{" "}
                                        <a
                                            href={WHATSAPP_PRICING_URL}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="text-foreground underline underline-offset-2"
                                        >
                                            {t("channels.connect.whatsappPricing")}
                                        </a>
                                    </>
                                }
                            />
                            <div className="flex flex-col">
                                <StepRow
                                    index={1}
                                    total={3}
                                    active={!tokenEntered}
                                    title={t("channels.connect.metaAppTitle")}
                                    body={t("channels.connect.metaAppBody")}
                                >
                                    <div>
                                        <Button variant="outline" size="sm" asChild>
                                            <a
                                                href={META_APPS_URL}
                                                target="_blank"
                                                rel="noreferrer"
                                            >
                                                <ArrowSquareOut data-icon="inline-start" />
                                                {t("channels.connect.openMetaDashboard")}
                                            </a>
                                        </Button>
                                    </div>
                                </StepRow>
                                <StepRow
                                    index={2}
                                    total={3}
                                    active={false}
                                    title={t("channels.connect.copyValuesTitle")}
                                    body={t("channels.connect.copyValuesBody")}
                                />
                                <StepRow
                                    index={3}
                                    total={3}
                                    active={tokenEntered}
                                    title={t("channels.connect.pasteHereTitle")}
                                    body={t("channels.connect.pasteHereBody")}
                                >
                                    {renderFields()}
                                    {!setup && !setupLoading ? (
                                        <div>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    setError(null)
                                                    setSetupAttempt((n) => n + 1)
                                                }}
                                            >
                                                {t("common.tryAgain")}
                                            </Button>
                                        </div>
                                    ) : null}
                                </StepRow>
                            </div>
                        </div>
                    ) : null}

                    {isWhatsApp && created ? (
                        <div className="flex flex-col gap-4">
                            <div
                                className="flex items-center gap-2 rounded-lg bg-success/10 p-3 text-label text-foreground"
                                data-testid="channels-whatsapp-connected"
                            >
                                <Check size={14} className="text-success" />
                                {t("channels.connect.whatsappConnected")}
                            </div>
                            <WhatsAppWebhook connection={created} />
                        </div>
                    ) : null}
                </ViewStep>

                {cta ? <PaneFooter>{cta}</PaneFooter> : null}
            </div>
        </ViewStep>
    )
}

const IdentityField = ({
    label,
    length,
    max,
    help,
    children,
}: {
    label: string
    length: number
    max: number
    help?: string
    children: React.ReactNode
}) => (
    <Field
        label={label}
        tooltip={help}
        className="gap-1.5"
        labelEnd={
            <span className="text-meta tabular-nums text-muted-foreground">
                {length}/{max}
            </span>
        }
    >
        {children}
    </Field>
)

const SetupFieldInput = ({
    field,
    value,
    onChange,
    placeholder,
    hideLabel = false,
}: {
    field: ChannelSetupField
    value: string
    onChange: (value: string) => void
    placeholder?: string
    hideLabel?: boolean
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const patternError = fieldPatternError(field, value)
    return (
        <Field
            label={hideLabel ? undefined : field.label}
            tooltip={field.help || undefined}
            className="gap-1.5"
            labelEnd={
                !hideLabel && field.required ? (
                    <span className="text-meta text-muted-foreground">{t("common.required")}</span>
                ) : undefined
            }
            error={
                patternError ? (
                    <span data-testid={`channels-field-${field.name}-error`}>{patternError}</span>
                ) : undefined
            }
        >
            {field.secret ? (
                <PasswordInput
                    value={value}
                    placeholder={placeholder}
                    onChange={(e) => onChange(e.target.value)}
                    className="text-code"
                    aria-label={hideLabel ? field.label : undefined}
                    data-testid={`channels-field-${field.name}`}
                />
            ) : (
                <Input
                    value={value}
                    placeholder={placeholder}
                    onChange={(e) => onChange(e.target.value)}
                    className="text-code"
                    aria-label={hideLabel ? field.label : undefined}
                    data-testid={`channels-field-${field.name}`}
                    aria-invalid={patternError ? true : undefined}
                />
            )}
        </Field>
    )
}
