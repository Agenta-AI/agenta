import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import secretDockCatalog from "@agenta/i18n/catalogs/chat.secretDock"
import {IconTile} from "@agenta/ui/composed"
import {useDockPhone} from "@agenta/ui/dock"
import {VaultIcon} from "@agenta/ui/icons"
import {SkeletonBlock} from "@agenta/ui/ui"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {DockShell, type DockAction} from "../DockShell"
import {useSelfClose, useSettleAnswer} from "../slot"

export const SecretMark = () => (
    <IconTile aria-hidden>
        <VaultIcon />
    </IconTile>
)

/** Skip: the request is answered "cancelled", and the dock closes at once. */
export const useSkipAction = (
    meta: ClientToolMeta,
    settle: ClientToolOutputHandler,
    before?: () => void,
): DockAction => {
    const t = useT(secretDockCatalog)
    const answer = useSettleAnswer(meta, settle)
    return {
        label: t("chat.secretDock.skip"),
        role: "dismiss",
        onPress: () => {
            before?.()
            void answer({status: "cancelled"}, {outcome: t("chat.secretDock.outcomeNotAdded")})
        },
    }
}

/** A secret dock that can no longer succeed: dimmed, a quiet tag, the reason, then it answers. */
export const EndedSecretDock = ({
    title,
    meta,
    tag,
    line,
    answer,
    canAnswer,
    outcome,
}: {
    title: string
    meta?: ReactNode
    tag: string
    line: string
    answer: () => unknown
    /** Off for a viewer who may not answer: the request then waits for one who may. */
    canAnswer: boolean
    outcome: string
}) => {
    useSelfClose(canAnswer, answer, outcome)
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
                <LineSlot text="text-body in-data-[phone-scale]:text-body-lg" bar="w-3/4" />
                <div className="flex flex-col gap-1">
                    <LineSlot text="text-label" bar="w-12" />
                    <SkeletonBlock className="h-control w-full" shape="soft" />
                </div>
            </div>
        </DockShell>
    )
}
