import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {Alert, Button} from "@agenta/ui/ui"
import {ArrowClockwise} from "@phosphor-icons/react"

export const ChatListFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(builderPanelCatalog)
    return (
        <Alert
            type="error"
            showIcon
            className="mx-2"
            message={t("builder.panel.listFailed")}
            action={
                <Button variant="outline" size="xs" onClick={onRetry}>
                    <ArrowClockwise aria-hidden />
                    {t("builder.panel.tryAgain")}
                </Button>
            }
        />
    )
}
