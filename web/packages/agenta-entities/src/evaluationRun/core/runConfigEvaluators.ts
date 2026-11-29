/**
 * The evaluator list of a run's Configuration tab: the search match and the summary line.
 *
 * @packageDocumentation
 */

/** What the list knows about one evaluator, enough to search and to sum up. */
export interface RunConfigEvaluatorItem {
    name: string
    /** The names of the fields the evaluator returns, in order. */
    outputNames: readonly string[]
    /** The evaluator's type label, for example `Exact match`; null when the revision names none. */
    typeLabel?: string | null
    /** The annotation step's origin is `human`. */
    human: boolean
    /** The revision version the run used; null when the run names no revision. */
    version: number | null
}

/**
 * True when the search text is in the evaluator's name, its type or the name of a field it
 * returns, ignoring case and the spaces around the text. An empty search matches every evaluator.
 */
export const matchesEvaluatorSearch = (item: RunConfigEvaluatorItem, search: string): boolean => {
    const needle = search.trim().toLowerCase()
    if (!needle) return true
    return [item.name, item.typeLabel ?? "", ...item.outputNames].some((text) =>
        text.toLowerCase().includes(needle),
    )
}

export interface RunConfigEvaluatorSummary {
    count: number
    human: number
    automatic: number
    /** The version every evaluator used, when there are two or more and all used the same one. */
    sharedVersion: number | null
}

/** The counts the summary line of the Evaluators section writes. */
export const runConfigEvaluatorSummary = (
    items: readonly RunConfigEvaluatorItem[],
): RunConfigEvaluatorSummary => {
    const human = items.filter((item) => item.human).length
    const versions = new Set(items.map((item) => item.version))
    const [only] = versions
    return {
        count: items.length,
        human,
        automatic: items.length - human,
        sharedVersion: items.length > 1 && versions.size === 1 && only !== null ? only : null,
    }
}
