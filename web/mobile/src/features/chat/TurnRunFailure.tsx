import {useState} from "react"

import {
    describeRunFailure,
    RunFailure,
    type RunFailureInput,
    type RunRecoveryTarget,
} from "@agenta/chat/transcript"
import dynamic from "next/dynamic"

import {useProjectPermissionState} from "../context/useProjectPermission"

import {
    useBillingRoute,
    useCanBuyCredits,
    useProjectRoute,
    useProviderRecovery,
} from "./providerRecovery"

const RunErrorBuyCreditsDialog = dynamic(
    () => import("./RunErrorBuyCreditsDialog").then((m) => m.RunErrorBuyCreditsDialog),
    {ssr: false},
)
const RunErrorPlansDialog = dynamic(
    () => import("./RunErrorPlansDialog").then((m) => m.RunErrorPlansDialog),
    {ssr: false},
)
const RunErrorProviderDrawer = dynamic(
    () => import("./RunErrorProviderDrawer").then((m) => m.RunErrorProviderDrawer),
    {ssr: false},
)

type Surface = "providers" | "buy-credits" | "plans"

/** A failed turn with the ways out /m can open. Its own component, so only a failed turn asks for them. */
export const TurnRunFailure = ({failure}: {failure: Omit<RunFailureInput, "can" | "onSignIn">}) => {
    const {projectId} = useProjectRoute()
    const openProviders = useProviderRecovery()
    const openBilling = useBillingRoute()
    const buyCredits = useCanBuyCredits(failure.code)
    const keys = useProjectPermissionState(projectId ?? "", "edit_secret")
    // Most readers may: drawn as such until the answer comes, so the turn does not grow for them.
    const editKeys = keys.allowed || keys.pending
    const view = describeRunFailure({
        ...failure,
        can: {
            providers: Boolean(openProviders),
            buyCredits,
            plans: Boolean(openBilling),
            editKeys,
        },
        onSignIn: openProviders,
    })

    const [open, setOpen] = useState<Surface | null>(null)
    const [providerKind, setProviderKind] = useState<string | undefined>()
    // Mounted from the first open on, so a surface's queries run only once it is used.
    const [used, setUsed] = useState<readonly Surface[]>([])
    const show = (surface: Surface) => {
        setUsed((list) => (list.includes(surface) ? list : [...list, surface]))
        setOpen(surface)
    }
    const recover = (target: RunRecoveryTarget) => {
        switch (target.kind) {
            case "route":
                return target.onClick()
            case "external":
                return
            case "providers":
                setProviderKind(target.providerKind)
                return show("providers")
            case "buy-credits":
            case "plans":
                return show(target.kind)
            default: {
                const unreachable: never = target
                return unreachable
            }
        }
    }

    return (
        <>
            <RunFailure view={view} onRecover={recover} afterAnswer={failure.afterAnswer} />
            {used.includes("providers") ? (
                <RunErrorProviderDrawer
                    open={open === "providers"}
                    onClose={() => setOpen(null)}
                    providerKind={providerKind}
                />
            ) : null}
            {projectId && used.includes("buy-credits") ? (
                <RunErrorBuyCreditsDialog
                    projectId={projectId}
                    open={open === "buy-credits"}
                    onOpenChange={(next) => setOpen(next ? "buy-credits" : null)}
                    onUpgrade={() => show("plans")}
                />
            ) : null}
            {projectId && used.includes("plans") ? (
                <RunErrorPlansDialog
                    projectId={projectId}
                    open={open === "plans"}
                    onOpenChange={(next) => setOpen(next ? "plans" : null)}
                />
            ) : null}
        </>
    )
}
