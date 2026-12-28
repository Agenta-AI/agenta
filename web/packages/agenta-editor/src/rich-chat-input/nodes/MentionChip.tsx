import {SkillIcon} from "@agenta/ui/icons"
import {FileText, Folder} from "@phosphor-icons/react"

import type {MentionChipKind} from "../assets/palette"

const ICON: Record<MentionChipKind, typeof FileText> = {
    file: FileText,
    folder: Folder,
    skill: SkillIcon,
}

export function MentionChip({chip, label}: {chip: MentionChipKind; label: string}) {
    const Icon = ICON[chip]
    return (
        <span
            data-slot="mention-chip"
            data-chip={chip}
            className="ag-pop mx-px inline-flex h-5 max-w-60 items-center gap-1 rounded-sm bg-secondary px-1.5 align-[-3px] text-label font-medium leading-5 text-foreground"
        >
            <Icon size={12} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="truncate">{label}</span>
        </span>
    )
}
