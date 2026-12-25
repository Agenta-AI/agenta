import {createElement} from "react"

import {IconTile, type IconTileProps} from "@agenta/ui/composed"

import {providerIconFor} from "./providerIcon"

/** A provider's logo on its tile: 24px in a row, 40px at the head of a view. */
export const ProviderMark = ({kind, size = 24}: {kind: string; size?: IconTileProps["size"]}) => (
    <IconTile size={size} className="text-foreground">
        {createElement(providerIconFor(kind))}
    </IconTile>
)
