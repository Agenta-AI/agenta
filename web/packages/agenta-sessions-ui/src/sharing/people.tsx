import type {ProjectMemberProfile} from "@agenta/entities/sharing"
import {IconTile} from "@agenta/ui/composed"

/** The fields a person row shows; a member profile fits. */
export type SharingPerson = Pick<ProjectMemberProfile, "user_id" | "email" | "name"> & {
    /** False when the person's project role cannot send in a session (from the picker). */
    can_run_sessions?: boolean | null
}

export const personName = (person: SharingPerson | null | undefined): string =>
    person?.name?.trim() || person?.email || ""

const initials = (person: SharingPerson): string => {
    const words = personName(person)
        .split(/[\s@._-]+/)
        .filter(Boolean)
    return words
        .slice(0, 2)
        .map((word) => word[0]?.toUpperCase() ?? "")
        .join("")
}

/** The initials on a Mark: 24px in rows and pickers, 16px in a chip. */
export const PersonAvatar = ({person, size = 24}: {person: SharingPerson; size?: 16 | 24}) => (
    <IconTile size={size} aria-hidden className="font-semibold">
        {initials(person)}
    </IconTile>
)
