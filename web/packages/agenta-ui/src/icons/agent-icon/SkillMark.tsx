import {IconTile, type IconTileSize} from "../../composed/layout/icon-tile"
import {SkillIcon} from "../feature-icons"

/** A skill's mark: the neutral Mark with the Skill term icon (ICON-05). */
export function SkillMark({size = 24}: {size?: IconTileSize}) {
    return (
        <IconTile size={size} tone="neutral" aria-hidden>
            <SkillIcon />
        </IconTile>
    )
}
