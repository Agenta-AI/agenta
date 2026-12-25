import {type TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Badge, type BadgeVariant} from "@agenta/ui/ui"
import {CircleNotch} from "@phosphor-icons/react"

import {deliveryOutcome, useAutomationText} from "./automationModel"
import {runOutcomeLabel, runSkipReason} from "./runModel"

const TONE: Record<ReturnType<typeof deliveryOutcome>, BadgeVariant> = {
    ok: "success",
    bad: "destructive",
    skipped: "warning",
    pending: "info",
}

/** A run's outcome in one word. A skipped run says why in its tooltip. */
export const AutomationRunStatusBadge = ({delivery}: {delivery: TriggerDelivery}) => {
    useAutomationText()
    const outcome = deliveryOutcome(delivery)
    return (
        <SimpleTooltip title={runSkipReason(delivery) ?? undefined}>
            <Badge
                variant={TONE[outcome]}
                icon={
                    outcome === "pending" ? (
                        <CircleNotch aria-hidden className="animate-spin" />
                    ) : undefined
                }
            >
                {runOutcomeLabel(delivery)}
            </Badge>
        </SimpleTooltip>
    )
}
