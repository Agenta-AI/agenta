import type {Automation} from "../automationModel"

export type AutomationMenuAction =
    | "runNow"
    | "runHistory"
    | "edit"
    | "toggle"
    | "refresh"
    | "revoke"
    | "delete"

/** What a row's ··· menu holds. A viewer sees the runs only. */
export const automationMenu = (
    {kind}: Pick<Automation, "kind">,
    canEdit: boolean,
): readonly AutomationMenuAction[] => {
    if (!canEdit) return ["runHistory"]
    const common = ["runNow", "runHistory", "edit", "toggle"] as const
    return kind === "event" ? [...common, "refresh", "revoke", "delete"] : [...common, "delete"]
}
