import {useEffect, useRef, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import secretDockCatalog from "@agenta/i18n/catalogs/chat.secretDock"
import {useDockPhone} from "@agenta/ui/dock"
import {SkeletonBlock} from "@agenta/ui/ui"
import {Key} from "@phosphor-icons/react"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {DockShell, type DockAction} from "../DockShell"
import {useDockSlot} from "../slot"

/** How long a dock that can no longer succeed shows its reason before it answers itself. */
export const ENDED_CLOSE_MS = 2000

export const SecretMark = () => <Key className="size-4 text-muted-foreground" aria-hidden />

/** Skip: the request is answered "cancelled", and the dock closes at once. */
export const useSkipAction = (
    meta: ClientToolMeta,
    settle: ClientToolOutputHandler,
    before?: () => void,
): DockAction => {
    const t = useT(secretDockCatalog)
    const slot = useDockSlot()
    return {
        label: t("chat.secretDock.skip"),
        role: "dismiss",
        onPress: () => {
            before?.()
            void slot.answer(
                async () =>
                    (await settle({
                        toolName: meta.toolName,
                        toolCallId: meta.toolCallId,
                        output: {status: "cancelled"},
                    })) !== false,
                {outcome: t("chat.secretDock.outcomeNotAdded")},
            )
        },
    }
}

/** Answers the dock once, `ENDED_CLOSE_MS` after `active` turns true. */
export const useAutoAnswer = (active: boolean, run: () => unknown, outcome: string) => {
    const slot = useDockSlot()
    const fired = useRef(false)
    const latest = useRef({run, outcome, slot})
    latest.current = {run, outcome, slot}
    useEffect(() => {
        if (!active || fired.current) return
        const timer = setTimeout(() => {
            fired.current = true
            const {run, outcome, slot} = latest.current
            void slot.answer(run, {outcome})
        }, ENDED_CLOSE_MS)
        return () => clearTimeout(timer)
    }, [active])
}

/** A secret dock that can no longer succeed: dimmed, a quiet tag, the reason, then it answers. */
export const EndedSecretDock = ({
    title,
    meta,
    tag,
    line,
    answer,
    outcome,
}: {
    title: string
    meta?: ReactNode
    tag: string
    line: string
    answer: () => unknown
    outcome: string
}) => {
    useAutoAnswer(true, answer, outcome)
    return <DockShell mark={<SecretMark />} title={title} meta={meta} ended={{tag, line}} />
}

/** A bar inside a slot of the real line height, so nothing moves when the text comes. */
const LineSlot = ({text, bar}: {text: string; bar: string}) => (
    <div className={`flex items-center ${text}`}>
        <span aria-hidden className="w-0 overflow-hidden">
            {" "}
        </span>
        <SkeletonBlock className={`h-3 ${bar}`} />
    </div>
)

/** "Enter a value" with bars where the text goes: the sentence, the label, the field. */
export const SecretDockSkeleton = ({
    title,
    meta,
    headerEnd,
    actions,
}: {
    title: string
    meta?: ReactNode
    headerEnd?: ReactNode
    actions: DockAction[]
}) => {
    const t = useT(secretDockCatalog)
    const phone = useDockPhone()
    return (
        <DockShell
            mark={<SecretMark />}
            title={title}
            meta={meta}
            headerEnd={headerEnd}
            footerStart={phone ? null : t("chat.secretDock.cannotSeeAgain")}
            actions={actions}
        >
            <div aria-busy className="flex flex-col gap-2">
                <LineSlot text="text-body" bar="w-3/4" />
                <div className="flex flex-col gap-1">
                    <LineSlot text="text-label" bar="w-12" />
                    <SkeletonBlock className="h-control w-full" shape="soft" />
                </div>
            </div>
        </DockShell>
    )
}
