/** The parts of @agenta/entity-ui/drill-in that the skill views use, without its whole barrel. */
import {createElement} from "react"

import * as skillDownload from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillDownload"
import * as skillFiles from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillFiles"
import * as skillName from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillName"
import * as skillUpload from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillUpload"

const nothing = () => null
/** The real one is a Lexical editor; a textarea stands in for it. */
const MarkdownEditor = (props: {"aria-label": string; value: string; autoFocus?: boolean}) =>
    createElement("textarea", {
        "aria-label": props["aria-label"],
        autoFocus: props.autoFocus,
        defaultValue: props.value,
    })

export const drillInMock = {
    ...skillDownload,
    ...skillFiles,
    ...skillName,
    ...skillUpload,
    AddSkillsListSkeleton: nothing,
    MarkdownBodySkeleton: nothing,
    MarkdownEditor,
    MarkdownToolbarSkeleton: nothing,
    SkillFieldsSkeleton: nothing,
    SkillViewSkeleton: nothing,
    useSkillLoadingHeader: nothing,
}
