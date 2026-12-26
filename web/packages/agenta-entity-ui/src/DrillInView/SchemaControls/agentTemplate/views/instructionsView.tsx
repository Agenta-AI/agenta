import {useT} from "@agenta/i18n"
import instructionsViewCatalog from "@agenta/i18n/catalogs/entityUi.instructionsView"
import {PaneBody} from "@agenta/ui/pane"
import {defineView, useViewForm, useViewTitle} from "@agenta/ui/view-stack"

import {MarkdownEditorSkeleton} from "../../DrawerSkeletons"

import {lazyView} from "./lazyView"

export interface InstructionsViewParams {
    /** The instruction file. One today: AGENTS.md (`instructions.agents_md`). */
    file: "AGENTS.md"
}

const InstructionsLoading = () => {
    useViewTitle(useT(instructionsViewCatalog)("entityUi.instructionsView.title"))
    useViewForm({dirty: false, blocked: null, save: async () => "stay"})
    return (
        <PaneBody mode="fill">
            <MarkdownEditorSkeleton />
        </PaneBody>
    )
}

/** The AGENTS.md editor, edge to edge, with Cancel and Save. */
export const instructionsView = defineView<InstructionsViewParams>({
    id: "agent.instructions",
    apply: "on_save",
    readOnlyOnPhone: true,
    Component: lazyView(() => import("./InstructionsViewBody"), <InstructionsLoading />),
})
