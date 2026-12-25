import {useEffect, useMemo, useRef, useState} from "react"

import {
    mcpEndpointsQueryAtom,
    useMcpConnectJourney,
    type McpConnectedEndpoint,
} from "@agenta/entities/mcpEndpoint"
import {invalidateAgentRequirements} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import mcpJourneyCatalog from "@agenta/i18n/catalogs/entityUi.mcpJourney"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import {PaneBody} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {OwnerScopeField, type ConnectionOwner} from "../../../../accounts/OwnerScopeField"
import {useMcpConnectScreens} from "../../../../mcpEndpoint/McpConnectJourney"
import {secretFormView} from "../../../../secret/views/secretFormView"

import type {McpConnectViewParams} from "./mcpConnectView"

/** Whether this code runs inside a press the browser still counts (it then allows a window). */
const hasUserActivation = (): boolean =>
    // Without the API, assume a press: the journey's own window fallback still applies.
    navigator.userActivation?.isActive ?? true

const McpConnectViewBody = ({params, nav}: ViewProps<McpConnectViewParams>) => {
    const t = useT(mcpViewsCatalog, mcpJourneyCatalog, mcpConnectCatalog)
    const endpoints = useAtomValue(mcpEndpointsQueryAtom).data
    const existingNames = useMemo(
        () => (endpoints ?? []).map((endpoint) => endpoint.name),
        [endpoints],
    )
    const reconnect = params.reconnect ?? null
    const [connected, setConnected] = useState<McpConnectedEndpoint | null>(null)
    // A reconnect repairs the project's sign-in. Otherwise the first permitted owner is the default.
    const permitted = reconnect ? [] : (params.owners ?? [])
    const [initialOwner] = useState<ConnectionOwner>(permitted[0] ?? "project")
    const [chosenOwner, setOwner] = useState(initialOwner)
    const owner = permitted.includes(chosenOwner) ? chosenOwner : (permitted[0] ?? "project")
    const journey = useMcpConnectJourney({
        existingNames,
        reconnect,
        owner,
        onConnected: setConnected,
    })
    const {push} = nav
    const screens = useMcpConnectScreens({
        journey,
        existingNames,
        reconnect,
        onClose: nav.cancel,
        ownerField:
            permitted.length > 1 ? (
                <OwnerScopeField value={owner} owners={permitted} onChange={setOwner} />
            ) : null,
        onCreateSecret: (seed, onSaved) =>
            void push?.(secretFormView, seed, {kind: "project"}, ({slug}) => onSaved(slug)),
    })
    useViewTitle(reconnect ? t("entityUi.mcpConnect.reconnect") : t("entityUi.mcpJourney.connect"))

    const done = connected !== null || journey.state.status === "connected"
    // The address the view opened with: empty, or a reconnect's saved one.
    const [openingUrl] = useState(journey.state.url)
    useViewForm({
        // Leaving asks only after the person changed the address or the owner. It drops the
        // pending connection (see below).
        dirty:
            !done &&
            (journey.state.url.trim() !== openingUrl.trim() || chosenOwner !== initialOwner),
        saveWhenClean: true,
        leaveDescription: t("entityUi.mcpViews.connectLeaveDescription"),
        // An empty reason turns the action off and says nothing: the screen shows what runs.
        blocked:
            !done && screens.canConfirm && screens.screen !== "waiting"
                ? null
                : (screens.confirmBlockedReason ?? ""),
        saveLabel: screens.confirmLabel,
        cancel: screens.cancelWait ?? undefined,
        save: async () => {
            // The provider's window needs the press itself: from the leave dialog (after awaits)
            // the browser would refuse it, so the person stays on the step.
            if (screens.confirmOpensWindow) {
                if (hasUserActivation()) void screens.confirm()
            } else await screens.confirm()
            return "stay"
        },
    })

    // Connected: leave, tell the opener (it may open the server's view), and check the agents'
    // setup again, which the sign-in may have fixed.
    const latest = useRef({onConnected: params.onConnected, leave: nav.cancel})
    latest.current = {onConnected: params.onConnected, leave: nav.cancel}
    useEffect(() => {
        if (!connected) return
        void invalidateAgentRequirements()
        latest.current.leave()
        latest.current.onConnected?.(connected)
    }, [connected])

    // Leaving before the end drops the pending connection and closes the provider's window.
    const giveUp = useRef<() => void>(() => undefined)
    giveUp.current = () => {
        screens.abandon()
        params.onLeft?.()
    }
    const doneRef = useRef(done)
    doneRef.current = done
    useEffect(
        () => () => {
            if (!doneRef.current) giveUp.current()
        },
        [],
    )

    return <PaneBody>{screens.body}</PaneBody>
}

export default McpConnectViewBody
