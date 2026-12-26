/** The connection's Harnesses: which harnesses may use it. */
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import {ListGroup, ListRow} from "@agenta/ui/composed"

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

/** Claude Code, Codex and Pi first, then any other; the ones that do not fit are last. */
const ORDER = ["claude", "codex", "pi_core"]
const rank = ({id, supported}: HarnessChoice) =>
    (supported ? 0 : 100) + (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length)

const HarnessesSection = ({choices, selected, onToggle, lockedReason}: HarnessesSectionProps) => {
    const t = useT(providerConnectionCatalog)
    return (
        <ListGroup label={{children: t("entityUi.providerConnection.harnesses"), tone: "field"}}>
            {[...choices]
                .sort((one, other) => rank(one) - rank(other))
                .map((choice) => (
                    <ListRow
                        key={choice.id}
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
