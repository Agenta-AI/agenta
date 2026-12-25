import {AssertionSummary, EvaluatorResultRow, ValueViewProvider} from "@agenta/chat/value-view"
import {isHumanOrigin} from "@agenta/entities/evaluationRun"
import {useT} from "@agenta/i18n"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import {
    TimestampCell,
    traceEvaluatorSummary,
    type EvaluatorResultsCardProps,
} from "@agenta/observability-ui"
import {Button} from "@agenta/ui/ui"

import {chatProseClassName, markdownIcons} from "@/features/chat/AssistantMarkdown"

/**
 * The card a click on a trace's Evaluators summary opens: the passed count, each evaluator with
 * its metrics (failed first), and "Open trace" to the drawer.
 */
export const TraceEvaluatorResultsCard = ({
    results,
    record,
    onOpenTrace,
}: EvaluatorResultsCardProps) => {
    const t = useT(columnsCatalog, valueViewCatalog)
    const summary = traceEvaluatorSummary(results)
    return (
        <ValueViewProvider markdownClassName={chatProseClassName} markdownIcons={markdownIcons}>
            <div className="flex flex-col">
                <div className="flex items-end justify-between gap-3 border-0 border-b border-solid border-border-muted px-4 pt-3 pb-2">
                    <div className="flex gap-6">
                        {summary.kind !== "none" ? <AssertionSummary summary={summary} /> : null}
                    </div>
                    <div className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
                        <span className="truncate">{record.span_name}</span>
                        <span aria-hidden>·</span>
                        <TimestampCell timestamp={record.created_at} />
                    </div>
                </div>
                <div className="max-h-75 overflow-y-auto px-4">
                    {results.map((result) => (
                        <EvaluatorResultRow
                            key={result.key}
                            name={result.evaluatorName}
                            summary={result.summary}
                            badge={
                                result.count > 1 ? (
                                    <span className="shrink-0 text-meta text-muted-foreground">
                                        {t("observabilityUi.columns.resultsCount", {
                                            count: result.count,
                                        })}
                                    </span>
                                ) : undefined
                            }
                            binaryWords={isHumanOrigin(result.origin) ? "trueFalse" : "passFail"}
                        />
                    ))}
                </div>
                <div className="flex items-center justify-between gap-3 px-4 pt-2 pb-3">
                    <span className="text-meta text-muted-foreground">
                        {t("observabilityUi.columns.resultsFailedFirst")}
                    </span>
                    {onOpenTrace ? (
                        <Button size="sm" variant="outline" onClick={onOpenTrace}>
                            {t("chat.valueView.openTrace")}
                        </Button>
                    ) : null}
                </div>
            </div>
        </ValueViewProvider>
    )
}

export default TraceEvaluatorResultsCard
