import {useT} from "@agenta/i18n"
import itemDescriptorsCatalog from "@agenta/i18n/catalogs/entityUi.itemDescriptors"
import {IconTile, ListRow, type RowBadge} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {FileTextIcon} from "@phosphor-icons/react"

import {mdPreview} from "../itemDescriptors"

import type {SectionResult} from "./types"

const FILENAME = "AGENTS.md"

export interface InstructionsSectionParams {
    hasInstructions: boolean
    title: string
    agentsMd: string
    /** The phone's row shows it; in a pane it is on the section's label. */
    badge: RowBadge | undefined
    /** Opens the AGENTS.md editor. */
    openInstruction: () => void
}

/** The Instructions section: one row for AGENTS.md. */
export const instructionsSection = ({
    hasInstructions,
    title,
    agentsMd,
    badge,
    openInstruction,
}: InstructionsSectionParams): SectionResult =>
    hasInstructions && {
        key: "instructions",
        icon: <FileTextIcon />,
        title,
        phoneSummary: FILENAME,
        lines: 2,
        content: <InstructionsRow text={agentsMd} badge={badge} onOpen={openInstruction} />,
    }

const InstructionsRow = ({
    text,
    badge,
    onOpen,
}: {
    text: string
    badge: RowBadge | undefined
    onOpen: () => void
}) => {
    const t = useT(itemDescriptorsCatalog)
    const phone = useIsPanePhone()
    const preview = text.trim() ? mdPreview(text, 320) : t("entityUi.itemDescriptors.emptyFile")
    return (
        <ListRow
            mark={
                <IconTile>
                    <FileTextIcon />
                </IconTile>
            }
            title={FILENAME}
            {...(phone ? {meta: preview} : {preview})}
            end={phone && badge ? {kind: "badge", badge} : undefined}
            onOpen={onOpen}
        />
    )
}
