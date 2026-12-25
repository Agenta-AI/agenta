import {useCallback, useRef, useState} from "react"

import type {Automation} from "@agenta/automation-ui"
import {getScheduleMessagePreview} from "@agenta/entities/gatewayTrigger"
import {createT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {usePaneToast} from "@agenta/ui/pane"

import {useStartTaskSession} from "../chat/useStartTaskSession"

import {runNowText} from "./runNowText"

const tNow = createT(automationsScreensCatalog)

/** The reason on the button of the automation that is open. */
const RUN_NOW_BLOCKED_TEXT = {
    agent: "automations.screens.blockedAgent",
    instruction: "automations.screens.blockedInstruction",
    dirty: "automations.screens.blockedDirty",
} as const

/** The same in a toast, which names the row that asked. */
const RUN_NOW_BLOCKED_TOAST = {
    agent: "automations.screens.needsAgent",
    instruction: "automations.screens.needsInstruction",
} as const

type RunNowBlockedReason = keyof typeof RUN_NOW_BLOCKED_TEXT

export const runNowBlockedReason = ({
    agentId,
    instruction,
    dirty = false,
}: {
    agentId: string | null
    instruction: string
    dirty?: boolean
}): RunNowBlockedReason | null => {
    if (!agentId) return "agent"
    // The run IS the instruction; with none there is nothing to send.
    if (!instruction) return "instruction"
    if (dirty) return "dirty"
    return null
}

const blockedReasonOf = (automation: Automation, dirty = false) =>
    runNowBlockedReason({
        agentId: automation.agentId,
        // Read off the stored inputs, so no agent schema has to load first.
        instruction: getScheduleMessagePreview(automation.raw.data?.inputs_fields).trim(),
        dirty,
    })

/**
 * Starts a run: a new session with the bound agent, the saved message as its first turn, and the
 * screen moves to it. A second call while one is in flight does nothing.
 */
export const useStartAutomationRun = (base: string) => {
    const startTask = useStartTaskSession(base)
    const toast = usePaneToast()
    const [starting, setStarting] = useState(false)
    const inFlight = useRef(false)
    const start = useCallback(
        async (automation: Automation) => {
            if (inFlight.current) return
            // A menu row has no place for a reason; a button reads it before the press.
            const {agentId, name} = automation
            const blocked = blockedReasonOf(automation)
            if (blocked !== null || !agentId) {
                const reason = blocked === "instruction" ? "instruction" : "agent"
                toast.show({kind: "error", text: tNow(RUN_NOW_BLOCKED_TOAST[reason], {name})})
                return
            }
            inFlight.current = true
            setStarting(true)
            try {
                const text = await runNowText(automation)
                // No text: the events could not be read, or the pills came to nothing.
                if (text) await startTask(agentId, text)
            } finally {
                inFlight.current = false
                setStarting(false)
            }
        },
        [startTask, toast],
    )
    return {start, starting}
}

/** "Run now" of one open automation: disabled with its reason. */
export const useAutomationRunNow = (
    automation: Automation | null,
    base: string,
    {dirty = false}: {dirty?: boolean} = {},
) => {
    const {start, starting} = useStartAutomationRun(base)
    const blocked = automation ? blockedReasonOf(automation, dirty) : "agent"
    return {
        blockedText: blocked ? tNow(RUN_NOW_BLOCKED_TEXT[blocked]) : undefined,
        starting,
        run: async () => {
            if (automation && blocked === null) await start(automation)
        },
    }
}
