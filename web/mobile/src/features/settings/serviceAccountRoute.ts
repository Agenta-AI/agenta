import {useCallback} from "react"

import {useRouter} from "next/router"

/** The open service account, from `?account=`; empty on the list. */
export const useOpenServiceAccountId = (): string => {
    const router = useRouter()
    return typeof router.query.account === "string" ? router.query.account : ""
}

/** Opens one account (an id) or goes back to the list (empty), in place. */
export const useOpenServiceAccount = () => {
    const router = useRouter()
    return useCallback(
        (accountId: string) => {
            const query = {...router.query}
            if (accountId) query.account = accountId
            else delete query.account
            void router.push({pathname: router.pathname, query}, undefined, {shallow: true})
        },
        [router],
    )
}
