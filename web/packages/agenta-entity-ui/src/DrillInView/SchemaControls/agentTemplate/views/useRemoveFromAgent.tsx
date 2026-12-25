import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {useViewHeader} from "@agenta/ui/view-stack"
import {TrashIcon} from "@phosphor-icons/react"

import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"

export interface RemoveFromAgentInput {
    /** Off for an item that is gone and for a viewer who may not edit. */
    enabled: boolean
    /** The item's name, as its row shows it. */
    name: string
    /** What stays after the remove. The project's connection when absent. */
    body?: string
    onRemove: () => void
}

/** "Remove from agent" in the header menu of an item's view. Draw the dialog it returns. */
export const useRemoveFromAgent = ({
    enabled,
    name,
    body,
    onRemove,
}: RemoveFromAgentInput): ReactNode => {
    const t = useT(integrationViewsCatalog)
    const [confirming, setConfirming] = useState(false)
    useViewHeader({
        menu: enabled
            ? [
                  {
                      key: "remove",
                      label: t("entityUi.integrationViews.removeFromAgent"),
                      icon: <TrashIcon />,
                      tone: "destructive",
                      onSelect: () => setConfirming(true),
                  },
              ]
            : undefined,
    })
    return (
        <RemoveFromAgentDialog
            open={confirming}
            name={name}
            body={body ?? t("entityUi.integrationViews.connectionStays")}
            onConfirm={onRemove}
            onCancel={() => setConfirming(false)}
        />
    )
}
