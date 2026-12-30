import {useState} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import channelsTeamsCatalog from "@agenta/i18n/catalogs/channels.teams"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadingButton} from "@agenta/ui/composed"
import {DownloadSimpleIcon as DownloadSimple} from "@agenta/ui/icons"
import {Button} from "@agenta/ui/ui"

import {TeamsDownloadError, TeamsEndpoint, useTeamsAppDownload} from "../TeamsAppSetup"
import type {ChannelConnection} from "../types"

import {CONNECT_BODY, ConnectFooter, ConnectSteps} from "./ConnectParts"
import {ConnectButton, RejectionBanner, SetupFields} from "./SetupFields"
import type {PlatformConnectProps} from "./types"
import {useConnectToast} from "./useConnectToast"
import {useCustomSetup} from "./useCustomSetup"

const DEVELOPER_PORTAL_URL = "https://dev.teams.microsoft.com/bots"
const ENTRA_ADMIN_CENTER_URL = "https://entra.microsoft.com"

/** Microsoft Teams: the customer's own bot, then its endpoint and the app to install. */
export const TeamsConnect = ({actions, onConnected, onCancel}: PlatformConnectProps) => {
    const t = useT(channelsConnectCatalog, channelsTeamsCatalog)
    const toast = useConnectToast()
    const [created, setCreated] = useState<ChannelConnection | null>(null)
    const setup = useCustomSetup({
        platform: "teams",
        actions,
        onCreated: async (connection) => {
            if (connection?.connectionId) setCreated(connection)
            else await onConnected()
            toast.connected("teams")
        },
    })

    if (created)
        return <InstallTeamsApp connection={created} actions={actions} onDone={onConnected} />
    return (
        <div key="setup" className={CONNECT_BODY}>
            <RejectionBanner platform="teams" rejection={setup.rejection} />
            <ConnectSteps
                steps={[
                    {
                        title: t("channels.teams.registerTitle"),
                        meta: t("channels.teams.registerBody"),
                        tooltip: t("channels.teams.registerHelp"),
                        href: DEVELOPER_PORTAL_URL,
                    },
                    {
                        title: t("channels.teams.secretTitle"),
                        meta: t("channels.teams.secretBody"),
                        tooltip: t("channels.teams.secretHelp"),
                    },
                    {
                        title: t("channels.teams.tenantTitle"),
                        meta: t("channels.teams.tenantBody"),
                        href: ENTRA_ADMIN_CENTER_URL,
                    },
                    {
                        title: t("channels.teams.pasteTitle"),
                        meta: t("channels.teams.pasteBody"),
                        tooltip: t("channels.connect.telegramCustomNote"),
                    },
                ]}
            />
            <SetupFields platform="teams" setup={setup} />
            <ConnectFooter onCancel={onCancel} busy={setup.connecting}>
                <ConnectButton setup={setup} label={t("channels.connect.connectBot")} />
            </ConnectFooter>
        </div>
    )
}

/** What is left to do in Teams after the connect. */
const InstallTeamsApp = ({
    connection,
    actions,
    onDone,
}: {
    connection: ChannelConnection
    actions: PlatformConnectProps["actions"]
    onDone: PlatformConnectProps["onConnected"]
}) => {
    const t = useT(channelsTeamsCatalog, commonCatalog)
    const app = useTeamsAppDownload(connection, actions)
    return (
        <div className={`${CONNECT_BODY} ag-pane-swap`} data-testid="channels-teams-connected">
            <ConnectSteps
                steps={[
                    {
                        title: t("channels.teams.endpointTitle"),
                        meta: t("channels.teams.endpointBody"),
                        tooltip: t("channels.teams.endpointHelp"),
                    },
                    {
                        title: t("channels.teams.installTitle"),
                        meta: t("channels.teams.installBody"),
                        tooltip: app.help,
                        end: (
                            <LoadingButton
                                variant="ghost"
                                size="sm"
                                loading={app.downloading}
                                disabledReason={app.disabledReason}
                                onClick={app.download}
                                data-testid="channels-teams-download"
                            >
                                <DownloadSimple data-icon="inline-start" />
                                {t("channels.teams.download")}
                            </LoadingButton>
                        ),
                    },
                ]}
            />
            <TeamsDownloadError app={app} />
            <TeamsEndpoint connection={connection} />
            <ConnectFooter>
                <Button onClick={() => void onDone()} data-testid="channels-teams-done">
                    {t("common.done")}
                </Button>
            </ConnectFooter>
        </div>
    )
}
