import {useMemo} from "react"

import {parseOutputMetrics} from "@agenta/annotation"
import {resolveOutputSchema, workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import outsideCatalog from "@agenta/i18n/catalogs/playground.evaluatorOutside"
import {Badge} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

/** The judge question a script stored in `meta.definition.question`, if any. */
const judgeQuestion = (meta: Record<string, unknown> | null | undefined): string | null => {
    const definition = meta?.definition
    if (!definition || typeof definition !== "object") return null
    const question = (definition as Record<string, unknown>).question
    return typeof question === "string" && question.trim() ? question.trim() : null
}

/**
 * The body of the evaluator playground for an evaluator whose code runs outside Agenta (created
 * through the API, with no URI and no URL): it says so, and shows the fields it returns instead
 * of a config editor and a run pane that cannot work.
 */
export const EvaluatorRunsOutside = ({revisionId}: {revisionId: string}) => {
    const t = useT(outsideCatalog)
    const evaluator = useAtomValue(workflowMolecule.selectors.data(revisionId))
    const data = evaluator?.data
    const fields = useMemo(() => parseOutputMetrics(resolveOutputSchema(data)), [data])
    const question = judgeQuestion(evaluator?.meta)

    return (
        <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-160 flex-col gap-5 px-4 py-6">
                <p className="m-0 text-body text-muted-foreground">
                    {t("playground.evaluatorOutside.runsOutside")}
                </p>
                {question ? (
                    <section className="flex flex-col gap-1.5">
                        <h2 className="m-0 text-label text-foreground">
                            {t("playground.evaluatorOutside.judgeQuestion")}
                        </h2>
                        <p className="m-0 whitespace-pre-wrap break-words text-body text-foreground">
                            {question}
                        </p>
                    </section>
                ) : null}
                <section className="flex flex-col gap-1.5">
                    <h2 className="m-0 text-label text-foreground">
                        {t("playground.evaluatorOutside.outputFields")}
                    </h2>
                    {fields.length > 0 ? (
                        <ul className="m-0 flex list-none flex-col gap-1 rounded-md border border-solid border-border p-2">
                            {fields.map((field) => (
                                <li
                                    key={field.name}
                                    className="flex min-w-0 flex-wrap items-center gap-2 text-body"
                                >
                                    <span className="break-all font-semibold text-foreground">
                                        {field.name}
                                    </span>
                                    <Badge variant="default">{field.type}</Badge>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="m-0 text-body text-muted-foreground">
                            {t("playground.evaluatorOutside.noOutputFields")}
                        </p>
                    )}
                </section>
            </div>
        </div>
    )
}
