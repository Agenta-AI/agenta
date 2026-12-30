import {defineView} from "@agenta/ui/view-stack"

import {AddSubagentSkeleton} from "../SubagentSkeletons"

import {lazyView} from "./lazyView"

export type SubagentAddViewParams = Record<string, never>

/** "Add subagents": a row adds an agent at once; an added row's bin removes it. */
export const subagentAddView = defineView<SubagentAddViewParams>({
    id: "agent.subagent.add",
    apply: "immediate",
    section: "subagents",
    Component: lazyView(() => import("./SubagentAddViewBody"), <AddSubagentSkeleton />),
})
