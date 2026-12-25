import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export type ModelViewParams = Record<string, never>

/** The models the agent can run, by connection. A pick applies at once. */
export const modelView = defineView<ModelViewParams>({
    id: "agent.model",
    apply: "immediate",
    Component: lazyView(() => import("./ModelViewBody")),
})
