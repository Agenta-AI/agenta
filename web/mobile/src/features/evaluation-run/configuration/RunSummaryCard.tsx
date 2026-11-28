import {CopyValueButton} from "@agenta/chat/value-view"
import {
    evaluationRunQueryAtomFamily,
    runTagLabels,
    type RunHeader,
} from "@agenta/entities/evaluationRun"
import {UserAuthorLabel} from "@agenta/entities/shared/user"
import {formatDate, richText, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {Badge, Button} from "@agenta/ui/ui"
import {PencilSimple} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {RunStatusTag} from "../overview/RunStatusTag"

const MISSING = "—"

/** The run's creation time in the reader's language, as the page header writes it. */
function formatCreatedAt(value: string | null): string {
    const date = value ? new Date(value) : null
    return date && !Number.isNaN(date.getTime())
        ? formatDate(date, {dateStyle: "medium", timeStyle: "short"})
        : MISSING
}

/** The old app's short id: the first 8 and the last 4 characters. */
const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id)

/**
 * The run's identity: status, name, description, who made it and when, tags and the run id, with
 * "Edit" when the reader may edit the run.
 */
export const RunSummaryCard = ({
    runId,
    header,
    onEdit,
}: {
    runId: string
    header: RunHeader
    /** Absent when the run cannot be edited. */
    onEdit?: () => void
}) => {
    const t = useT(runConfigurationCatalog, commonCatalog)
    const run = useAtomValue(evaluationRunQueryAtomFamily(runId)).data
    const name = run?.name?.trim() ?? ""
    const tags = runTagLabels(run?.tags)

    return (
        <section
            aria-label={t("evaluations.runConfiguration.runSummary")}
            className="box-border flex min-w-0 flex-col gap-3 rounded-lg border border-solid border-border bg-card p-4"
        >
            <div className="flex items-center justify-between gap-2">
                <RunStatusTag status={header.status} />
                {onEdit ? (
                    <Button type="button" variant="ghost" size="sm" onClick={onEdit}>
                        <PencilSimple aria-hidden size={14} />
                        {t("common.edit")}
                    </Button>
                ) : null}
            </div>
            <div className="flex min-w-0 flex-col gap-1">
                <h2 className="m-0 break-words text-title text-foreground">{name || MISSING}</h2>
                {header.description ? (
                    <p className="m-0 break-words text-body text-muted-foreground">
                        {header.description}
                    </p>
                ) : null}
            </div>
            <p className="m-0 text-body text-muted-foreground">
                {richText(
                    t("evaluations.runConfiguration.createdBy", {
                        date: formatCreatedAt(header.createdAt),
                    }),
                    {
                        author: () => (
                            <UserAuthorLabel userId={header.createdById} fallback={MISSING} />
                        ),
                    },
                )}
            </p>
            {tags.length > 0 ? (
                <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
                    {tags.map((tag) => (
                        <li key={tag}>
                            <Badge variant="default">{tag}</Badge>
                        </li>
                    ))}
                </ul>
            ) : null}
            <div className="flex min-w-0 items-center gap-1.5">
                <code className="min-w-0 truncate text-code-sm text-muted-foreground" title={runId}>
                    {shortId(runId)}
                </code>
                <CopyValueButton
                    value={runId}
                    label={t("evaluations.runConfiguration.copyRunId")}
                    className="shrink-0"
                />
            </div>
        </section>
    )
}
