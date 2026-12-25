/**
 * The device sign-in: the code, "Copy", "Open ChatGPT" and the countdown. The view goes back by
 * itself when the sign-in arrives; leaving it cancels the sign-in and stops the poll. For an
 * organization's subscription a changed "Projects that can use it" is saved when it changes.
 */
import {useEffect, useRef, useState} from "react"

import {subscriptionConnectionFor, type ProviderConnection} from "@agenta/entities/secret"
import {PaneBody} from "@agenta/ui/pane"
import {copyToClipboard} from "@agenta/ui/utils"
import {useViewTitle, type ViewNav, type ViewProps} from "@agenta/ui/view-stack"

import {useOrganizationProjectsDraft} from "../useOrganizationProjectsDraft"
import {useSubscriptionSignIn} from "../useSubscriptionSignIn"

import type {ProviderOwnerScope} from "./providerOwners"
import {SavedConnectionGate} from "./SavedConnectionGate"
import {SubscriptionProjectsBlock} from "./SubscriptionProjectsBlock"
import {SubscriptionSignInCard, type SubscriptionSignInState} from "./SubscriptionSignInCard"
import type {SubscriptionViewParams} from "./subscriptionViews"
import {useProviderRequest} from "./useProviderRequest"
import {useSubscriptionOwner} from "./useSubscriptionOwner"

const SubscriptionSignInViewBody = ({params, nav}: ViewProps<SubscriptionViewParams>) => {
    const {owner, picker} = useSubscriptionOwner()
    const request = useProviderRequest(params.request)
    return (
        <SavedConnectionGate
            connectionId={params.connectionId}
            connections={owner.connections}
            onBack={() => void nav.back()}
        >
            {(saved) => (
                <PaneBody>
                    {picker}
                    <SignIn
                        key={owner.kind}
                        params={params}
                        saved={saved}
                        owner={owner}
                        nav={nav}
                        onStored={request.saved}
                        // With a choice of owner, the sign-in waits for it.
                        start={Boolean(params.start) && !picker}
                    />
                </PaneBody>
            )}
        </SavedConnectionGate>
    )
}

const SignIn = ({
    params,
    saved,
    owner,
    nav,
    start,
    onStored,
}: {
    params: SubscriptionViewParams
    /** The connection the view was opened for, if any. */
    saved: ProviderConnection | null
    owner: ProviderOwnerScope
    nav: ViewNav
    start: boolean
    onStored: () => void
}) => {
    const connection =
        saved ?? subscriptionConnectionFor([...owner.connections], params.provider) ?? null
    const organization = owner.kind === "organization" ? owner.organization : null
    // Set on unmount and on the first leave, so a late sign-in never moves the stack again.
    const leftRef = useRef(false)
    const signIn = useSubscriptionSignIn({
        provider: params.provider,
        connection,
        scope: owner.kind,
        organizationName: organization?.name,
        onSignedIn: () => {
            if (leftRef.current) return
            leftRef.current = true
            onStored()
            void nav.back()
        },
    })
    const {name, isReady, pending, starting, finishing, connect} = signIn
    useViewTitle(name)
    const [copied, setCopied] = useState(false)
    useEffect(() => setCopied(false), [pending])

    const editProjects = !!organization && !organization.readOnly && !!connection
    const draft = useOrganizationProjectsDraft({
        connection,
        enabled: editProjects,
        organizationName: organization?.name,
    })
    // Each choice is saved once; the draft queues one made while a save runs.
    useEffect(() => {
        if (draft.changed) void draft.apply()
    }, [draft.projects])

    // Only a Connect click starts the sign-in; the timer stops a dev double mount starting two.
    const startOnOpen = useRef(start && !isReady)
    useEffect(() => {
        if (!startOnOpen.current) return
        const timer = window.setTimeout(() => void connect(), 0)
        return () => window.clearTimeout(timer)
    }, [])

    // Leaving the view ends a sign-in that is still running, so its poll stops with it.
    const cancelRef = useRef(signIn.cancel)
    cancelRef.current = signIn.cancel
    useEffect(() => {
        // Reset on mount: React runs a development mount twice and keeps refs.
        leftRef.current = false
        return () => {
            leftRef.current = true
            cancelRef.current()
        }
    }, [])

    const state: SubscriptionSignInState = pending
        ? {phase: "waiting", attempt: pending, now: signIn.now, copied}
        : starting || finishing
          ? {phase: "busy"}
          : isReady
            ? {phase: "connected"}
            : {phase: "idle", lost: signIn.lostPoll}
    return (
        <>
            <SubscriptionSignInCard
                provider={params.provider}
                name={name}
                state={state}
                error={signIn.error}
                // A refused clipboard falls back to a selection copy; "Copied" shows only on success.
                onCopy={(code) => void copyToClipboard(code).then(setCopied)}
                onCancel={nav.cancel}
                onConnect={() => void connect()}
            />
            {editProjects && organization ? (
                <SubscriptionProjectsBlock organization={organization} draft={draft} />
            ) : null}
        </>
    )
}

export default SubscriptionSignInViewBody
