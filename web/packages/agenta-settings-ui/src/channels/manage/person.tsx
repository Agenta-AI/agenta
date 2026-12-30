import {IconTile} from "@agenta/ui/composed"
import {RobotIcon} from "@phosphor-icons/react"

import type {ChannelAudiencePerson} from "../types"

const initials = (person: ChannelAudiencePerson): string =>
    (person.name ?? person.email ?? person.id)
        .split(/[\s@._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((word) => word[0]?.toUpperCase() ?? "")
        .join("")

/** A person's initials on a Mark: 24px in a row, 16px in the search results. */
export const PersonMark = ({
    person,
    size = 24,
    isBot = false,
}: {
    person: ChannelAudiencePerson
    size?: 16 | 24
    isBot?: boolean
}) => (
    <IconTile size={size} aria-hidden className="font-semibold">
        {isBot ? <RobotIcon /> : initials(person)}
    </IconTile>
)
