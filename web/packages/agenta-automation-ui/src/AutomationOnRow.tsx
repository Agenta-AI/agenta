import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {ListGroup, ListRow} from "@agenta/ui/composed"
import {Switch} from "@agenta/ui/ui"
import {CircleNotch} from "@phosphor-icons/react"

import {automationStatusLabel, useAutomationText} from "./automationModel"

/** "On" with its switch. It saves at once, outside the footer's Save. */
export const AutomationOnRow = ({
    active,
    switching,
    onChange,
}: {
    active: boolean
    /** The server has not answered yet. */
    switching: boolean
    onChange: (next: boolean) => void
}) => {
    const t = useT(automationsEditorCatalog)
    useAutomationText()
    return (
        <ListGroup aria-label={t("automations.editor.state")}>
            <ListRow
                title={active ? t("automations.editor.on") : t("automations.editor.off")}
                tooltip={active ? undefined : t("automations.editor.helperPaused")}
                end={{
                    kind: "control",
                    badge: active
                        ? undefined
                        : {
                              kind: "status",
                              tone: "default",
                              label: automationStatusLabel("paused"),
                          },
                    node: (
                        <span className="flex items-center gap-2">
                            {switching ? (
                                <CircleNotch
                                    aria-hidden
                                    className="size-3.5 animate-spin text-muted-foreground"
                                />
                            ) : null}
                            <Switch
                                size="sm"
                                checked={active}
                                disabled={switching}
                                aria-busy={switching || undefined}
                                onCheckedChange={onChange}
                                // The setting, not the action: the switch role says the state.
                                aria-label={t("automations.editor.on")}
                            />
                        </span>
                    ),
                }}
            />
        </ListGroup>
    )
}
