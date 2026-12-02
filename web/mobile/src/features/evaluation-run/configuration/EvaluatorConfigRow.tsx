import {useId} from "react"

import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {VersionBadge} from "@agenta/ui/components/presentational"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Badge, Button, CollapseCaret} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {useRevisionParam} from "../../revisions/useRevisionParam"

import {DiffersBadge} from "./DiffersBadge"
import {EvaluatorConfigDetail} from "./EvaluatorConfigDetail"
import type {EvaluatorConfig} from "./useEvaluatorConfigs"

/**
 * The columns of the evaluator list: caret, name, what it returns, version, link. "Returns" shows
 * only when the list is wide enough (not in a compared run's narrow column).
 */
export const EVALUATOR_LIST_COLUMNS =
    "grid grid-cols-[20px_minmax(0,1fr)_56px_28px] gap-x-2 @min-[42rem]:grid-cols-[20px_minmax(0,1fr)_220px_56px_28px]"
const TOGGLE_COLUMNS =
    "grid grid-cols-[20px_minmax(0,1fr)_56px] gap-x-2 @min-[42rem]:grid-cols-[20px_minmax(0,1fr)_220px_56px]"

const VersionCell = ({evaluator}: {evaluator: EvaluatorConfig}) => {
    const t = useT(runConfigurationCatalog)
    if (evaluator.latest)
        return <Badge variant="default">{t("evaluations.runConfiguration.latest")}</Badge>
    if (evaluator.version === null) return null
    return <VersionBadge version={evaluator.version} variant="chip" />
}

/**
 * One evaluator of the run as a 36 px row: the whole row opens and closes it, and the row already
 * says what the evaluator returns and its version. The open row shows the detail in place. The
 * arrow opens the evaluator revision drawer.
 */
export const EvaluatorConfigRow = ({
    evaluator,
    open,
    onToggle,
    differs = false,
}: {
    evaluator: EvaluatorConfig
    open: boolean
    onToggle: () => void
    /** Compare mode: the base run lacks this evaluator or used another version. */
    differs?: boolean
}) => {
    const t = useT(runConfigurationCatalog)
    const detailId = useId()
    const [, setRevisionId] = useRevisionParam()
    const {name, typeLabel, outputs, revisionId} = evaluator
    const returns = outputs.map((field) => field.name).join(", ")

    return (
        <div
            role="row"
            data-testid="evaluator-row"
            data-differs={differs ? "true" : undefined}
            className="border-0 border-t border-solid border-border-muted"
        >
            <div
                className={cn(
                    "grid h-row-single grid-cols-[minmax(0,1fr)_28px] items-center gap-x-2 pr-3 hover:bg-accent",
                    differs && "bg-warning/4",
                )}
            >
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? detailId : undefined}
                    onClick={onToggle}
                    className={`${TOGGLE_COLUMNS} focus-ring-inset h-full min-w-0 cursor-pointer items-center border-0 bg-transparent p-0 pl-3 text-left text-foreground [font-family:inherit]`}
                >
                    <CollapseCaret open={open} />
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-label text-foreground">{name}</span>
                        {typeLabel ? (
                            <Badge variant="default" className="max-w-40 shrink-0">
                                <span className="truncate">{typeLabel}</span>
                            </Badge>
                        ) : null}
                        {differs ? <DiffersBadge /> : null}
                    </span>
                    <span className="hidden truncate text-meta text-muted-foreground @min-[42rem]:block">
                        {returns}
                    </span>
                    <span className="flex min-w-0">
                        <VersionCell evaluator={evaluator} />
                    </span>
                </button>
                <SimpleTooltip title={t("evaluations.runConfiguration.openEvaluator")}>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("evaluations.runConfiguration.openEvaluator")}
                        disabled={!revisionId}
                        className="text-muted-foreground"
                        onClick={() => revisionId && setRevisionId(revisionId)}
                    >
                        <ArrowSquareOut size={14} aria-hidden />
                    </Button>
                </SimpleTooltip>
            </div>
            {open ? (
                <div id={detailId} className="bg-muted pb-4 pl-10 pr-3 pt-3">
                    <EvaluatorConfigDetail evaluator={evaluator} />
                </div>
            ) : null}
        </div>
    )
}
