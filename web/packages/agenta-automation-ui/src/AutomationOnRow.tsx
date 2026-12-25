import {useState} from "react"

import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {ListGroup, ListRow} from "@agenta/ui/composed"
import {Switch} from "@agenta/ui/ui"
import {CircleNotch} from "@phosphor-icons/react"

import {automationStatusLabel, useAutomationText} from "./automationModel"

/** "On" with its switch. It saves at once, outside the footer's Save. */
export const AutomationOnRow = ({
    active,
    onChange,
}: {
    active: boolean
    /** Resolves when the server answered. */
    onChange: (next: boolean) => Promise<unknown>
}) => {
    const t = useT(automationsEditorCatalog)
    useAutomationText()
    const [switching, setSwitching] = useState(false)
    const change = async (next: boolean) => {
        setSwitching(true)
        await onChange(next)
        setSwitching(false)
    }
    return (
        <ListGroup aria-label={t("automations.editor.state")}>
            <ListRow
                title={active ? t("automations.editor.on") : t("automations.editor.off")}
                tooltip={active ? undefined : t("automations.editor.helperPaused")}
                end={{
                    kind: "control",
                    badge:
                        active || switching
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
                                onCheckedChange={(next) => void change(next)}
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
