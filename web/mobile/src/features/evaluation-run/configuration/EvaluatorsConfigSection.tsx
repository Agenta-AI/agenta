import {useState} from "react"

import {
    matchesEvaluatorSearch,
    runConfigEvaluatorSummary,
    type RunConfigEvaluatorItem,
} from "@agenta/entities/evaluationRun"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {Button, EmptyState, PageToolbar, SkeletonBlock} from "@agenta/ui/ui"
import {PlusIcon} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"

import {ConfigSection} from "./ConfigSection"
import {EVALUATOR_LIST_COLUMNS, EvaluatorConfigRow} from "./EvaluatorConfigRow"
import type {EvaluatorConfig} from "./useEvaluatorConfigs"

const asItem = (evaluator: EvaluatorConfig): RunConfigEvaluatorItem => ({
    name: evaluator.name,
    outputNames: evaluator.outputs.map((field) => field.name),
    typeLabel: evaluator.typeLabel,
    human: evaluator.human,
    version: evaluator.latest ? null : evaluator.version,
})

/** A row while its evaluator loads: the loaded row's height and columns (STATE-02). */
const PendingRow = () => (
    <div
        role="row"
        aria-hidden
        className={`${EVALUATOR_LIST_COLUMNS} h-row-single items-center border-0 border-t border-solid border-border-muted px-3`}
    >
        <span />
        <SkeletonBlock className="h-3 w-48 max-w-full" />
        <SkeletonBlock className="hidden h-3 w-32 @min-[42rem]:block" />
        <SkeletonBlock className="h-3 w-6" />
        <span />
    </div>
)

/** A row whose evaluator did not load: it keeps the name, says so, and reads it again. */
const FailedRow = ({name, onRetry}: {name: string; onRetry: () => void}) => {
    const t = useT(runConfigurationCatalog, commonCatalog)
    return (
        <div
            role="row"
            data-testid="evaluator-row-failed"
            className="flex h-row-single min-w-0 items-center gap-2 border-0 border-t border-solid border-border-muted pl-10 pr-3"
        >
            <span className="min-w-0 truncate text-label text-foreground">{name}</span>
            <span className="min-w-0 flex-1 truncate text-meta text-destructive">
                {t("evaluations.runConfiguration.evaluatorFailed")}
            </span>
            <Button type="button" variant="outline" size="xs" onClick={onRetry}>
                {t("common.tryAgain")}
            </Button>
        </div>
    )
}

/**
 * The Evaluators section: a summary line, search, "Expand all" and "Add evaluator", then one
 * folding row per evaluator.
 */
export const EvaluatorsConfigSection = ({
    evaluators,
    onAdd,
    idSuffix = "",
    diff,
}: {
    evaluators: readonly EvaluatorConfig[]
    onAdd?: () => void
    /** Keeps the section id unique when several runs show side by side. */
    idSuffix?: string
    /** Compare mode: the evaluators that differ from the base run's, and whether one is missing. */
    diff?: {evaluators: Record<string, boolean>; missing: boolean}
}) => {
    const t = useT(runConfigurationCatalog)
    const queryClient = useQueryClient()
    const [search, setSearch] = useState("")
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())

    const items = evaluators.map(asItem)
    const shown = evaluators.filter((_, index) => matchesEvaluatorSearch(items[index], search))
    const openable = shown.filter((evaluator) => !evaluator.pending && !evaluator.failed)
    const allOpen = openable.length > 0 && openable.every((evaluator) => open.has(evaluator.key))
    const summary = runConfigEvaluatorSummary(items)
    const filtered = search.trim().length > 0

    const subtitle =
        evaluators.length === 0
            ? null
            : filtered
              ? t("evaluations.runConfiguration.evaluatorsShown", {
                    count: summary.count,
                    shown: shown.length,
                })
              : [
                    t("evaluations.runConfiguration.evaluatorCount", {count: summary.count}),
                    summary.human > 0 && summary.automatic > 0
                        ? t("evaluations.runConfiguration.evaluatorKinds", {
                              automatic: summary.automatic,
                              human: summary.human,
                          })
                        : null,
                    summary.sharedVersion === null
                        ? null
                        : t("evaluations.runConfiguration.sharedVersion", {
                              version: summary.sharedVersion,
                          }),
                ]
                    .filter(Boolean)
                    .join(" · ")

    const toggle = (key: string) =>
        setOpen((current) => {
            const next = new Set(current)
            if (!next.delete(key)) next.add(key)
            return next
        })

    const toggleAll = () =>
        setOpen(allOpen ? new Set() : new Set(openable.map((evaluator) => evaluator.key)))

    const retry = (evaluator: EvaluatorConfig) => {
        void queryClient.invalidateQueries({
            queryKey: ["workflows", "artifact", evaluator.evaluatorId],
        })
        void queryClient.invalidateQueries({
            queryKey: ["workflows", "latestRevision", evaluator.evaluatorId],
        })
        if (evaluator.revisionId) {
            void queryClient.invalidateQueries({
                queryKey: ["workflows", "revision", evaluator.revisionId],
            })
        }
    }

    const addButton = onAdd ? (
        <Button type="button" variant="outline" size="sm" onClick={onAdd}>
            <PlusIcon aria-hidden size={14} />
            {t("evaluations.runConfiguration.addEvaluator")}
        </Button>
    ) : null

    return (
        <ConfigSection
            id={`config-evaluators${idSuffix}`}
            differs={diff?.missing}
            title={t("evaluations.runConfiguration.evaluators")}
            subtitle={subtitle}
        >
            {evaluators.length === 0 ? (
                <EmptyState
                    image="simple"
                    description={t("evaluations.runConfiguration.noEvaluators")}
                >
                    {addButton}
                </EmptyState>
            ) : (
                <>
                    <PageToolbar
                        className="mb-0"
                        search={search}
                        onSearchChange={setSearch}
                        searchPlaceholder={t("evaluations.runConfiguration.searchEvaluators")}
                        actions={
                            openable.length > 0 ? (
                                <Button type="button" variant="ghost" size="sm" onClick={toggleAll}>
                                    {allOpen
                                        ? t("evaluations.runConfiguration.collapseAll")
                                        : t("evaluations.runConfiguration.expandAll")}
                                </Button>
                            ) : null
                        }
                        end={addButton}
                    />
                    <div
                        role="table"
                        className="@container box-border min-w-0 overflow-hidden rounded-lg border border-solid border-border"
                    >
                        <div
                            role="row"
                            className={`${EVALUATOR_LIST_COLUMNS} h-8 items-center bg-muted px-3 text-meta text-muted-foreground`}
                        >
                            <span />
                            <span role="columnheader">
                                {t("evaluations.runConfiguration.evaluator")}
                            </span>
                            <span role="columnheader" className="hidden @min-[42rem]:block">
                                {t("evaluations.runConfiguration.returns")}
                            </span>
                            <span role="columnheader">
                                {t("evaluations.runConfiguration.version")}
                            </span>
                            <span />
                        </div>
                        {shown.map((evaluator) =>
                            evaluator.failed ? (
                                <FailedRow
                                    key={evaluator.key}
                                    name={evaluator.name}
                                    onRetry={() => retry(evaluator)}
                                />
                            ) : evaluator.pending ? (
                                <PendingRow key={evaluator.key} />
                            ) : (
                                <EvaluatorConfigRow
                                    key={evaluator.key}
                                    evaluator={evaluator}
                                    open={open.has(evaluator.key)}
                                    onToggle={() => toggle(evaluator.key)}
                                    differs={diff?.evaluators[evaluator.evaluatorId]}
                                />
                            ),
                        )}
                        {shown.length === 0 ? (
                            <p className="m-0 border-0 border-t border-solid border-border-muted px-3 py-4 text-body-sm text-muted-foreground">
                                {t("evaluations.runConfiguration.noMatch", {
                                    count: summary.count,
                                    search: search.trim(),
                                })}
                            </p>
                        ) : null}
                    </div>
                </>
            )}
        </ConfigSection>
    )
}
