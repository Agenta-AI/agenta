import {IconTile} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/ui"

const LOGO = {16: "size-3", 20: "size-3.5", 24: "size-3.5", 40: "size-5.5"} as const

/** An app's logo in a tile, or its first letter: 16px in a chip, 20px in a field, 24px in a row, 40px in a head. */
export const AppIcon = ({
    logo,
    label,
    size = 16,
}: {
    logo?: string | null
    label: string
    size?: 16 | 20 | 24 | 40
}) => (
    <IconTile size={size} aria-hidden className={size === 16 ? "bg-secondary" : undefined}>
        {logo ? (
            <img src={logo} alt="" className={cn("object-contain", LOGO[size])} />
        ) : (
            <span className="uppercase text-muted-foreground">{label.trim().charAt(0) || "?"}</span>
        )}
    </IconTile>
)
