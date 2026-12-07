import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Alert} from "@agenta/ui/ui"

import {AgentExportSecretHint} from "./AgentExportSecretHint"

/**
 * The advisory notices at the top: possible secrets were found, and the scan did not cover every
 * file. Neither blocks the export.
 */
export const AgentExportNotices = ({
    secretCount,
    unplaced,
    scanIncomplete,
    note,
}: {
    secretCount: number
    /** Matches the modal has no row for. */
    unplaced: readonly AgentTemplateExportPossibleSecret[]
    scanIncomplete: boolean
    /** The server's own sentence for what went unscanned; shown as is when present. */
    note: string | null
}) => {
    const t = useT(agentsExport)
    return (
        <>
            {secretCount > 0 ? (
                <Alert
                    type="warning"
                    showIcon
                    data-testid="export-secrets-notice"
                    message={t("agents.export.possibleSecretsTitle", {count: secretCount})}
                    description={
                        <div className="flex flex-col gap-1">
                            <span>{t("agents.export.possibleSecretsBody")}</span>
                            <AgentExportSecretHint secrets={unplaced} showPath />
                        </div>
                    }
                />
            ) : null}
            {scanIncomplete ? (
                <Alert
                    type="info"
                    showIcon
                    data-testid="export-scan-incomplete"
                    message={t("agents.export.scanIncomplete")}
                    description={note?.trim() ? note : t("agents.export.scanIncompleteBody")}
                />
            ) : null}
        </>
    )
}
