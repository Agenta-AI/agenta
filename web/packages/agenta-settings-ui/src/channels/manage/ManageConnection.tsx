import {useRef, useState} from "react"

import {formatList, useT} from "@agenta/i18n"
import channelsAdvancedCatalog from "@agenta/i18n/catalogs/channels.advanced"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"
import {Banner, IconTile, ListGroup, ListRow, LoadingButton} from "@agenta/ui/composed"
import {SlidersHorizontalIcon} from "@agenta/ui/icons"
import {
    PaneFooter,
    UnsavedChangesDialog,
    usePaneToast,
    type LeaveAnswer,
    type PaneAction,
    type PaneMenuItem,
} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {ViewStep} from "@agenta/ui/view-stack"
import {
    ArrowsClockwiseIcon,
    ArrowSquareOutIcon,
    PauseIcon,
    PlugsIcon,
    PlusIcon,
} from "@phosphor-icons/react"

import {ChannelAdvancedSection} from "../ChannelAdvancedSection"
import {ChannelPeopleSection} from "../ChannelPeopleSection"
import {botHandle, platformLabel, slackInviteHandle} from "../helpers"
import {channelSharingCopy} from "../sharingCopy"
import {TeamsAppSetup} from "../TeamsAppSetup"
import type {ChannelConnection, ChannelsActions} from "../types"
import {useChannelViewChrome, type ChannelViewStep} from "../viewChrome"
import {WhatsAppWebhook} from "../WhatsAppWebhook"

import {AddChannelsStep} from "./AddChannelsStep"
import {AnswersInSection} from "./AnswersInSection"
import {CredentialsSection} from "./CredentialsSection"
import {DisconnectDialog} from "./DisconnectDialog"
import {ManageHero} from "./ManageHero"
import {placeName} from "./parts"
import {PlacesSection} from "./PlacesSection"
import {RevokedBanner} from "./RevokedBanner"
import {useChannelAudience} from "./useChannelAudience"
import {useChannelBehavior} from "./useChannelBehavior"
import {useChannelCredentials} from "./useChannelCredentials"
import {useChannelPicker} from "./useChannelPicker"
import {useChannelPlaces} from "./useChannelPlaces"
import {useDiscordInvite} from "./useDiscordInvite"

const LEVELS = {manage: 0, advanced: 1, add: 1} as const

const addAnotherKey = ({platform, kind}: ChannelConnection) => {
    if (platform === "slack") return "channels.manage.addAnotherWorkspace"
    if (platform === "whatsapp") return "channels.manage.addAnotherNumber"
    return kind === "hosted" ? "channels.manage.addOwnBotToo" : "channels.manage.addAnotherBot"
}

/** A connection that answers as this agent: where, to whom, and with which credentials. */
export const ManageConnection = ({
    connection,
    connectionId,
    agentName,
    hostedHandle,
    actions,
    onDisconnect,
    onAdd,
    onReconnect,
    onTurnOn,
    onCancel,
}: {
    connection: ChannelConnection
    connectionId: string
    agentName: string
    hostedHandle: string
    actions: ChannelsActions
    onDisconnect: () => Promise<void>
    onAdd?: () => void
    onReconnect?: () => void
    onTurnOn?: () => Promise<void>
    onCancel?: () => void
}) => {
    const t = useT(channelsAdvancedCatalog, channelsManageCatalog, commonCatalog, viewStackCatalog)
    const toast = usePaneToast()
    const {platform} = connection
    const name = platformLabel(platform)
    const handle = botHandle(connection, hostedHandle)
    const revoked = connection.status === "revoked"
    const off = Boolean(connection.agentOff)
    // Only a custom install has secrets of its own to replace.
    const custom = connection.kind === "custom"
    // Slack throws the whole install away, so a dead Slack app is repaired by installing again.
    const fix = custom && platform !== "slack" ? "token" : "reconnect"
    const audiencePlatform = platform === "slack" || platform === "telegram" ? platform : null

    const places = useChannelPlaces(connectionId, actions)
    const behavior = useChannelBehavior(platform, connectionId, actions)
    const audience = useChannelAudience(audiencePlatform ? connectionId : null, actions)
    const credentials = useChannelCredentials(platform, connectionId, actions)
    const picker = useChannelPicker(connectionId, actions, places.reload)
    // A revoked bot cannot join a server, so it gets no invite link.
    const invite = useDiscordInvite(
        platform === "discord" && !revoked ? connectionId : null,
        actions,
    )

    const [advanced, setAdvanced] = useState(false)
    const [disconnecting, setDisconnecting] = useState(false)
    const [turningOn, setTurningOn] = useState(false)
    // They stay where the repair showed them, so nothing moves once the token works.
    const [credentialsFirst, setCredentialsFirst] = useState(revoked)
    if (revoked && !credentialsFirst) setCredentialsFirst(true)

    const turnOn = async () => {
        if (!onTurnOn || turningOn) return
        setTurningOn(true)
        try {
            await onTurnOn()
        } catch {
            toast.show({
                id: `channel-turn-on-${connectionId}`,
                kind: "error",
                text: t("channels.manage.turnOnFailed", {platform: name}),
                action: {label: t("common.retry"), onSelect: () => void latestTurnOn.current()},
            })
        } finally {
            setTurningOn(false)
        }
    }
    const latestTurnOn = useRef(turnOn)
    latestTurnOn.current = turnOn

    // --- leaving with a typed token -------------------------------------------- //
    const [leaving, setLeaving] = useState<{go: () => void} | null>(null)
    const leave = (go: () => void) => {
        if (credentials.dirty) setLeaving({go})
        else go()
    }
    const answerLeave = async (answer: LeaveAnswer) => {
        if (!leaving) return
        // A refused token keeps the view, with the error under its field.
        const go = answer === "discard" || (answer === "save" && (await credentials.save()))
        setLeaving(null)
        if (!go) return
        credentials.cancel()
        leaving.go()
    }

    // --- the header ------------------------------------------------------------ //
    const level = picker.open ? "add" : advanced ? "advanced" : "manage"
    const step = (title: string, close: () => void): ChannelViewStep => ({
        title,
        onBack: close,
        onExit: close,
    })
    const telegramUrl =
        platform === "telegram" && connection.handle
            ? `https://t.me/${connection.handle.replace(/^@/, "")}`
            : null
    const headerActions: PaneAction[] = telegramUrl
        ? [
              {
                  key: "open-telegram",
                  label: t("channels.manage.openInTelegram"),
                  icon: <ArrowSquareOutIcon />,
                  display: "icon",
                  onSelect: () => window.open(telegramUrl, "_blank", "noopener,noreferrer"),
              },
          ]
        : []
    const busyReason = turningOn || credentials.saving ? t("common.working") : undefined
    const menu: PaneMenuItem[] = [
        ...(revoked && fix === "reconnect" && onReconnect
            ? [
                  {
                      key: "reconnect",
                      label: t("common.reconnect"),
                      icon: <ArrowsClockwiseIcon />,
                      disabledReason: busyReason,
                      onSelect: () => leave(onReconnect),
                  },
              ]
            : []),
        {
            key: "disconnect",
            label: t("common.disconnect"),
            icon: <PlugsIcon />,
            tone: "destructive",
            disabledReason: busyReason,
            onSelect: () => setDisconnecting(true),
        },
    ]
    useChannelViewChrome({
        guard: leave,
        ...(level === "add"
            ? {step: step(t("channels.manage.addChannelsTitle"), picker.close)}
            : level === "advanced"
              ? {step: step(t("channels.advanced.advanced"), () => setAdvanced(false))}
              : {actions: headerActions, menu}),
    })

    // --- the body -------------------------------------------------------------- //
    const offPlaces = (places.spaces ?? [])
        .filter((space) => space.kind !== "private" && !space.unnamed)
        .map((space) => placeName(platform, space.kind, space.name))
    const banner = revoked ? (
        <RevokedBanner
            platform={platform}
            agentName={agentName}
            fix={fix}
            onUpdateToken={credentials.open ? undefined : () => void credentials.start()}
            onReconnect={onReconnect && (() => leave(onReconnect))}
        />
    ) : off ? (
        <Banner
            tone="neutral"
            icon={<PauseIcon />}
            actions={
                onTurnOn
                    ? [
                          {
                              label: channelSharingCopy.turnOn,
                              onSelect: () => void turnOn(),
                              busy: turningOn,
                          },
                      ]
                    : undefined
            }
        >
            {offPlaces.length
                ? t("channels.manage.connectionOffIn", {
                      agent: agentName,
                      places: formatList(offPlaces, {type: "disjunction", style: "long"}),
                  })
                : t("channels.manage.connectionOff")}
        </Banner>
    ) : null
    const credentialsSection = custom ? (
        <CredentialsSection platform={platform} credentials={credentials} />
    ) : null
    const cancel = credentials.open ? credentials.cancel : onCancel

    const manageLevel = (
        <>
            <ManageHero
                connection={connection}
                hostedHandle={hostedHandle}
                status={revoked ? "attention" : off ? "off" : "live"}
                banner={banner}
            />
            {credentialsFirst ? credentialsSection : null}
            <AnswersInSection
                platform={platform}
                handle={handle}
                control={behavior}
                disabledReason={
                    revoked
                        ? t("channels.manage.fixFirst")
                        : off
                          ? t("channels.manage.turnOnFirst")
                          : undefined
                }
            />
            {platform === "whatsapp" ? null : (
                <PlacesSection
                    platform={platform}
                    handle={platform === "slack" ? slackInviteHandle(connection) : handle}
                    places={places}
                    behavior={behavior.behavior}
                    invite={invite}
                    onAdd={platform === "slack" ? picker.start : undefined}
                />
            )}
            {platform === "whatsapp" ? <WhatsAppWebhook connection={connection} /> : null}
            {platform === "teams" ? (
                <TeamsAppSetup connection={connection} actions={actions} />
            ) : null}
            {audiencePlatform ? (
                <ChannelPeopleSection
                    platform={audiencePlatform}
                    connectionId={connectionId}
                    actions={actions}
                    audience={audience}
                    handle={handle}
                    workspaceName={connection.workspaceName}
                />
            ) : null}
            {credentialsFirst ? null : credentialsSection}
            <ListGroup aria-label={t("channels.advanced.advanced")}>
                <ListRow
                    mark={
                        <IconTile>
                            <SlidersHorizontalIcon />
                        </IconTile>
                    }
                    title={t("channels.advanced.advanced")}
                    onOpen={() => setAdvanced(true)}
                />
            </ListGroup>
            {onAdd ? (
                <ListGroup aria-label={t(addAnotherKey(connection))}>
                    <ListRow
                        mark={
                            <IconTile>
                                <PlusIcon />
                            </IconTile>
                        }
                        title={t(addAnotherKey(connection))}
                        end={{
                            kind: "action",
                            label: t("common.add"),
                            disabledReason: busyReason,
                            onSelect: () => leave(onAdd),
                        }}
                    />
                </ListGroup>
            ) : null}
            <PaneFooter>
                {cancel ? (
                    <Button variant="ghost" disabled={credentials.saving} onClick={cancel}>
                        {t("common.cancel")}
                    </Button>
                ) : null}
                <LoadingButton
                    loading={credentials.saving}
                    disabled={!credentials.canSave}
                    onClick={() => void credentials.save()}
                    data-testid="channels-token-save"
                >
                    {t("common.save")}
                </LoadingButton>
            </PaneFooter>
        </>
    )

    return (
        <>
            <ViewStep step={level} index={LEVELS[level]} className="flex min-w-0 flex-col gap-4">
                {level === "add" ? (
                    <AddChannelsStep picker={picker} handle={slackInviteHandle(connection)} />
                ) : level === "advanced" ? (
                    <ChannelAdvancedSection
                        platform={platform}
                        connectionId={connectionId}
                        actions={actions}
                        answersIn={
                            platform === "whatsapp" || (platform === "telegram" && !custom)
                                ? undefined
                                : {
                                      behavior: behavior.behavior,
                                      failure: behavior.failed
                                          ? {
                                                retrying: behavior.retrying,
                                                onRetry: () => void behavior.reload(),
                                            }
                                          : undefined,
                                      channels: (places.spaces ?? []).filter(
                                          (space) => space.kind !== "private",
                                      ),
                                      onSave: behavior.saveChannels,
                                      busy: behavior.saving !== null,
                                      saving: behavior.saving === "channels",
                                  }
                        }
                    />
                ) : (
                    manageLevel
                )}
            </ViewStep>
            <DisconnectDialog
                connection={connection}
                agentName={agentName}
                open={disconnecting}
                onOpenChange={setDisconnecting}
                onDisconnect={onDisconnect}
            />
            <UnsavedChangesDialog
                question={
                    leaving
                        ? {
                              description: t("ui.viewStack.leaveLoses", {name}),
                              offer: credentials.canSave ? "save" : "discard-only",
                          }
                        : null
                }
                saving={credentials.saving}
                onAnswer={(answer) => void answerLeave(answer)}
            />
        </>
    )
}
