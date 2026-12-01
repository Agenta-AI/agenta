import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithStorage} from "jotai/utils"

/** Ids kept per list: deleted sessions drop off the old end. */
const MAX_KEPT = 200

const storedAtomFamily = atomFamily((list: string) =>
    atomWithStorage<string[]>(`agenta:session-tree:collapsed:${list}`, []),
)

/**
 * The rows of one list whose children are hidden, kept across reloads. Read: the set. Write: a
 * session id, which hides or shows that row's children.
 */
export const sessionTreeCollapsedAtomFamily = atomFamily((list: string) => {
    let read: string[] | null = null
    let set: ReadonlySet<string> = new Set()
    return atom(
        (get) => {
            const ids = get(storedAtomFamily(list))
            if (ids !== read) {
                read = ids
                set = new Set(ids)
            }
            return set
        },
        (get, setAtom, sessionId: string) => {
            const ids = get(storedAtomFamily(list))
            setAtom(
                storedAtomFamily(list),
                ids.includes(sessionId)
                    ? ids.filter((id) => id !== sessionId)
                    : [...ids, sessionId].slice(-MAX_KEPT),
            )
        },
    )
})
