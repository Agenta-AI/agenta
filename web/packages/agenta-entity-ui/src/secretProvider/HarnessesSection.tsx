/** The connection's Harnesses: which harnesses may use it. */
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import {IconTile, ListGroup, ListRow} from "@agenta/ui/composed"

import {harnessMarkNode} from "./harnessMark"

export interface HarnessChoice {
    id: string
    label: string
    /** False when the harness catalog says this harness cannot reach the provider. */
    supported: boolean
}

export interface HarnessesSectionProps {
    choices: readonly HarnessChoice[]
    selected: readonly string[]
    onToggle: (id: string, checked: boolean) => void
    /** The rows show what is on and cannot be changed. */
    lockedReason?: string
}

const HarnessesSection = ({choices, selected, onToggle, lockedReason}: HarnessesSectionProps) => {
    const t = useT(providerConnectionCatalog)
    return (
        <ListGroup label={{children: t("entityUi.providerConnection.harnesses")}}>
            {choices.map((choice) => (
                <ListRow
                    key={choice.id}
                    mark={<IconTile size={24}>{harnessMarkNode(choice.id, "size-3.5")}</IconTile>}
                    title={choice.label}
                    checkbox={{
                        checked: selected.includes(choice.id),
                        onChange: (next) => onToggle(choice.id, next),
                    }}
                    disabledReason={
                        choice.supported
                            ? lockedReason
                            : t("entityUi.providerConnection.incompatible")
                    }
                />
            ))}
        </ListGroup>
    )
}

export default HarnessesSection
