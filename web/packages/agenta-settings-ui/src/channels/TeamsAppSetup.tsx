import {useState} from "react"

import {useT} from "@agenta/i18n"
import channelsTeamsCatalog from "@agenta/i18n/catalogs/channels.teams"
import {GroupLabel, LoadErrorBanner} from "@agenta/ui/composed"
import {DownloadSimpleIcon as DownloadSimple} from "@agenta/ui/icons"

import {CopyField} from "./CopyField"
import {downloadSetupDocument} from "./helpers"
import type {ChannelConnection, ChannelsActions} from "./types"

/** The app package of a Teams connection. It is read only on a press: the zip is large. */
export const useTeamsAppDownload = (connection: ChannelConnection, actions: ChannelsActions) => {
    const t = useT(channelsTeamsCatalog)
    const [downloading, setDownloading] = useState(false)
    const [failed, setFailed] = useState(false)
    const {connectionId} = connection

    const download = async () => {
        if (!connectionId) return
        setDownloading(true)
        const document = await actions.teamsAppPackage(connectionId).catch(() => null)
        setFailed(!document || !downloadSetupDocument(document))
        setDownloading(false)
    }
    return {
        downloading,
        failed,
        download: () => void download(),
        disabledReason: connectionId ? undefined : t("channels.teams.notReady"),
        /** Where the file goes, on hover. */
        help: `${t("channels.teams.upload")} ${t("channels.teams.noUpload")}`,
    }
}

export type TeamsAppDownload = ReturnType<typeof useTeamsAppDownload>

/** One line with Retry when the package did not come. */
export const TeamsDownloadError = ({app}: {app: TeamsAppDownload}) => {
    const t = useT(channelsTeamsCatalog)
    return app.failed ? (
        <div data-testid="channels-teams-download-error">
            <LoadErrorBanner
                tone="warning"
                text={t("channels.teams.loadError")}
                onRetry={app.download}
                retrying={app.downloading}
            />
        </div>
    ) : null
}

/** The address that the bot of a Teams connection sends messages to. */
export const TeamsEndpoint = ({connection}: {connection: ChannelConnection}) => {
    const t = useT(channelsTeamsCatalog)
    return (
        <CopyField
            mono
            label={t("channels.teams.endpointLabel")}
            value={connection.webhookUrl ?? ""}
            data-testid="channels-teams-endpoint"
        />
    )
}

/** The Teams section of the manage view: the app to download and the messaging endpoint. */
export const TeamsAppSetup = ({
    connection,
    actions,
}: {
    connection: ChannelConnection
    actions: ChannelsActions
}) => {
    const t = useT(channelsTeamsCatalog)
    const app = useTeamsAppDownload(connection, actions)
    return (
        <div className="flex flex-col gap-1.5" data-testid="channels-teams-app">
            <GroupLabel
                action={{
                    kind: "text",
                    label: t("channels.teams.download"),
                    icon: <DownloadSimple aria-hidden />,
                    onSelect: app.download,
                    busy: app.downloading,
                    tooltip: app.help,
                    disabledReason: app.disabledReason,
                }}
            >
                {t("channels.teams.appSection")}
            </GroupLabel>
            <div className="flex flex-col gap-3">
                <TeamsDownloadError app={app} />
                <TeamsEndpoint connection={connection} />
            </div>
        </div>
    )
}
