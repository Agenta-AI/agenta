import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {IconTile, ListRow} from "@agenta/ui/composed"
import {WarningCircle} from "@phosphor-icons/react"

/** One line in a group whose rows did not load. */
export const LoadErrorRow = ({text, onRetry}: {text: string; onRetry?: () => void}) => {
    const t = useT(commonCatalog)
    return (
        <div role="alert" data-group-row="" className="min-w-0 border-0">
            <ListRow
                mark={
                    <IconTile aria-hidden>
                        <WarningCircle />
                    </IconTile>
                }
                title={text}
                end={
                    onRetry
                        ? {kind: "action", label: t("common.retry"), onSelect: onRetry}
                        : undefined
                }
            />
        </div>
    )
}
