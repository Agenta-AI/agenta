/** The pages an evaluator has under `/apps/<id>/`. */
const EVALUATOR_PAGES = ["overview", "evaluations", "traces"]

/** The same page of another app; one the evaluator lacks becomes its Overview. */
export const appSwitchHref = ({
    projectURL,
    pathname,
    query,
    appId,
    toEvaluator,
}: {
    projectURL: string
    pathname: string
    query: Record<string, string | string[] | undefined>
    appId: string
    toEvaluator: boolean
}): string => {
    const current = pathname.match(/\/apps\/\[app_id\]\/([^/]+)$/)?.[1] ?? "overview"
    const page = toEvaluator && !EVALUATOR_PAGES.includes(current) ? "overview" : current
    // The registry keeps its tab.
    const tab =
        page === "variants" && typeof query.tab === "string"
            ? `?tab=${encodeURIComponent(query.tab)}`
            : ""
    return `${projectURL}/apps/${encodeURIComponent(appId)}/${page}${tab}`
}
