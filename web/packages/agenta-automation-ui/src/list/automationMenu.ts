import type {Automation} from "../automationModel"

export type AutomationMenuAction =
    | "runNow"
    | "runHistory"
    | "edit"
    | "toggle"
    | "refresh"
    | "revoke"
    | "delete"

/** What a row's ··· menu holds; empty: no button. A viewer sees the runs only. */
export const automationMenu = (
    {kind, id}: Pick<Automation, "kind" | "id">,
    canEdit: boolean,
): readonly AutomationMenuAction[] => {
    // An app trigger that is not saved keeps its rows, all off.
    if (!id && kind === "schedule") return []
    if (!canEdit) return ["runHistory"]
    const common = ["runNow", "runHistory", "edit", "toggle"] as const
    return kind === "event" ? [...common, "refresh", "revoke", "delete"] : [...common, "delete"]
}
