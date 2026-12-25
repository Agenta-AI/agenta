/** The parts of @agenta/entity-ui/drill-in that the skill views use, without its whole barrel. */
import * as skillDownload from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillDownload"
import * as skillFiles from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillFiles"
import * as skillName from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillName"
import * as skillUpload from "../../../agenta-entity-ui/src/DrillInView/SchemaControls/skillUpload"

const nothing = () => null

export const drillInMock = {
    ...skillDownload,
    ...skillFiles,
    ...skillName,
    ...skillUpload,
    AddSkillsListSkeleton: nothing,
    MarkdownBodySkeleton: nothing,
    MarkdownEditor: nothing,
    MarkdownToolbarSkeleton: nothing,
    SkillFieldsSkeleton: nothing,
    SkillViewSkeleton: nothing,
    useSkillLoadingHeader: nothing,
}
