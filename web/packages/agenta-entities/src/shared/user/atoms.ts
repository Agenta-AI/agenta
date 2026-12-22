/**
 * User Resolution Atoms
 *
 * Configurable atoms for resolving user IDs to user information.
 * These atoms are configured at app initialization with the actual data source.
 */

import {useMemo} from "react"

import {atom, useAtomValue, type Atom} from "jotai"
import {atomFamily} from "jotai-family"

// ============================================================================
// TYPES
// ============================================================================

/**
 * Minimal user information for display purposes
 */
export interface UserInfo {
    id: string
    username?: string | null
    name?: string | null
    email?: string | null
}

/**
 * Workspace member structure (matches the app's WorkspaceMember type)
 */
export interface WorkspaceMember {
    user: {
        id?: string
        username?: string
        name?: string
        email?: string
    }
}

/**
 * Configuration for user atoms
 */
export interface UserAtomConfig {
    /**
     * Atom that provides the list of workspace/org members.
     * Each member should have a `user` property with id, username, name, email.
     */
    membersAtom: Atom<WorkspaceMember[]>

    /**
     * Atom that provides the current logged-in user.
     */
    currentUserAtom: Atom<UserInfo | null>

    /**
     * Service account id to name. A service key writes the account's id where a person's id goes.
     */
    serviceAccountNamesAtom?: Atom<ReadonlyMap<string, string>>
}

// ============================================================================
// STATE
// ============================================================================

let atomConfig: UserAtomConfig | null = null

// Fallback atoms when not configured
const emptyMembersAtom = atom<WorkspaceMember[]>([])

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Configure the user resolution atoms with actual data sources.
 * This should be called during app initialization.
 *
 * @example
 * ```typescript
 * import { setUserAtoms } from '@agenta/entities/shared'
 * import { workspaceMembersAtom, userAtom } from '@/state/...' // app-layer atoms
 *
 * setUserAtoms({
 *   membersAtom: workspaceMembersAtom,
 *   currentUserAtom: userAtom,
 * })
 * ```
 */
export function setUserAtoms(config: UserAtomConfig): void {
    atomConfig = config
}

// ============================================================================
// ATOMS
// ============================================================================

/**
 * Atom that provides the current user
 */
export const currentUserAtom = atom<UserInfo | null>((get) => {
    if (!atomConfig) return null
    return get(atomConfig.currentUserAtom)
})

/**
 * Atom that provides the full list of workspace members.
 * Reads from the configured membersAtom (set via setUserAtoms at app init).
 * Returns [] when not configured.
 */
export const workspaceMembersAtom = atom<WorkspaceMember[]>((get) => {
    if (!atomConfig) return []
    return get(atomConfig.membersAtom)
})

/**
 * Atom family to resolve a user ID to user information.
 * Returns UserInfo if found, null otherwise.
 */
export const userByIdFamily = atomFamily((userId: string | null | undefined) =>
    atom<UserInfo | null>((get) => {
        if (!userId) return null

        // Get members from configured atom
        const membersAtom = atomConfig?.membersAtom ?? emptyMembersAtom
        const members = get(membersAtom)

        // Find member by user ID
        const idStr = String(userId)
        const member = members.find((m) => String(m.user?.id ?? "") === idStr)

        if (!member?.user) return null

        return {
            id: String(member.user.id ?? userId),
            username: member.user.username ?? null,
            name: member.user.name ?? null,
            email: member.user.email ?? null,
        }
    }),
)

/**
 * The name of an actor id (a `created_by_id` and the like): a member's name, else a service
 * account's name, else null so the caller shows its unknown-author fallback. Service accounts are
 * read only on a member miss, so a screen of people's items does not fetch them.
 */
export const actorNameFamily = atomFamily((actorId: string | null | undefined) =>
    atom<string | null>((get) => {
        if (!actorId) return null
        const user = get(userByIdFamily(actorId))
        if (user) {
            const named = [user.username, user.name, user.email]
                .map((value) => (typeof value === "string" ? value.trim() : ""))
                .find(Boolean)
            return named || null
        }
        // Until the members have loaded every id is a miss; service accounts wait for a real one.
        if (get(workspaceMembersAtom).length === 0) return null
        const names = atomConfig?.serviceAccountNamesAtom
        return names ? (get(names).get(String(actorId)) ?? null) : null
    }),
)

// ============================================================================
// HOOKS
// ============================================================================

/** The display name of an actor id; see `actorNameFamily`. */
export function useActorName(actorId: string | null | undefined): string | null {
    return useAtomValue(useMemo(() => actorNameFamily(actorId), [actorId]))
}

/** The names of several actor ids at once (a list that sorts by them); unknown ids are left out. */
export function useActorNames(actorIds: readonly string[]): ReadonlyMap<string, string> {
    const key = [...new Set(actorIds)].sort().join(",")
    const namesAtom = useMemo(
        () =>
            atom((get) => {
                const names = new Map<string, string>()
                for (const id of key ? key.split(",") : []) {
                    const name = get(actorNameFamily(id))
                    if (name) names.set(id, name)
                }
                return names as ReadonlyMap<string, string>
            }),
        [key],
    )
    return useAtomValue(namesAtom)
}

/**
 * Check if a user ID matches the current logged-in user
 */
export function useIsCurrentUser(userId: string | null | undefined): boolean {
    const currentUser = useAtomValue(currentUserAtom)
    const userAtom = useMemo(() => userByIdFamily(userId), [userId])
    const user = useAtomValue(userAtom)

    if (!currentUser || !userId) return false

    // Check by ID
    if (currentUser.id && String(currentUser.id) === String(userId)) {
        return true
    }

    // Check by username/email match
    const normalize = (val: string | null | undefined): string | null =>
        typeof val === "string" && val.trim().length ? val.trim().toLowerCase() : null

    const currentUsername = normalize(currentUser.username)
    const currentEmail = normalize(currentUser.email)
    const userUsername = normalize(user?.username)
    const userEmail = normalize(user?.email)

    if (currentUsername && userUsername && currentUsername === userUsername) {
        return true
    }
    if (currentEmail && userEmail && currentEmail === userEmail) {
        return true
    }

    return false
}
