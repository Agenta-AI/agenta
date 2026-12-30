import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {WarningCircleIcon} from "@phosphor-icons/react"

import {IconTile} from "../layout/icon-tile"
import {ListRow} from "../layout/list-row"

export interface LoadErrorRowProps {
    /** What failed: "Could not load accounts." */
    text: string
    onRetry?: () => void
    /** The retry runs: the row stays and its button is busy. */
    retrying?: boolean
}

/** One line in a group whose rows did not load. */
export function LoadErrorRow({text, onRetry, retrying}: LoadErrorRowProps) {
    const t = useT(commonCatalog)
    return (
        <div role="alert" data-group-row="" className="min-w-0 border-0">
            <ListRow
                mark={
                    <IconTile aria-hidden>
                        <WarningCircleIcon />
                    </IconTile>
                }
                title={text}
                end={
                    onRetry && {
                        kind: "action",
                        label: t("common.retry"),
                        onSelect: onRetry,
                        busy: retrying,
                    }
                }
            />
        </div>
    )
}
