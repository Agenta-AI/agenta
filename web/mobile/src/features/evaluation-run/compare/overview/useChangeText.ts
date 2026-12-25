import {formatSigned, type CompareChange, type CompareTone} from "@agenta/entities/evaluationRun"
import {useT} from "@agenta/i18n"
import runOverviewCatalog from "@agenta/i18n/catalogs/evaluations.runOverview"

/** A metric change as a `Badge`: green when better, red when worse (`changeTone`). */
export const CHANGE_BADGE = {
    better: "success",
    worse: "destructive",
    neutral: "default",
} as const satisfies Record<CompareTone, string>

/** A summary change as text in the same colors as the metric badges (`changeTone`). */
export const CHANGE_TEXT = {
    better: "text-success",
    worse: "text-destructive",
    neutral: "text-muted-foreground",
} as const satisfies Record<CompareTone, string>

/**
 * The text of a change: "+11 points", "−0.08", "no change", or "—" when a run has no value.
 * `format` prints the size of a difference in the value's own unit.
 */
export function useChangeText() {
    const t = useT(runOverviewCatalog)
    return (change: CompareChange, format: (value: number) => string) => {
        switch (change.kind) {
            case "missing":
                return "—"
            case "none":
                return t("evaluations.runOverview.noChange")
            case "points":
                return change.points > 0
                    ? t("evaluations.runOverview.pointsUp", {count: change.points})
                    : t("evaluations.runOverview.pointsDown", {count: -change.points})
            case "difference":
                return formatSigned(change.delta, format)
        }
    }
}
