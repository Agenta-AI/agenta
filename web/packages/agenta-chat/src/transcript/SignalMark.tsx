import {AgentActivityDots, type AgentActivityFormat} from "@agenta/ui/components/presentational"
import {IconTile} from "@agenta/ui/composed"
import {VaultIcon as Vault} from "@agenta/ui/icons"
import {Spinner} from "@agenta/ui/ui"
import {Hourglass, Plugs, Question, ShieldCheck} from "@phosphor-icons/react"

import type {SignalMark as Mark, TurnWait} from "../model/turnSignal"

const WAIT_ICONS = {
    approval: ShieldCheck,
    questions: Question,
    connection: Plugs,
    secret: Vault,
    model_setup: Hourglass,
    model_check: Hourglass,
} as const satisfies Record<TurnWait["on"], typeof ShieldCheck>

/** The mark of the one signal, always 20px wide, so the words never move between the two lines. */
export const SignalMark = ({mark, format}: {mark: Mark; format?: AgentActivityFormat}) => {
    switch (mark.kind) {
        case "none":
            return null
        case "dots":
            return (
                <span aria-hidden className="flex w-5 shrink-0 justify-center">
                    <AgentActivityDots format={format ?? "working"} className="text-foreground" />
                </span>
            )
        case "spinner":
            return (
                <span aria-hidden className="flex w-5 shrink-0 justify-center">
                    <Spinner className="size-3.5" />
                </span>
            )
        case "wait": {
            const Glyph = WAIT_ICONS[mark.wait.on]
            return (
                <IconTile aria-hidden size={20}>
                    <Glyph />
                </IconTile>
            )
        }
        default: {
            const unreachable: never = mark
            return unreachable
        }
    }
}
