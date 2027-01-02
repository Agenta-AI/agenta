import {SkillIcon} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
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
            // The label stays on the baseline of the line; the pill is centred on it.
            className="ag-pop mx-px inline-flex h-5 max-w-60 items-center gap-1 rounded-sm bg-secondary px-1.5 align-[-1px] [translate:0_var(--lift-detail)] text-detail font-medium leading-5 text-foreground"
        >
            <Icon size={12} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className={cn("truncate", LIFT.detail)}>{label}</span>
        </span>
    )
}
