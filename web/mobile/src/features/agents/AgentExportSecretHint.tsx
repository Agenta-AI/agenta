import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Warning} from "@phosphor-icons/react"

/** The possible secrets of one item, under its row. Advisory: it never blocks the export. */
export const AgentExportSecretHint = ({
    secrets,
    showPath = false,
}: {
    secrets: readonly AgentTemplateExportPossibleSecret[] | undefined
    /** Names the file too, for a match the modal has no row for. */
    showPath?: boolean
}) => {
    const t = useT(agentsExport)
    if (!secrets?.length) return null
    return (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0" data-testid="export-secret-hint">
            {secrets.map((secret) => (
                <li
                    key={`${secret.path}:${secret.line}:${secret.code}`}
                    className="flex min-w-0 items-start gap-1.5 text-meta text-warning"
                >
                    <Warning size={14} aria-hidden className="mt-px shrink-0" />
                    <span className="min-w-0 break-words">
                        {showPath
                            ? t("agents.export.possibleSecretAt", {
                                  path: secret.path,
                                  line: secret.line,
                                  message: secret.message,
                              })
                            : t("agents.export.possibleSecretLine", {
                                  line: secret.line,
                                  message: secret.message,
                              })}{" "}
                        <code className="font-mono text-muted-foreground">{secret.excerpt}</code>
                    </span>
                </li>
            ))}
        </ul>
    )
}
