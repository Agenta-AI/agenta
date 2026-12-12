import type {SessionInteraction} from "@agenta/entities/session"

/**
 * The actionable approval rows a dock answers. The transcript keys a gate by the row's `token`,
 * the respond route by its `id`, so a row without an `id` is dropped.
 */
export const selectApprovalRows = (
    rows: SessionInteraction[] | null | undefined,
    tokens: readonly string[],
): SessionInteraction[] => {
    const wanted = new Set(tokens)
    return (rows ?? []).filter(
        (row) =>
            row.kind === "user_approval" &&
            Boolean(row.id) &&
            typeof row.token === "string" &&
            wanted.has(row.token),
    )
}
