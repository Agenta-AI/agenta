/** The event automation's instruction: text plus event-field pills, over `inputs_fields`. */
import {
    compileMessageTemplate,
    parseMessageTemplate,
    selectorLabel,
} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import triggerSharedCatalog from "@agenta/i18n/catalogs/entityUi.triggerShared"
import {Banner} from "@agenta/ui/composed"

import {PillEditor} from "./PillEditor"

// It keeps every key of the mapping except the message.
export function EventMessageComposer({
    inputsText,
    onChange,
    isChat,
    primaryKey,
    insertApi,
}: {
    inputsText: string
    onChange: (next: string) => void
    isChat: boolean
    primaryKey: string
    insertApi?: React.MutableRefObject<{insert: (selector: string) => void} | null>
}) {
    const t = useT(triggerSharedCatalog)
    const template = parseMessageTemplate(inputsText, isChat, primaryKey)

    return (
        <div className="flex flex-col gap-2">
            {template === null ? (
                <Banner tone="warning">{t("entityUi.triggerShared.richerInputsAutomation")}</Banner>
            ) : null}
            <PillEditor
                value={template ?? ""}
                onChange={(next) =>
                    onChange(compileMessageTemplate(inputsText, next, isChat, primaryKey))
                }
                insertApi={insertApi}
                labelFor={selectorLabel}
                placeholder={t("entityUi.triggerShared.eventPlaceholder")}
                ariaLabel={t("entityUi.triggerShared.instruction")}
            />
        </div>
    )
}
