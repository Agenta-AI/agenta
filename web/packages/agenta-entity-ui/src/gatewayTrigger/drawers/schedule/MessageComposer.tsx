/** The schedule drawer's "Message" field — what the agent is told on each run. */
import {getScheduleMessage, setScheduleMessage} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import triggerScheduleCatalog from "@agenta/i18n/catalogs/entityUi.triggerSchedule"
import {AutosizeTextarea, Banner} from "@agenta/ui/composed"

/**
 * One message, mapped onto the agent's primary input (`messages` for a chat agent, else a string
 * input). A mapping richer than one message cannot be edited here: the banner says typing
 * replaces it.
 */
export function MessageComposer({
    inputsText,
    onChange,
    isChat,
    primaryKey,
    disabled,
}: {
    inputsText: string
    onChange: (next: string) => void
    isChat: boolean
    primaryKey: string
    disabled?: boolean
}) {
    const t = useT(triggerScheduleCatalog)
    const message = getScheduleMessage(inputsText, isChat, primaryKey)
    // The composer writes a single user message, so anything richer would be lost on edit.
    const wouldReplace = !message && !!inputsText.trim() && inputsText.trim() !== "{}"

    return (
        <div className="flex flex-col gap-2">
            {wouldReplace ? (
                <Banner tone="warning">{t("entityUi.triggerSchedule.richerInputsSchedule")}</Banner>
            ) : null}
            <AutosizeTextarea
                placeholder={t("entityUi.triggerSchedule.messagePlaceholder")}
                value={message}
                onChange={(e) =>
                    onChange(setScheduleMessage(inputsText, e.target.value, isChat, primaryKey))
                }
                autoSize={{minRows: 3, maxRows: 8}}
                disabled={disabled}
            />
        </div>
    )
}
