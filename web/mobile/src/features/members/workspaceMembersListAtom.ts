import type {WorkspaceMember} from "@agenta/entities/organization"
import {serviceAccountNamesAtom} from "@agenta/entities/serviceAccount"
import {setUserAtoms} from "@agenta/entities/shared/user"
import {userAtom} from "@agenta/shared/state"
import {atom} from "jotai"

/**
 * The members of the open workspace, once a screen that names people has loaded them
 * (`useBindWorkspaceMembers`). Empty until then: the app shell never loads them itself.
 */
export const workspaceMembersListAtom = atom<WorkspaceMember[]>([])

// Members name a user by the profile `id`, not by the login `uid` the session keeps.
const currentUserAtom = atom((get) => {
    const id = get(userAtom)?.id
    return id ? {id} : null
})

/** Points the package's actor lookup (`UserAuthorLabel`, "Created by") at members, then service accounts. */
export const bindUserLookup = () =>
    setUserAtoms({membersAtom: workspaceMembersListAtom, currentUserAtom, serviceAccountNamesAtom})
