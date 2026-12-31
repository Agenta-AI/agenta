import {useCallback} from "react"

import {fetchProfile} from "@agenta/entities/profile"
import {useSetAtom} from "jotai"
import Router from "next/router"

import {isAuthRoute} from "@/features/app/authRoute"
import {postAuthBootAtom} from "@/features/app/postAuthBoot"
import {markOnboardingPending} from "@/features/onboarding/onboardingPending"
import {writeLastAuthEmail, writeLastAuthMethod} from "@/lib/auth"
import {queryClient} from "@/lib/queryClient"

export interface AuthSuccess {
    /** "email" for password and one-time code, else the OIDC provider id. */
    method: string
    /** The address an email method signed in with. */
    email?: string
    /** SuperTokens' `createdNewRecipeUser`; account linking is off, so it means a new login. */
    isNewUser: boolean
}

/**
 * A new account owes onboarding; the mark is keyed by the Agenta user id the app reads later.
 * When the profile cannot load yet, an unowned mark stands in until Home reads the user.
 */
const markNewAccount = async () => {
    const user = await queryClient
        // Reuses the profile the sign-in just refetched; an invalidated one is still fetched.
        .fetchQuery({queryKey: ["profile"], queryFn: fetchProfile, staleTime: 30_000})
        .catch(() => null)
    markOnboardingPending(user?.id ?? null)
}

/** Every successful sign-in: remember the method, raise the loader, refetch, go home. */
export function useAuthSuccess() {
    const startBoot = useSetAtom(postAuthBootAtom)
    return useCallback(
        async ({method, email, isNewUser}: AuthSuccess) => {
            writeLastAuthMethod(method)
            if (method === "email" && email) writeLastAuthEmail(email)
            startBoot({account: isNewUser ? "new" : "returning", startedAt: Date.now()})
            try {
                await Promise.all([
                    queryClient.invalidateQueries({queryKey: ["profile"]}),
                    queryClient.invalidateQueries({queryKey: ["mobile", "projects"]}),
                ])
                if (isNewUser) await markNewAccount()
                // AuthGate may have left already; a second replace would cancel the root's own forward.
                if (isAuthRoute(Router.pathname)) await Router.replace("/")
            } catch (error) {
                startBoot(null)
                throw error
            }
        },
        [startBoot],
    )
}
