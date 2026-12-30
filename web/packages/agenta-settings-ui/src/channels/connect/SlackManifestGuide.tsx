import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import {Banner, SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {CodeBlock} from "../CodeBlock"

import {ConnectNote} from "./ConnectParts"

const SLACK_APPS_URL = "https://api.slack.com/apps"

/** Creating the app in Slack from the manifest we filled in. */
export const SlackManifestGuide = ({manifest}: {manifest: string | null}) => {
    const t = useT(channelsConnectCatalog)
    if (!manifest) return <Banner tone="warning">{t("channels.connect.noManifest")}</Banner>
    return (
        <>
            <ConnectNote>{t("channels.connect.manifestBody")}</ConnectNote>
            <CodeBlock
                label={manifest.trimStart().startsWith("{") ? "manifest.json" : "manifest.yml"}
                code={manifest}
                data-testid="channels-manifest"
            />
            <SimpleTooltip title={t("channels.connect.manifestInstall")}>
                <Button variant="outline" size="sm" className="self-start" asChild>
                    <a href={SLACK_APPS_URL} target="_blank" rel="noreferrer">
                        <ArrowSquareOut data-icon="inline-start" />
                        {t("channels.connect.openSlackSettings")}
                    </a>
                </Button>
            </SimpleTooltip>
        </>
    )
}
