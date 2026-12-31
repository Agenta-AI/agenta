import {useCallback, useEffect, useRef, useState} from "react"

import {useT, createT, type CatalogKey} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsLabelsCatalog from "@agenta/i18n/catalogs/channels.labels"
import channelsLinearCatalog from "@agenta/i18n/catalogs/channels.linear"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import channelsTeamsCatalog from "@agenta/i18n/catalogs/channels.teams"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ItemViewTitle, PasswordInput, SimpleTooltip} from "@agenta/ui/composed"
import {scrollBehavior} from "@agenta/ui/styles"
import {Alert, Button, Checkbox, Input, Spinner, Switch} from "@agenta/ui/ui"
import {PaneFooter} from "@agenta/ui/view-stack"
import {
    AppWindow,
    ArrowSquareOut,
    ArrowsLeftRight,
    ChatCircle,
    Hash,
    Plus,
    UsersThree,
    Warning,
} from "@phosphor-icons/react"

import {chatTypeOf, nameSpacesFrom} from "./actions"
import {ChannelAdvancedSection} from "./ChannelAdvancedSection"
import {ChannelPeopleSection} from "./ChannelPeopleSection"
import {ChoiceCards} from "./ChoiceCards"
import {
    BLOCK_TITLE,
    NOOP_ACTIONS,
    ROW_BUTTON,
    SECTION_LABEL,
    acceptsAnySecret,
    answeringAgentName,
    botHandle,
    canSaveSecrets,
    connectionKindLabel,
    connectionRowText,
    connectionScope,
    disconnectSubject,
    errorMessage,
    formatConnectedOn,
    hasChannels,
    platformLabel,
    slackInviteHandle,
} from "./helpers"
import {platformLogo} from "./icons"
import {LinearAnswers} from "./LinearAnswers"
import {channelSharingCopy} from "./sharingCopy"
import {TeamsAppSetup} from "./TeamsAppSetup"
import type {
    ChannelBehaviorState,
    ChannelConnection,
    ChannelPlatform,
    ChannelSetupField,
    ChannelSpace,
    ChannelSpaceCandidate,
    ChannelSpaceKind,
    ChannelsActions,
} from "./types"
import {WhatsAppWebhook} from "./WhatsAppWebhook"

const tNow = createT(
    channelsActionsCatalog,
    channelsLabelsCatalog,
    channelsLinearCatalog,
    channelsManageCatalog,
    commonCatalog,
)

/**
 * The manage view for a connected channel: where it answers, who may message it, its
 * credentials, the Advanced channel tool settings, and disconnect. Every change saves through `ChannelsActions` at once; a rejected
 * call shows its message next to the row and the row re-reads its own state.
 *
 * When the connection answers as another agent the panel offers to move it here instead, or to
 * give this agent a bot of its own.
 */

export interface ChannelManagePanelProps {
    connection: ChannelConnection
    /** The agent whose page is open; decides whether the "connect here" offer shows. */
    agentId?: string
    agentName: string
    workspaceName?: string
    /** The hosted bot/app handle to show, e.g. "@newagentabot". */
    hostedHandle?: string
    /** The real actions; defaults to no-op actions for previews. */
    actions?: ChannelsActions
    /** Retarget this connection to the current agent. */
    onConnectHere: () => Promise<void>
    onDisconnect: () => Promise<void>
    /** Start another connection on this platform. */
    onAdd?: () => void
    /** Open the connect flow on the custom method, so this agent gets a bot of its own. */
    onUseOwnBot?: () => void
    /** Open the connect flow again for this connection, to replace a dead install. */
    onReconnect?: () => void
    /** Turn the binding that answers here back on. */
    onTurnOn?: () => Promise<void>
}

/** The secret fields a token update asks for when the backend declares none. */
const fallbackSecrets = (platform: ChannelPlatform): ChannelSetupField[] =>
    ({
        telegram: [
            {
                name: "bot_token",
                label: tNow("channels.manage.botToken"),
                secret: true,
                required: true,
            },
        ],
        discord: [
            {
                name: "bot_token",
                label: tNow("channels.manage.botToken"),
                secret: true,
                required: true,
            },
        ],
        whatsapp: [
            {
                name: "access_token",
                label: tNow("channels.manage.accessToken"),
                secret: true,
                required: true,
            },
            {
                name: "app_secret",
                label: tNow("channels.manage.appSecret"),
                secret: true,
                required: true,
            },
        ],
        slack: [
            {
                name: "bot_token",
                label: tNow("channels.manage.botUserOAuthToken"),
                secret: true,
                required: true,
            },
            {
                name: "signing_secret",
                label: tNow("channels.manage.signingSecret"),
                secret: true,
                required: true,
            },
        ],
        teams: [
            {
                name: "client_secret",
                label: tNow("channels.manage.clientSecretValue"),
                secret: true,
                required: true,
            },
        ],
        linear: [
            {
                name: "client_secret",
                label: tNow("channels.linear.clientSecret"),
                secret: true,
                required: true,
            },
            {
                name: "signing_secret",
                label: tNow("channels.linear.signingSecret"),
                secret: true,
                required: true,
            },
        ],
    })[platform]

/** The name of a platform's shared places, as the "group" switch says it. WhatsApp and Linear
 *  have no such switch. */
const PLACES_TITLES: Record<ChannelPlatform, CatalogKey<typeof channelsManageCatalog>> = {
    slack: "channels.manage.channels",
    telegram: "channels.manage.groupChats",
    whatsapp: "channels.manage.groupChats",
    discord: "channels.manage.channels",
    teams: "channels.manage.channelsAndGroupChats",
    linear: "channels.manage.channels",
}

/** A discovered place's stable identity: its kind and platform address. */
const candidateKey = (candidate: ChannelSpaceCandidate): string =>
    `${candidate.kind}:${JSON.stringify(candidate.externalLocator)}`

const spaceIcon = (kind: ChannelSpaceKind, platform: ChannelPlatform) => {
    const type = chatTypeOf(kind, platform)
    if (type === "dm") return <ChatCircle size={15} />
    return type === "channel" ? <Hash size={15} /> : <UsersThree size={15} />
}

const SECTION_TITLE = `pb-1 ${SECTION_LABEL}`
const ROW = "border-0 border-b border-solid border-border-muted py-3"

export const ChannelManagePanel = ({
    connection,
    agentId,
    agentName,
    hostedHandle = "@agenta",
    actions = NOOP_ACTIONS,
    onConnectHere,
    onDisconnect,
    onAdd,
    onUseOwnBot,
    onReconnect,
    onTurnOn,
}: ChannelManagePanelProps) => {
    const t = useT(
        channelsActionsCatalog,
        channelsLabelsCatalog,
        channelsLinearCatalog,
        channelsManageCatalog,
        channelsTeamsCatalog,
        commonCatalog,
    )
    const isSlack = connection.platform === "slack"
    const isTelegram = connection.platform === "telegram"
    const isWhatsApp = connection.platform === "whatsapp"
    const isDiscord = connection.platform === "discord"
    const isTeams = connection.platform === "teams"
    const isLinear = connection.platform === "linear"
    const channels = hasChannels(connection.platform)
    const name = platformLabel(connection.platform)
    const connectionId = connection.connectionId
    const handle = botHandle(connection, hostedHandle)
    const inviteHandle = slackInviteHandle(connection)

    const [confirming, setConfirming] = useState(false)
    const [busy, setBusy] = useState<"disconnect" | "connect-here" | "turn-on" | null>(null)
    // Which action failed decides where its message shows: next to the button that ran it.
    const [error, setError] = useState<{
        kind: "disconnect" | "connect-here" | "turn-on"
        message: string
    } | null>(null)

    const revoked = connection.status === "revoked"
    const scope = connectionScope(connection, agentId)
    const unassigned = scope === "unassigned"
    const elsewhere = scope === "elsewhere" || unassigned
    // "Who can message it" limits this agent's binding; the panel of another agent's
    // connection ("elsewhere") has no binding of this agent to limit.
    const hasPeople = (isSlack || isTelegram || isLinear) && !elsewhere
    const otherAgent = unassigned ? t("channels.manage.noAgent") : answeringAgentName(connection)
    const connectedOn = formatConnectedOn(connection.connectedAt)
    // Only a custom install has secrets of its own to replace.
    const canUpdateToken = connection.kind === "custom"
    // Slack throws the whole install away, so a dead Slack app is repaired by installing again.
    const revokedOffersToken = canUpdateToken && !isSlack
    const [conflictChoice, setConflictChoice] = useState<"move" | "own">("move")

    // --- where it answers ------------------------------------------------------ //
    const [spaces, setSpaces] = useState<ChannelSpace[] | null>(null)
    const [spacesError, setSpacesError] = useState<string | null>(null)

    const loadSpaces = useCallback(async () => {
        if (!connectionId) return
        setSpacesError(null)
        let listed: ChannelSpace[]
        try {
            listed = await actions.listSpaces(connectionId)
        } catch (e) {
            setSpaces([])
            setSpacesError(
                errorMessage(e, tNow("channels.manage.loadSpacesFailed", {platform: name})),
            )
            return
        }
        setSpaces(listed)
        // A place first seen through a message has no stored name; discovery knows it.
        if (!listed.some((space) => space.unnamed)) return
        try {
            // Every place listed here is one the bot is in, so its own channel list has the names.
            const discovered = await actions.discoverSpaces(connectionId, {memberOnly: true})
            setSpaces(nameSpacesFrom(listed, discovered))
        } catch {
            /* keep the stand-in names */
        }
    }, [actions, connectionId, name])

    // What the empty place list says: how a place first appears. WhatsApp and Linear have no list.
    const emptyPlaces: Record<ChannelPlatform, string | null> = {
        slack: t("channels.manage.emptySlack", {handle: inviteHandle}),
        telegram: t("channels.manage.emptyGroups", {handle}),
        discord: `${t("channels.manage.emptyDiscord", {handle})} ${t("channels.manage.discordPrivateChannelHint")}`,
        whatsapp: null,
        teams: t("channels.manage.emptyTeams", {handle}),
        linear: null,
    }

    // --- the Discord invite link, from the connection's setup document ---------- //
    const [discordInviteUrl, setDiscordInviteUrl] = useState<string | null>(null)
    const [discordInviteError, setDiscordInviteError] = useState<string | null>(null)
    // Bumped by "Try again" to read the link again.
    const [discordInviteAttempt, setDiscordInviteAttempt] = useState(0)
    useEffect(() => {
        // A revoked bot cannot join a server, so it gets no invite link.
        if (!isDiscord || !connectionId || elsewhere || revoked) return
        let cancelled = false
        const fallback = tNow("channels.manage.loadInviteFailed")
        setDiscordInviteError(null)
        actions
            .discordInviteUrl(connectionId)
            .then((url) => {
                if (cancelled) return
                setDiscordInviteUrl(url)
                if (!url) setDiscordInviteError(fallback)
            })
            .catch((e) => {
                if (!cancelled) setDiscordInviteError(errorMessage(e, fallback))
            })
        return () => {
            cancelled = true
        }
    }, [isDiscord, connectionId, elsewhere, revoked, actions, discordInviteAttempt])

    // --- the picker behind "Add channel" --------------------------------------- //
    const [pickerOpen, setPickerOpen] = useState(false)
    const [candidates, setCandidates] = useState<ChannelSpaceCandidate[] | null>(null)
    const [pickerError, setPickerError] = useState<string | null>(null)
    const [pickerQuery, setPickerQuery] = useState("")
    // The candidates checked to add, by key, so a reloaded list keeps them checked.
    const [picked, setPicked] = useState<string[]>([])
    const [adding, setAdding] = useState(false)
    // Only the latest listing may replace the list: an add or a newer listing makes an older one stale.
    const listingRun = useRef(0)

    const openPicker = async () => {
        if (!connectionId) return
        setPickerOpen(true)
        setPickerError(null)
        setPickerQuery("")
        setPicked([])
        // The last list shows at once; the fresh one replaces it, since a large workspace is slow to list.
        const run = ++listingRun.current
        try {
            const fresh = await actions.discoverSpaces(connectionId)
            if (run !== listingRun.current) return
            setCandidates(fresh)
            // A channel checked in the kept list may be gone or added in the fresh one.
            const open = new Set(fresh.filter((c) => !c.isConfigured).map(candidateKey))
            setPicked((current) => current.filter((key) => open.has(key)))
        } catch (e) {
            if (run !== listingRun.current) return
            setCandidates((current) => current ?? [])
            setPickerError(errorMessage(e, t("channels.actions.discoverSpacesFailed")))
        }
    }

    const togglePicked = (candidate: ChannelSpaceCandidate, checked: boolean) => {
        const key = candidateKey(candidate)
        setPicked((current) =>
            checked
                ? current.includes(key)
                    ? current
                    : [...current, key]
                : current.filter((k) => k !== key),
        )
    }

    const addPicked = async () => {
        const chosen = (candidates ?? []).filter((c) => picked.includes(candidateKey(c)))
        if (!connectionId || !chosen.length) return
        setPickerError(null)
        setAdding(true)
        const failed: string[] = []
        let firstError: unknown = null
        for (const candidate of chosen) {
            try {
                await actions.addSpace(connectionId, candidate)
            } catch (e) {
                failed.push(candidateKey(candidate))
                firstError = firstError ?? e
            }
        }
        setAdding(false)
        // The kept list shows on the next open, so it must not offer these again.
        const added = chosen.map(candidateKey).filter((key) => !failed.includes(key))
        listingRun.current++
        setCandidates(
            (current) =>
                current?.map((c) =>
                    added.includes(candidateKey(c)) ? {...c, isConfigured: true} : c,
                ) ?? current,
        )
        await loadSpaces()
        if (failed.length) {
            // Keep the ones that failed checked, so a retry adds only those.
            setPicked(failed)
            setPickerError(errorMessage(firstError, t("channels.actions.addSpaceFailed")))
            const run = ++listingRun.current
            try {
                const fresh = await actions.discoverSpaces(connectionId)
                if (run === listingRun.current) setCandidates(fresh)
            } catch {
                /* keep the list as it was */
            }
            return
        }
        setPickerOpen(false)
    }

    // --- the two behavior switches --------------------------------------------- //
    const [behavior, setBehavior] = useState<ChannelBehaviorState | null>(null)
    // One save of where it answers at a time: the switches and the Advanced row write the
    // same rule set, so each control is off while any of them saves.
    const [behaviorSaving, setBehaviorSaving] = useState<"dm" | "group" | "channels" | null>(null)
    const [behaviorError, setBehaviorError] = useState<string | null>(null)

    const loadBehavior = useCallback(async () => {
        if (!connectionId) return
        setBehaviorError(null)
        try {
            setBehavior(await actions.readBehavior(connection.platform, connectionId))
        } catch (e) {
            setBehavior(null)
            setBehaviorError(errorMessage(e, tNow("channels.actions.readBehaviorFailed")))
        }
    }, [actions, connectionId, connection.platform])

    const toggleBehavior = async (key: "dm" | "group", value: boolean) => {
        if (!connectionId || !behavior || behaviorSaving !== null) return
        const next = {...behavior, [key]: value}
        setBehavior(next)
        setBehaviorSaving(key)
        setBehaviorError(null)
        let writeError: string | null = null
        try {
            await actions.writeBehavior(connection.platform, connectionId, next)
        } catch (e) {
            writeError = errorMessage(e, t("channels.actions.saveSettingFailed"))
        } finally {
            // Re-read partial writes, but do not erase the failed-save feedback.
            await loadBehavior()
            if (writeError) setBehaviorError(writeError)
            setBehaviorSaving(null)
        }
    }

    /** The Advanced "Channels it answers in" row: the switches and the row write one rule set. */
    const saveChannels = async (channels: string[] | null) => {
        if (!connectionId || !behavior || behaviorSaving !== null) return
        const next = {...behavior, spaceIds: channels}
        setBehaviorSaving("channels")
        let writeError: unknown = null
        try {
            await actions.writeBehavior(connection.platform, connectionId, next)
        } catch (e) {
            writeError = e
        } finally {
            await loadBehavior()
            setBehaviorSaving(null)
        }
        if (writeError) throw writeError
    }

    // --- replacing the secrets of a custom install ------------------------------ //
    const [tokenOpen, setTokenOpen] = useState(false)
    const [tokenFields, setTokenFields] = useState<ChannelSetupField[] | null>(null)
    const [tokenValues, setTokenValues] = useState<Record<string, string>>({})
    const [tokenSaving, setTokenSaving] = useState(false)
    const [tokenSaved, setTokenSaved] = useState(false)
    const [tokenError, setTokenError] = useState<string | null>(null)

    // The form opens far below "Try it in Linear", so bring it into view.
    const tokenFormRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (isLinear && tokenOpen && tokenFields)
            tokenFormRef.current?.scrollIntoView?.({block: "nearest", behavior: scrollBehavior()})
    }, [isLinear, tokenOpen, tokenFields])

    const openTokenForm = async () => {
        setTokenOpen(true)
        setTokenError(null)
        setTokenSaved(false)
        if (tokenFields) return
        try {
            const setup = await actions.loadSetup(connection.platform)
            const secrets = setup.fields.filter((field) => field.secret)
            setTokenFields(secrets.length ? secrets : fallbackSecrets(connection.platform))
        } catch {
            setTokenFields(fallbackSecrets(connection.platform))
        }
    }

    const saveToken = async () => {
        if (!connectionId || !tokenFields) return
        setTokenSaving(true)
        setTokenError(null)
        try {
            const credentials: Record<string, string> = {}
            for (const field of tokenFields) {
                const value = tokenValues[field.name]?.trim()
                if (value) credentials[field.name] = value
            }
            await actions.updateCredentials(connectionId, credentials, {
                reactivate: connection.status === "revoked",
            })
            setTokenValues({})
            setTokenOpen(false)
            setTokenSaved(true)
            // A good secret revives the connection; re-read so the revoked banner goes away.
            await actions.reload().catch(() => {
                /* the save landed; a stale status row is not worth an error */
            })
        } catch (e) {
            setTokenError(
                errorMessage(e, t("channels.manage.credentialsRejected", {platform: name})),
            )
        } finally {
            setTokenSaving(false)
        }
    }

    // The backend keeps a secret left empty, so a token rotation does not force the operator
    // to find the others again.
    const tokenValid = canSaveSecrets(
        connection,
        tokenFields ?? [],
        (field) => !!tokenValues[field.name]?.trim(),
    )

    // Everything below hangs off this agent's channel agent row, which "elsewhere" lacks.
    useEffect(() => {
        if (elsewhere || !connectionId) return
        void loadSpaces()
        if (!isLinear) void loadBehavior()
    }, [elsewhere, connectionId, isLinear, loadSpaces, loadBehavior])

    const run = async (
        kind: "disconnect" | "connect-here" | "turn-on",
        action: () => Promise<void>,
    ) => {
        setBusy(kind)
        setError(null)
        try {
            await action()
        } catch (e) {
            setError({
                kind,
                message: errorMessage(
                    e,
                    kind === "disconnect"
                        ? t("channels.manage.disconnectFailed", {platform: name})
                        : kind === "turn-on"
                          ? t("channels.manage.turnOnFailed", {platform: name})
                          : t("channels.manage.connectHereFailed", {
                                platform: name,
                                agent: agentName,
                            }),
                ),
            })
        } finally {
            setBusy(null)
        }
    }

    const allBehaviorRows: {key: "dm" | "group"; title: string; help: string}[] = [
        {
            key: "dm",
            title: t("channels.labels.directMessages"),
            help: isSlack
                ? t("channels.manage.dmHelpSlack", {handle})
                : t("channels.manage.dmHelp"),
        },
        {
            key: "group",
            title: t(PLACES_TITLES[connection.platform]),
            help: isTeams
                ? t("channels.manage.groupHelpTeams", {handle})
                : channels
                  ? t("channels.manage.groupHelpSlack", {handle})
                  : t("channels.manage.groupHelp"),
        },
    ]
    // WhatsApp is one-to-one only: there is no group chat to switch.
    const behaviorRows = isWhatsApp
        ? allBehaviorRows.filter((row) => row.key === "dm")
        : allBehaviorRows

    // Every private chat is its own space, but to the reader they are all "Direct messages".
    const places: ChannelSpace[] | null =
        spaces === null
            ? null
            : [
                  ...(spaces.some((space) => space.kind === "private")
                      ? [
                            {
                                id: "direct-messages",
                                kind: "private" as const,
                                name: t("channels.labels.directMessages"),
                            },
                        ]
                      : []),
                  ...spaces.filter((space) => space.kind !== "private"),
              ]
    // A place a behavior switch turned off stays listed, marked off; so does a channel left
    // unchecked under "Only these channels".
    const placeOff = (space: ChannelSpace): boolean => {
        if (behavior === null) return false
        if (space.kind === "private") return !behavior.dm
        if (!behavior.group) return true
        return behavior.spaceIds !== null && !behavior.spaceIds.includes(space.id)
    }

    const {title} = connectionRowText(connection, hostedHandle)
    // The binding is off: nothing answers until it is turned on.
    const off = !!connection.agentOff
    const linearName = connection.handle || agentName
    // Linear cannot check the signing secret, so only a first message proves the setup.
    const noMessageYet = isLinear && !revoked && !off && !connection.chats.length && !spaces?.length
    // One row per connection; the channels it sits in are listed inside it.
    const offPlaces = (spaces ?? [])
        .filter((space) => space.kind !== "private")
        .map((space) =>
            isSlack && space.kind === "topic" && !space.name.startsWith("#")
                ? `#${space.name}`
                : space.name,
        )
    // The off row needs a host that can turn the binding on (one that wires agent sharing).
    const offBlock =
        off && onTurnOn ? (
            <div className="flex flex-col gap-3" data-testid="channels-off">
                <div className="flex items-center gap-3 px-1">
                    <span className="flex size-8 flex-none items-center justify-center rounded-md bg-secondary">
                        {platformLogo(connection.platform, 16)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="truncate text-label text-foreground">
                            {channelSharingCopy.connectionRow(
                                name,
                                (isSlack ? connection.workspaceName : null) || handle,
                            )}
                        </span>
                        <span className="text-label text-muted-foreground">
                            {offPlaces.length
                                ? channelSharingCopy.offIn(offPlaces)
                                : channelSharingCopy.off}
                        </span>
                    </span>
                    <Button
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void run("turn-on", onTurnOn)}
                        data-testid="channels-turn-on"
                    >
                        {busy === "turn-on" ? <Spinner size="small" /> : null}
                        {channelSharingCopy.turnOn}
                    </Button>
                </div>
                {error?.kind === "turn-on" ? (
                    <Alert type="error" showIcon message={error.message} />
                ) : null}
            </div>
        ) : null
    const telegramUrl =
        isTelegram && connection.handle
            ? `https://t.me/${connection.handle.replace(/^@/, "")}`
            : null
    const openLink = telegramUrl
        ? {url: telegramUrl, label: t("channels.manage.openInTelegram")}
        : connection.linearUrlKey
          ? {
                url: `https://linear.app/${connection.linearUrlKey}`,
                label: t("channels.linear.openInLinear"),
            }
          : null

    const tokenForm = tokenOpen ? (
        <div
            ref={tokenFormRef}
            className="flex flex-col gap-3 rounded-lg bg-muted p-3"
            data-testid="channels-token-form"
        >
            {tokenError ? <Alert type="error" showIcon message={tokenError} /> : null}
            {isLinear ? (
                <div className="flex flex-col gap-0.5">
                    <span className={BLOCK_TITLE}>{t("channels.linear.clientId")}</span>
                    <span className="break-all text-code text-foreground">
                        {connection.clientId}
                    </span>
                    <span className="text-meta text-muted-foreground">
                        {t("channels.linear.clientIdFixed")}
                    </span>
                </div>
            ) : null}
            {tokenFields ? (
                tokenFields.map((field, index) => (
                    <label key={field.name} className="flex flex-col gap-1.5">
                        <span className="flex items-center justify-between gap-2">
                            <span className={BLOCK_TITLE}>{field.label}</span>
                            {isLinear && revoked && index === 0 ? (
                                <span className="text-meta text-muted-foreground">
                                    {t("common.required")}
                                </span>
                            ) : null}
                        </span>
                        {index > 0 || acceptsAnySecret(connection) ? (
                            <span className="text-meta text-muted-foreground">
                                {t("channels.manage.leaveEmpty")}
                            </span>
                        ) : null}
                        <PasswordInput
                            value={tokenValues[field.name] ?? ""}
                            onChange={(e) =>
                                setTokenValues((values) => ({
                                    ...values,
                                    [field.name]: e.target.value,
                                }))
                            }
                            className="text-code"
                            data-testid={`channels-token-${field.name}`}
                        />
                    </label>
                ))
            ) : (
                <div className="flex items-center gap-2 text-label text-muted-foreground">
                    <Spinner size="small" /> {t("channels.manage.loadingSetup", {platform: name})}
                </div>
            )}
            <div className="flex justify-end gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    disabled={tokenSaving}
                    onClick={() => setTokenOpen(false)}
                >
                    {t("common.cancel")}
                </Button>
                <Button
                    size="sm"
                    disabled={!tokenFields || !tokenValid || tokenSaving}
                    onClick={() => void saveToken()}
                    data-testid="channels-token-save"
                >
                    {tokenSaving ? <Spinner size="small" /> : null}
                    {t("common.save")}
                </Button>
            </div>
        </div>
    ) : null

    // --- answering as another agent: move it here, or get a bot of its own ------------- //
    if (elsewhere) {
        const canOwn = !!onUseOwnBot
        const choice = canOwn ? conflictChoice : "move"
        return (
            <div
                className="flex min-h-full flex-1 flex-col gap-6"
                data-testid="channels-connect-here"
            >
                <div className="flex gap-3 rounded-lg bg-warning/10 p-3.5">
                    <ArrowsLeftRight size={18} className="mt-px flex-none text-muted-foreground" />
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-label text-foreground">
                            {unassigned
                                ? t("channels.manage.unassignedTitle", {title})
                                : t("channels.manage.elsewhereTitle", {
                                      title,
                                      agent: otherAgent,
                                  })}
                        </span>
                        <span className="text-label text-muted-foreground">
                            {unassigned
                                ? t("channels.manage.unassignedHelp", {agent: agentName})
                                : t("channels.manage.elsewhereHelp")}
                        </span>
                    </div>
                </div>
                {error?.kind === "connect-here" ? (
                    <Alert type="error" showIcon message={error.message} />
                ) : null}
                {canOwn ? (
                    <div className="flex flex-col gap-2">
                        <span className={SECTION_LABEL}>
                            {t("channels.manage.howConnect", {agent: agentName})}
                        </span>
                        <ChoiceCards
                            options={[
                                {
                                    value: "move" as const,
                                    icon: <ArrowsLeftRight />,
                                    title: unassigned
                                        ? t("channels.manage.connectItHere")
                                        : t("channels.manage.moveItHere"),
                                    desc: unassigned
                                        ? t("channels.manage.moveDescUnassigned", {
                                              agent: agentName,
                                              title,
                                          })
                                        : t("channels.manage.moveDesc", {
                                              other: otherAgent,
                                              title,
                                          }),
                                },
                                {
                                    value: "own" as const,
                                    icon: <AppWindow />,
                                    title:
                                        isSlack || isLinear
                                            ? t("channels.manage.useOwnApp")
                                            : isWhatsApp
                                              ? t("channels.manage.connectAnotherNumber")
                                              : t("channels.manage.useOwnBot"),
                                    desc: unassigned
                                        ? t(
                                              isSlack
                                                  ? "channels.manage.ownDescSlack"
                                                  : isWhatsApp
                                                    ? "channels.manage.ownDescWhatsApp"
                                                    : isLinear
                                                      ? "channels.linear.ownDesc"
                                                      : "channels.manage.ownDescBot",
                                              {agent: agentName},
                                          )
                                        : t(
                                              isSlack
                                                  ? "channels.manage.keepDescSlack"
                                                  : isWhatsApp
                                                    ? "channels.manage.keepDescWhatsApp"
                                                    : isLinear
                                                      ? "channels.linear.keepDesc"
                                                      : "channels.manage.keepDescBot",
                                              {other: otherAgent, title, agent: agentName},
                                          ),
                                },
                            ]}
                            value={choice}
                            onChange={setConflictChoice}
                            testId="channels-own-bot-offer"
                        />
                    </div>
                ) : null}
                <PaneFooter>
                    <Button
                        disabled={busy !== null}
                        onClick={() => {
                            if (choice === "own") onUseOwnBot?.()
                            else void run("connect-here", onConnectHere)
                        }}
                    >
                        {busy === "connect-here" ? <Spinner size="small" /> : null}
                        {choice === "own"
                            ? t("common.continue")
                            : unassigned
                              ? t("channels.manage.connectAgent", {agent: agentName})
                              : t("channels.manage.moveItHere")}
                    </Button>
                </PaneFooter>
            </div>
        )
    }

    return (
        <div className="flex min-h-full flex-1 flex-col gap-6">
            {/* --- what is connected --- */}
            <ItemViewTitle
                className="border-0 border-b border-solid border-border-muted pb-5"
                mark={
                    <span className="relative box-border flex size-6 items-center justify-center rounded-md bg-secondary">
                        {platformLogo(connection.platform, 14)}
                        <span
                            className={`absolute -right-0.5 -top-0.5 size-2 rounded-round border border-solid border-background ${
                                revoked
                                    ? "bg-destructive"
                                    : off
                                      ? "bg-border-strong"
                                      : noMessageYet
                                        ? "bg-muted-foreground"
                                        : "bg-success"
                            }`}
                        />
                    </span>
                }
                title={title}
                description={
                    <span className="block truncate">
                        <span
                            className={
                                revoked
                                    ? "text-destructive"
                                    : off || noMessageYet
                                      ? "text-muted-foreground"
                                      : "text-success"
                            }
                        >
                            {revoked
                                ? t("channels.manage.notAnswering")
                                : off
                                  ? channelSharingCopy.off
                                  : noMessageYet
                                    ? t("channels.linear.noMessageYet")
                                    : t("common.live")}
                        </span>
                        {` · ${connectionKindLabel(connection)}`}
                        {isSlack && connection.handle ? ` · ${connection.handle}` : ""}
                        {connectedOn ? ` · ${t("channels.manage.since", {date: connectedOn})}` : ""}
                    </span>
                }
                actions={
                    openLink ? (
                        <SimpleTooltip title={openLink.label}>
                            <Button
                                variant="ghost"
                                size="icon-compact"
                                asChild
                                aria-label={openLink.label}
                            >
                                <a href={openLink.url} target="_blank" rel="noreferrer">
                                    <ArrowSquareOut />
                                </a>
                            </Button>
                        </SimpleTooltip>
                    ) : null
                }
            />

            {revoked ? (
                <div
                    className="flex items-start gap-2.5 rounded-lg bg-destructive/10 p-3"
                    data-testid="channels-revoked"
                >
                    <Warning size={16} className="mt-0.5 flex-none text-destructive" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="text-label font-medium text-foreground">
                            {isLinear
                                ? t("channels.linear.refusedTitle")
                                : isWhatsApp
                                  ? t("channels.manage.metaRejectedToken")
                                  : isTeams
                                    ? t("channels.manage.microsoftRejectedSecret")
                                    : revokedOffersToken
                                      ? isDiscord
                                          ? t("channels.manage.discordRevokedToken")
                                          : t("channels.manage.telegramRevokedToken")
                                      : t("channels.manage.appUninstalled", {platform: name})}
                        </span>
                        <span className="text-label text-muted-foreground">
                            {isLinear
                                ? t("channels.linear.refusedBody", {agent: agentName})
                                : isWhatsApp
                                  ? t("channels.manage.revokedHelpWhatsApp", {
                                        agent: agentName,
                                    })
                                  : isTeams
                                    ? t("channels.manage.revokedHelpTeams", {
                                          agent: agentName,
                                      })
                                    : revokedOffersToken
                                      ? t(
                                            isDiscord
                                                ? "channels.manage.revokedHelpDiscord"
                                                : "channels.manage.revokedHelpTelegram",
                                            {agent: agentName},
                                        )
                                      : t("channels.manage.revokedHelpApp", {
                                            agent: agentName,
                                        })}
                        </span>
                        {revokedOffersToken ? (
                            tokenOpen ? null : (
                                <div className={`flex flex-wrap gap-2 ${isLinear ? "pt-1" : ""}`}>
                                    <Button size="sm" onClick={() => void openTokenForm()}>
                                        {isLinear
                                            ? t("channels.linear.updateCredentials")
                                            : t("channels.manage.updateToken")}
                                    </Button>
                                    {isLinear && onAdd ? (
                                        <Button variant="outline" size="sm" onClick={onAdd}>
                                            {t("channels.linear.connectNewApp")}
                                        </Button>
                                    ) : null}
                                </div>
                            )
                        ) : onReconnect ? (
                            <div>
                                <Button size="sm" onClick={onReconnect}>
                                    {t("common.reconnect")}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                </div>
            ) : null}

            {revoked && tokenOpen ? tokenForm : null}

            {offBlock}

            {noMessageYet || (isLinear && tokenSaved && !revoked) ? (
                <div
                    className="flex flex-col gap-1.5 rounded-lg bg-muted p-3"
                    data-testid="channels-linear-try"
                >
                    <span className={BLOCK_TITLE}>{t("channels.linear.tryTitle")}</span>
                    <span className="text-label text-muted-foreground">
                        {t("channels.linear.tryBody", {agent: linearName})}
                    </span>
                    <div className="pt-1">
                        <Button variant="outline" size="sm" onClick={() => void openTokenForm()}>
                            {t("channels.linear.updateSigningSecret")}
                        </Button>
                    </div>
                </div>
            ) : null}

            {/* --- the two switches --- */}
            {isLinear ? (
                <div className="flex flex-col">
                    <span className={SECTION_TITLE}>{t("channels.manage.answersIn")}</span>
                    <LinearAnswers name={linearName} />
                </div>
            ) : (
                <div className="flex flex-col">
                    <span className={SECTION_TITLE}>{t("channels.manage.answersIn")}</span>
                    {behaviorError ? <Alert type="error" showIcon message={behaviorError} /> : null}
                    {behaviorRows.map((row) => (
                        <div key={row.key} className={`flex items-start gap-4 ${ROW}`}>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="text-body text-foreground">{row.title}</span>
                                <span className="text-label text-muted-foreground">{row.help}</span>
                            </span>
                            {behaviorSaving === row.key ? <Spinner size="small" /> : null}
                            <Switch
                                size="sm"
                                checked={behavior?.[row.key] ?? true}
                                disabled={behavior === null || behaviorSaving !== null}
                                onCheckedChange={(value) => void toggleBehavior(row.key, value)}
                                aria-label={row.title}
                                data-testid={`channels-behavior-${row.key}`}
                            />
                        </div>
                    ))}

                    {/* --- where it answers --- */}
                    <div className="flex flex-col pt-5">
                        <div className="flex items-center justify-between pb-1">
                            <span className={SECTION_LABEL}>
                                {isTeams
                                    ? t("channels.manage.channelsAndGroupChats")
                                    : channels
                                      ? t("channels.manage.channelsItsIn")
                                      : isWhatsApp
                                        ? t("channels.manage.chats")
                                        : t("channels.manage.groups")}
                            </span>
                            {discordInviteUrl ? (
                                <Button variant="ghost" size="xs" asChild>
                                    <a
                                        href={discordInviteUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        data-testid="channels-discord-invite-link"
                                    >
                                        <Plus data-icon="inline-start" />
                                        {t("channels.manage.addToServer")}
                                    </a>
                                </Button>
                            ) : discordInviteError ? (
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => setDiscordInviteAttempt((n) => n + 1)}
                                    data-testid="channels-discord-invite-retry"
                                >
                                    {t("common.tryAgain")}
                                </Button>
                            ) : null}
                            {isSlack && !pickerOpen ? (
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => void openPicker()}
                                    data-testid="channels-add-space"
                                >
                                    <Plus data-icon="inline-start" />
                                    {t("channels.manage.addChannel")}
                                </Button>
                            ) : null}
                        </div>
                        {discordInviteError ? (
                            <Alert
                                type="error"
                                showIcon
                                message={discordInviteError}
                                data-testid="channels-discord-invite-error"
                            />
                        ) : null}
                        {spacesError ? <Alert type="error" showIcon message={spacesError} /> : null}
                        {places === null ? (
                            <div
                                className={`flex items-center gap-2 text-label text-muted-foreground ${ROW}`}
                            >
                                <Spinner size="small" /> {t("channels.labels.loading")}
                            </div>
                        ) : (
                            places.map((space) => (
                                <div
                                    key={space.id}
                                    className={`flex items-center gap-2.5 ${ROW}`}
                                    data-testid="channels-space"
                                >
                                    <span className="flex flex-none text-muted-foreground">
                                        {spaceIcon(space.kind, connection.platform)}
                                    </span>
                                    <span
                                        className={`flex-1 truncate text-label ${
                                            placeOff(space)
                                                ? "text-muted-foreground"
                                                : "text-foreground"
                                        }`}
                                    >
                                        {space.name}
                                    </span>
                                    <span className="flex-none text-label text-muted-foreground">
                                        {placeOff(space)
                                            ? t("channels.manage.off")
                                            : space.kind === "private"
                                              ? ""
                                              : t("channels.manage.mentionsOnly")}
                                    </span>
                                </div>
                            ))
                        )}

                        {pickerOpen ? (
                            <div
                                className="mt-3 flex flex-col gap-2 rounded-lg bg-muted p-3"
                                data-testid="channels-space-picker"
                            >
                                <span className="text-label text-muted-foreground">
                                    {t("channels.manage.pickerHint", {handle: inviteHandle})}
                                </span>
                                {pickerError ? (
                                    <Alert type="error" showIcon message={pickerError} />
                                ) : null}
                                <Input
                                    value={pickerQuery}
                                    onChange={(e) => setPickerQuery(e.target.value)}
                                    placeholder={t("channels.manage.searchChannels")}
                                    className="text-label"
                                    data-testid="channels-space-search"
                                />
                                {(() => {
                                    if (candidates === null)
                                        return (
                                            <div className="flex items-center gap-2 text-label text-muted-foreground">
                                                <Spinner size="small" />{" "}
                                                {t("channels.labels.looking")}
                                            </div>
                                        )
                                    const fresh = candidates.filter((c) => !c.isConfigured)
                                    const query = pickerQuery.trim().toLowerCase().replace(/^#/, "")
                                    const shown = query
                                        ? fresh.filter((c) =>
                                              c.displayName
                                                  .toLowerCase()
                                                  .replace(/^#/, "")
                                                  .includes(query),
                                          )
                                        : fresh
                                    if (!shown.length)
                                        return (
                                            <span className="text-label text-muted-foreground">
                                                {query
                                                    ? t("channels.manage.noChannelMatches", {
                                                          query: pickerQuery.trim(),
                                                      })
                                                    : t("channels.manage.noNewChannels")}
                                            </span>
                                        )
                                    return (
                                        <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                                            {shown.map((candidate) => {
                                                // A private channel the bot is not in: only a Slack
                                                // member can invite it.
                                                const blocked =
                                                    candidate.membership === "invite_required"
                                                return (
                                                    <label
                                                        key={`${candidate.kind}-${candidate.displayName}`}
                                                        className={`${ROW_BUTTON} flex items-center gap-2.5 rounded-md px-2.5 py-2 transition-colors duration-[var(--duration-fast)] ${
                                                            blocked
                                                                ? "cursor-not-allowed opacity-70"
                                                                : "cursor-pointer hover:bg-accent"
                                                        }`}
                                                        data-testid="channels-space-candidate"
                                                    >
                                                        <Checkbox
                                                            checked={picked.includes(
                                                                candidateKey(candidate),
                                                            )}
                                                            disabled={blocked || adding}
                                                            onCheckedChange={(value) =>
                                                                togglePicked(
                                                                    candidate,
                                                                    value === true,
                                                                )
                                                            }
                                                            aria-label={candidate.displayName}
                                                        />
                                                        <span className="flex flex-none text-muted-foreground">
                                                            {spaceIcon(
                                                                candidate.kind,
                                                                connection.platform,
                                                            )}
                                                        </span>
                                                        <span className="flex-1 truncate text-label text-foreground">
                                                            {candidate.displayName}
                                                        </span>
                                                        {blocked ? (
                                                            <span className="flex-none text-meta text-muted-foreground">
                                                                {t(
                                                                    "channels.manage.runInviteFirst",
                                                                )}
                                                            </span>
                                                        ) : candidate.membership === "member" ? (
                                                            <span className="flex-none text-meta text-muted-foreground">
                                                                {t("channels.manage.inChannel")}
                                                            </span>
                                                        ) : null}
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    )
                                })()}
                                <div className="flex justify-end gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={adding}
                                        onClick={() => setPickerOpen(false)}
                                    >
                                        {t("common.cancel")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        disabled={adding || !picked.length}
                                        onClick={() => void addPicked()}
                                        data-testid="channels-space-add"
                                    >
                                        {adding ? <Spinner size="small" /> : null}
                                        {picked.length > 1
                                            ? t("channels.manage.addChannels", {
                                                  count: picked.length,
                                              })
                                            : t("channels.manage.addChannel")}
                                    </Button>
                                </div>
                            </div>
                        ) : null}

                        {isWhatsApp || places?.length !== 0 ? null : (
                            <span className="py-3 text-label text-muted-foreground">
                                {emptyPlaces[connection.platform]}
                            </span>
                        )}
                    </div>
                </div>
            )}

            {/* --- where Meta delivers messages (WhatsApp only) --- */}
            {isWhatsApp ? (
                <div className="flex flex-col gap-2">
                    <span className={SECTION_TITLE}>{t("channels.manage.webhook")}</span>
                    <WhatsAppWebhook connection={connection} />
                </div>
            ) : null}

            {/* --- where Teams delivers messages, and the app to install (Teams only) --- */}
            {isTeams ? (
                <div className="flex flex-col gap-2">
                    <span className={SECTION_TITLE}>{t("channels.teams.appSection")}</span>
                    <TeamsAppSetup connection={connection} actions={actions} />
                </div>
            ) : null}

            {/* --- who may message it, and its credentials --- */}
            {hasPeople || canUpdateToken ? (
                <div className="flex flex-col">
                    <span className={SECTION_TITLE}>{t("channels.manage.access")}</span>
                    {hasPeople && connectionId ? (
                        <ChannelPeopleSection
                            platform={connection.platform}
                            connectionId={connectionId}
                            actions={actions}
                            handle={handle}
                            workspaceName={connection.workspaceName}
                        />
                    ) : null}
                    {canUpdateToken ? (
                        <div className={`flex items-center gap-4 ${ROW}`}>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="text-body text-foreground">
                                    {isSlack || isLinear
                                        ? t("channels.manage.appCredentials")
                                        : isWhatsApp
                                          ? t("channels.manage.accessToken")
                                          : isTeams
                                            ? t("channels.manage.clientSecret")
                                            : t("channels.manage.botToken")}
                                </span>
                                <span className="tracking-widest text-label text-muted-foreground">
                                    ••••••••••••
                                </span>
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void openTokenForm()}
                                data-testid="channels-update-token"
                            >
                                {t("common.update")}
                            </Button>
                        </div>
                    ) : null}
                    {!revoked && tokenOpen ? <div className="pt-3">{tokenForm}</div> : null}
                    {tokenSaved ? (
                        <div className="pt-3">
                            <Alert
                                type="success"
                                showIcon
                                message={t("channels.manage.credentialsSaved")}
                            />
                        </div>
                    ) : null}
                </div>
            ) : null}

            {onAdd ? (
                <div className="flex items-center justify-between gap-3">
                    <span className="text-label text-muted-foreground">
                        {isSlack
                            ? t("channels.manage.addAnotherWorkspace")
                            : isLinear
                              ? t("channels.linear.addAnotherWorkspace")
                              : isWhatsApp
                                ? t("channels.manage.addAnotherNumber")
                                : connection.kind === "hosted"
                                  ? t("channels.manage.addOwnBotToo")
                                  : t("channels.manage.addAnotherBot")}
                    </span>
                    <Button variant="outline" size="sm" onClick={onAdd}>
                        {t("common.add")}
                    </Button>
                </div>
            ) : null}

            {connectionId && connection.platform !== "linear" ? (
                <ChannelAdvancedSection
                    platform={connection.platform}
                    connectionId={connectionId}
                    actions={actions}
                    answersIn={
                        isWhatsApp || elsewhere || (isTelegram && connection.kind === "hosted")
                            ? undefined
                            : {
                                  behavior,
                                  channels: (spaces ?? []).filter(
                                      (space) => space.kind !== "private",
                                  ),
                                  onSave: saveChannels,
                                  busy: behaviorSaving !== null,
                              }
                    }
                />
            ) : null}

            <PaneFooter>
                {error?.kind === "disconnect" ? (
                    <Alert type="error" showIcon message={error.message} className="w-full" />
                ) : null}
                {confirming ? (
                    <div className="flex w-full flex-col gap-2.5">
                        <span className="text-label text-foreground">
                            {isLinear
                                ? t("channels.linear.disconnectConfirm", {
                                      agent: linearName,
                                      workspace: connection.workspaceName ?? "",
                                  })
                                : t(
                                      connection.status === "pending"
                                          ? "channels.manage.disconnectPendingConfirm"
                                          : "channels.manage.disconnectConfirm",
                                      {subject: disconnectSubject(connection), agent: agentName},
                                  )}
                        </span>
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="outline"
                                disabled={busy !== null}
                                onClick={() => setConfirming(false)}
                            >
                                {t("common.cancel")}
                            </Button>
                            <Button
                                variant="destructive-ghost"
                                disabled={busy !== null}
                                onClick={() => void run("disconnect", onDisconnect)}
                                data-testid="channels-disconnect-confirm"
                            >
                                {busy === "disconnect" ? <Spinner size="small" /> : null}
                                {t("common.disconnect")}
                            </Button>
                        </div>
                    </div>
                ) : (
                    // The quiet destructive start action, as "Remove from agent".
                    <div className="flex w-full items-center">
                        <Button
                            variant="destructive-ghost"
                            className="-ml-2"
                            disabled={busy !== null}
                            onClick={() => setConfirming(true)}
                            data-testid="channels-disconnect"
                        >
                            {t("common.disconnect")}
                        </Button>
                    </div>
                )}
            </PaneFooter>
        </div>
    )
}
