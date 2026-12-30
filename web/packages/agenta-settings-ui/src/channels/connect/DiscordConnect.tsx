import {useState} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadErrorBanner, LoadingButton, SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {CONNECT_BODY, ConnectFooter, ConnectNote, ConnectSteps} from "./ConnectParts"
import {ConnectButton, RejectionBanner, SetupFields} from "./SetupFields"
import type {PlatformConnectProps} from "./types"
import {useConnectToast} from "./useConnectToast"
import {useCustomSetup} from "./useCustomSetup"

const DISCORD_APPS_URL = "https://discord.com/developers/applications"

/** A new bot answers in a server only after its invite link was used. */
interface Invite {
    connectionId: string
    url: string | null
    loading: boolean
    /** The last read gave no link; its Retry may run. */
    failed: boolean
}

/** Discord: the customer's own bot, then the link that adds it to a server. */
export const DiscordConnect = ({actions, onConnected, onCancel}: PlatformConnectProps) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const toast = useConnectToast()
    const [invite, setInvite] = useState<Invite | null>(null)

    // A retry reads the link again; it never connects again.
    const loadInvite = async (connectionId: string) => {
        setInvite((current) => ({
            connectionId,
            url: null,
            loading: true,
            failed: current?.failed ?? false,
        }))
        const url = await actions.discordInviteUrl(connectionId).catch(() => null)
        setInvite({connectionId, url, loading: false, failed: !url})
    }
    const setup = useCustomSetup({
        platform: "discord",
        actions,
        onCreated: async (connection) => {
            if (connection?.connectionId) {
                toast.connected("discord")
                await loadInvite(connection.connectionId)
                return
            }
            await onConnected()
            toast.connected("discord")
        },
    })

    if (invite)
        return (
            <div
                key="invite"
                className={`${CONNECT_BODY} ag-pane-swap`}
                data-testid="channels-discord-invite"
            >
                <ConnectNote>{t("channels.connect.discordInviteSteps")}</ConnectNote>
                <DiscordInvite
                    invite={invite}
                    onRetry={() => void loadInvite(invite.connectionId)}
                />
                <ConnectFooter>
                    <Button onClick={() => void onConnected()} data-testid="channels-discord-done">
                        {t("common.done")}
                    </Button>
                </ConnectFooter>
            </div>
        )
    return (
        <div key="setup" className={CONNECT_BODY}>
            <RejectionBanner platform="discord" rejection={setup.rejection} />
            <ConnectSteps
                steps={[
                    {
                        title: t("channels.connect.discordCreateBotTitle"),
                        meta: t("channels.connect.discordCreateBotBody"),
                        tooltip: t("channels.connect.discordCreateBotHelp"),
                        href: DISCORD_APPS_URL,
                    },
                    {
                        title: t("channels.connect.discordIntentTitle"),
                        meta: t("channels.connect.discordIntentBody"),
                    },
                    {
                        title: t("channels.connect.pasteTokenTitle"),
                        meta: t("channels.connect.discordPasteTokenBody"),
                    },
                ]}
            />
            <SetupFields
                platform="discord"
                setup={setup}
                help={{bot_token: t("channels.connect.discordNote")}}
            />
            <ConnectFooter onCancel={onCancel} busy={setup.connecting}>
                <ConnectButton setup={setup} label={t("channels.connect.connectBot")} />
            </ConnectFooter>
        </div>
    )
}

const DiscordInvite = ({invite, onRetry}: {invite: Invite; onRetry: () => void}) => {
    const t = useT(channelsConnectCatalog)
    if (invite.url)
        return (
            <SimpleTooltip title={t("channels.connect.discordPrivateChannelHint")}>
                <Button variant="outline" size="sm" className="self-start" asChild>
                    <a
                        href={invite.url}
                        target="_blank"
                        rel="noreferrer"
                        data-testid="channels-discord-invite-link"
                    >
                        <ArrowSquareOut data-icon="inline-start" />
                        {t("channels.connect.addToServer")}
                    </a>
                </Button>
            </SimpleTooltip>
        )
    return invite.failed ? (
        <LoadErrorBanner
            tone="warning"
            text={t("channels.connect.loadInviteFailed")}
            onRetry={onRetry}
            retrying={invite.loading}
        />
    ) : (
        <LoadingButton variant="outline" size="sm" className="self-start" loading>
            <ArrowSquareOut data-icon="inline-start" />
            {t("channels.connect.addToServer")}
        </LoadingButton>
    )
}
