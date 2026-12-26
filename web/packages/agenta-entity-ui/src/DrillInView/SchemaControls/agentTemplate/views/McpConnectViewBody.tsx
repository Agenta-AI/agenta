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
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, ViewFooterStart, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {OwnerScopeField, type ConnectionOwner} from "../../../../accounts/OwnerScopeField"
import {useMcpConnectScreens} from "../../../../mcpEndpoint/McpConnectJourney"
import {secretFormView} from "../../../../secret/views/secretFormView"

import {FooterReason} from "./FooterReason"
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
        onCreateSecret: push
            ? (seed, onSaved) =>
                  void push(secretFormView, seed, {kind: "project"}, ({slug}) => onSaved(slug))
            : undefined,
    })
    useViewTitle(reconnect ? t("entityUi.mcpConnect.reconnect") : t("entityUi.mcpJourney.connect"))

    const done = connected !== null || journey.state.status === "connected"
    const {sealed, settingUp} = screens
    // A save that waits until the key is checked and its credential has become a connection.
    const [held, setHeld] = useState<{release: () => void} | null>(null)
    // The address the view opened with: empty, or a reconnect's saved one.
    const [openingUrl] = useState(journey.state.url)
    useViewForm({
        // Leaving asks only after a change of address or owner, and drops the pending connection.
        dirty:
            !done &&
            !sealed &&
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
            // The provider's window needs the press itself, so the person stays here.
            if (!settingUp) {
                if (screens.confirmOpensWindow) {
                    if (hasUserActivation()) void screens.confirm()
                } else await screens.confirm()
            }
            // The stack lets nobody leave while a save runs, so this one ends with the connection.
            await new Promise<void>((resolve) => setHeld({release: resolve}))
            return "stay"
        },
    })
    useEffect(() => {
        if (!held || settingUp) return
        held.release()
        setHeld(null)
    }, [held, settingUp])
    useEffect(() => () => held?.release(), [held])
    // What starts after the press (the check of a key, the end of a sign-in) has no save of its own.
    const {save, back, cancel} = nav
    useEffect(() => {
        if (settingUp) void save()
    }, [settingUp, save])

    // Connected: leave, tell the opener, and check again the setup that the sign-in may have fixed.
    const latest = useRef({onConnected: params.onConnected, back, cancel})
    latest.current = {onConnected: params.onConnected, back, cancel}
    useEffect(() => {
        if (!connected) return
        void invalidateAgentRequirements()
        void (async () => {
            const {onConnected, ...leave} = latest.current
            // `back` is refused while the leave dialog asks; `cancel` leaves once that is answered.
            if (!(await leave.back())) leave.cancel()
            onConnected?.(connected)
        })()
    }, [connected])

    // Leaving before the end drops the pending connection and closes the provider's window.
    const giveUp = useRef<() => void>(() => undefined)
    giveUp.current = () => {
        screens.abandon()
        params.onLeft?.()
    }
    // A stored credential is a connection, also when the person leaves before it is listed.
    const keptRef = useRef(done || sealed)
    keptRef.current = done || sealed
    useEffect(
        () => () => {
            if (!keptRef.current) giveUp.current()
        },
        [],
    )

    // A phone says what is missing over its button already.
    const phone = useIsPanePhone()
    return (
        <PaneBody>
            {screens.body}
            {phone || done || !screens.confirmBlockedReason ? null : (
                <ViewFooterStart>
                    <FooterReason>{screens.confirmBlockedReason}</FooterReason>
                </ViewFooterStart>
            )}
        </PaneBody>
    )
}

export default McpConnectViewBody
