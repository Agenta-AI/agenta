import {useMemo} from "react"

import type {SessionGroup, SidebarSession} from "@agenta/navigation/sidebar"
import {
    arrangeSessionTree,
    sessionTreeCollapsedAtomFamily,
    sessionTreeTalks,
    type SessionTreeRow,
} from "@agenta/sessions/tree"
import {useAtom} from "jotai"

const NONE: ReadonlySet<string> = new Set()
const id = (session: SidebarSession) => session.sessionId
const parentId = (session: SidebarSession) => session.parentId
const running = (session: SidebarSession) => session.running

/** The rows of each group, with the sessions a session started under it. */
export const useSessionTreeRows = ({
    groups,
    scope,
    openId,
    placed,
    enabled,
}: {
    groups: readonly SessionGroup[]
    scope: string
    openId: string | null
    /** The sessions the person put in place: their tree stays there. */
    placed: ReadonlySet<string>
    enabled: boolean
}): {
    rowsOf: (group: SessionGroup) => SessionTreeRow<SidebarSession>[]
    toggle: (id: string) => void
} => {
    const [collapsed, toggle] = useAtom(sessionTreeCollapsedAtomFamily(scope))
    const rowsOf = useMemo(() => {
        const byGroup = new Map(
            groups.map(({key, sessions}) => [
                key,
                arrangeSessionTree(sessions, {
                    id,
                    parentId: enabled ? parentId : () => null,
                    collapsed,
                    placed,
                    focusId: openId,
                    talks: enabled
                        ? sessionTreeTalks(sessions, {id, parentId, running, reported: NONE})
                        : [],
                }),
            ]),
        )
        return (group: SessionGroup) => byGroup.get(group.key) ?? []
    }, [collapsed, enabled, groups, openId, placed])
    return {rowsOf, toggle}
}
