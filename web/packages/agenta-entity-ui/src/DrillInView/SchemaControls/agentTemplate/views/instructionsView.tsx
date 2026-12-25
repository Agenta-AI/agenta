import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import {MarkdownEditorSkeleton} from "../../DrawerSkeletons"

import {lazyView} from "./lazyView"

export interface InstructionsViewParams {
    /** The instruction file. One today: AGENTS.md (`instructions.agents_md`). */
    file: "AGENTS.md"
}

/** The AGENTS.md editor, edge to edge, with Cancel and Save. */
export const instructionsView = defineView<InstructionsViewParams>({
    id: "agent.instructions",
    apply: "on_save",
    readOnlyOnPhone: true,
    Component: lazyView(
        () => import("./InstructionsViewBody"),
        <PaneBody mode="fill">
            <MarkdownEditorSkeleton />
        </PaneBody>,
    ),
})
