import type {Atom, getDefaultStore} from "jotai"

type Store = ReturnType<typeof getDefaultStore>

const SETTLE_TIMEOUT_MS = 15_000

/**
 * Resolves with the atom's value once `ready` accepts it, and rejects after `timeoutMs`.
 * Subscribing mounts the atom, which is what starts a query behind it.
 */
export const settleAtom = <T>(
    store: Store,
    atom: Atom<T>,
    ready: (value: T) => boolean,
    timeoutMs = SETTLE_TIMEOUT_MS,
): Promise<T> =>
    new Promise((resolve, reject) => {
        let unsubscribe: () => void = () => undefined
        const timer = setTimeout(() => {
            unsubscribe()
            reject(new Error("The data did not load in time."))
        }, timeoutMs)
        const check = () => {
            const value = store.get(atom)
            if (!ready(value)) return
            clearTimeout(timer)
            unsubscribe()
            resolve(value)
        }
        unsubscribe = store.sub(atom, check)
        check()
    })
