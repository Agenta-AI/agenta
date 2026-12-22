import {useCallback} from "react"

import {useRouter} from "next/router"

/** The open service account, from `?account=`; empty on the list. */
export const useOpenServiceAccountId = (): string => {
    const router = useRouter()
    return typeof router.query.account === "string" ? router.query.account : ""
}

/**
 * Opens one account (an id) or goes back to the list (empty), in place. `replace` swaps the
 * history entry, for a page that is gone.
 */
export const useOpenServiceAccount = () => {
    const router = useRouter()
    return useCallback(
        (accountId: string, {replace = false}: {replace?: boolean} = {}) => {
            const query = {...router.query}
            if (accountId) query.account = accountId
            else delete query.account
            const url = {pathname: router.pathname, query}
            if (replace) void router.replace(url, undefined, {shallow: true})
            else void router.push(url, undefined, {shallow: true})
        },
        [router],
    )
}
