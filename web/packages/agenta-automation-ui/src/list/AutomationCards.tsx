import {ListTable} from "@agenta/ui/list-table"

import type {AutomationGroup} from "../automationListView"
import type {Automation} from "../automationModel"

import {AutomationCard} from "./AutomationCard"
import type {AutomationRowHost} from "./AutomationRow"

/** The automations as cards, in groups when they have a label. */
export const AutomationCards = ({
    groups,
    host,
    loading = false,
}: {
    groups: AutomationGroup[]
    host: AutomationRowHost
    loading?: boolean
}) => {
    const card = (automation: Automation) => <AutomationCard automation={automation} host={host} />
    return (
        <ListTable
            columns={[]}
            view="grid"
            // Narrower than this a card's cadence wraps.
            cardMinWidth={300}
            cardLook="outline"
            loading={loading}
            groups={groups.map(({key, label, automations}) => ({key, label, rows: automations}))}
            rowKey={(automation) => automation.id}
            onOpenRow={host.canEdit ? host.onOpen : undefined}
            renderCard={card}
            // On a compact window the table draws rows: the same facts, one under the other.
            renderRow={card}
        />
    )
}
