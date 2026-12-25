import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Alert, Button} from "@agenta/ui/ui"

/** The preview could not load: the reason, and a retry. */
export const AgentExportError = ({message, onRetry}: {message: string; onRetry: () => void}) => {
    const t = useT(agentsExport)
    return (
        <Alert
            type="error"
            showIcon
            data-testid="export-load-error"
            message={t("agents.export.loadFailed")}
            description={message}
            action={
                <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                    {t("agents.export.retry")}
                </Button>
            }
        />
    )
}
