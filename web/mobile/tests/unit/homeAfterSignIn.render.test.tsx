// @vitest-environment jsdom
/**
 * After a sign-in, AuthGate and `useAuthSuccess` can both leave the sign-in page, and the root
 * then forwards to the project. The router here is Next's rule only: a newer navigation cancels
 * the one in flight.
 */
import {act, useSyncExternalStore} from "react"

import {fetchProfile} from "@agenta/entities/profile"
import {QueryClientProvider, useQuery} from "@tanstack/react-query"
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {router, listeners, server} = vi.hoisted(() => {
    const listeners = new Set<() => void>()
    const router = {
        pathname: "/auth",
        inFlight: null as string | null,
        isReady: true,
        query: {},
        get asPath() {
            return this.pathname
        },
        replace: async (url: string) => {
            router.inFlight = url
            return true
        },
    }
    const server = {
        signedIn: false,
        answerProfile: () => {},
    }
    return {router, listeners, server}
})

vi.mock("next/router", () => ({default: router, useRouter: () => router}))
vi.mock("@agenta/entities/profile", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/profile")>()),
    fetchProfile: () =>
        server.signedIn
            ? new Promise((resolve) => {
                  server.answerProfile = () => resolve({id: "u1"})
              })
            : Promise.resolve(null),
}))
vi.mock("@/lib/context", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/context")>()),
    fetchProjects: async () =>
        server.signedIn
            ? {
                  kind: "ok",
                  projects: [{project_id: "p1", project_name: "Default", workspace_id: "ws1"}],
              }
            : {kind: "unauthenticated"},
}))

import {AuthGate} from "@/features/app/AuthGate"
import {useAuthSuccess} from "@/features/auth/useAuthSuccess"
import {ContextResolver} from "@/features/context/ContextResolver"
import {forgetInvite, rememberInvite} from "@/features/invite/pendingInvite"
import {isOnboardingPending} from "@/features/onboarding/onboardingPending"
import {queryClient} from "@/lib/queryClient"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let isNewUser = false

const SignIn = () => {
    const onSuccess = useAuthSuccess()
    return <button onClick={() => void onSuccess({method: "email", isNewUser})}>Sign in</button>
}

/** Stands in for the home page: records the onboarding mark at its first read of the user. */
let markAtFirstRead: boolean | null = null
const Home = () => {
    const {data: user} = useQuery({queryKey: ["profile"], queryFn: fetchProfile})
    if (user) markAtFirstRead ??= isOnboardingPending(user.id)
    return null
}

const App = () => {
    const pathname = useSyncExternalStore(
        (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        () => router.pathname,
    )
    // The app reads the profile on every page, so a sign-in waits for its refetch.
    useQuery({queryKey: ["profile"], queryFn: fetchProfile})
    return (
        <>
            <AuthGate />
            {pathname.startsWith("/auth") ? <SignIn /> : null}
            {pathname === "/" ? <ContextResolver /> : null}
            {pathname.startsWith("/w/") ? <Home /> : null}
        </>
    )
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))

/** The navigation in flight lands. */
const land = async () => {
    await act(async () => {
        if (router.inFlight) router.pathname = router.inFlight
        router.inFlight = null
        listeners.forEach((listener) => listener())
    })
    await settle()
}

const answerProfile = async () => {
    await act(async () => server.answerProfile())
    await settle()
}

const signInFrom = async (pathname: string) => {
    router.pathname = pathname
    render(
        <QueryClientProvider client={queryClient}>
            <App />
        </QueryClientProvider>,
    )
    await settle()
    server.signedIn = true
    await act(async () => screen.getByRole("button", {name: "Sign in"}).click())
    await settle()
}

beforeEach(() => {
    router.inFlight = null
    server.signedIn = false
    isNewUser = false
    markAtFirstRead = null
    localStorage.clear()
    queryClient.clear()
})

afterEach(() => {
    cleanup()
    forgetInvite()
    queryClient.clear()
})

describe("after a sign-in", () => {
    it("opens the project when the profile answers while the root is forwarding", async () => {
        await signInFrom("/auth")
        await land()
        await answerProfile()
        await land()
        await land()
        expect(router.pathname).toBe("/w/ws1/p/p1/apps")
    })

    it("opens the project when the profile answers before the sign-in page is left", async () => {
        await signInFrom("/auth")
        await answerProfile()
        await land()
        await land()
        expect(router.pathname).toBe("/w/ws1/p/p1/apps")
    })

    it("stays on the project when the profile answers last", async () => {
        await signInFrom("/auth")
        await land()
        await land()
        await answerProfile()
        expect(router.inFlight).toBeNull()
        expect(router.pathname).toBe("/w/ws1/p/p1/apps")
    })

    it("marks a new account for onboarding before the home page first reads the user", async () => {
        isNewUser = true
        await signInFrom("/auth")
        await land()
        await land()
        await answerProfile()
        expect(markAtFirstRead).toBe(true)
    })

    it("opens a pending invite when the profile answers while the root is forwarding", async () => {
        rememberInvite({
            token: "t",
            email: "a@b.c",
            organization_id: "o1",
            workspace_id: "w1",
            project_id: "p1",
        })
        await signInFrom("/auth")
        await land()
        await answerProfile()
        await land()
        await land()
        expect(router.pathname).toBe("/invite")
    })

    it("leaves the provider callback, which AuthGate never does", async () => {
        await signInFrom("/auth/callback/[provider]")
        await answerProfile()
        await land()
        await land()
        expect(router.pathname).toBe("/w/ws1/p/p1/apps")
    })
})
