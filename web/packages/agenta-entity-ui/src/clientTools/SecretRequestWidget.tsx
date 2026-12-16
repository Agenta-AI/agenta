import {useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import {isInteractionEndedOutput, type ClientToolWidgetProps} from "@agenta/shared/clientTools"

import {RequestRow} from "./RequestRow"

const textField = (value: unknown, field: string): string | undefined => {
    if (typeof value !== "object" || value === null) return undefined
    const found = (value as Record<string, unknown>)[field]
    return typeof found === "string" ? found : undefined
}

/** The timeline row of a secret ask: waiting, added, skipped, or ended by the run. */
export const SecretRequestWidget = ({meta}: ClientToolWidgetProps) => {
    const t = useT(clientToolsCatalog)
    const name =
        textField(meta.output, "env_var") ??
        textField(meta.input, "name") ??
        t("entityUi.clientTools.aSecret")
    if (!meta.settled)
        return <RequestRow words={t("entityUi.clientTools.waitingToAddSecret", {name})} />
    // The run ended the request (a parallel call it dropped): the person skipped nothing.
    if (isInteractionEndedOutput(meta.output))
        return (
            <RequestRow
                tone="muted"
                words={t("entityUi.clientTools.labelRequestEnded", {label: name})}
            />
        )
    return (
        <RequestRow
            words={t(
                textField(meta.output, "status") === "configured"
                    ? "entityUi.clientTools.youAddedSecret"
                    : "entityUi.clientTools.youSkippedSecret",
                {name},
            )}
        />
    )
}
