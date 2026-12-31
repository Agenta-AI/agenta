import {useT} from "@agenta/i18n"
import channelsLinearCatalog from "@agenta/i18n/catalogs/channels.linear"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

/** Where a Linear admin finds the app and its teams. */
const LINEAR_API_SETTINGS_URL = "https://linear.app/settings/api"

/** Where the agent answers in Linear. Nothing to switch here: Linear holds the teams. */
export const LinearAnswers = ({name}: {name: string}) => {
    const t = useT(channelsLinearCatalog)
    const rows: {title: string; help: string; action?: React.ReactNode}[] = [
        {
            title: t("channels.linear.mentions"),
            help: t("channels.linear.mentionsBody", {agent: name}),
        },
        {title: t("channels.linear.delegated"), help: t("channels.linear.delegatedBody")},
        {
            title: t("channels.linear.teams"),
            help: t("channels.linear.teamsBody"),
            action: (
                <Button variant="outline" size="sm" asChild>
                    <a href={LINEAR_API_SETTINGS_URL} target="_blank" rel="noreferrer">
                        <ArrowSquareOut data-icon="inline-start" />
                        {t("channels.linear.changeInLinear")}
                    </a>
                </Button>
            ),
        },
    ]
    return rows.map((row) => (
        <div
            key={row.title}
            className="flex items-start gap-4 border-0 border-b border-solid border-border-muted py-3"
        >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body text-foreground">{row.title}</span>
                <span className="text-label text-muted-foreground">{row.help}</span>
            </span>
            {row.action}
        </div>
    ))
}
