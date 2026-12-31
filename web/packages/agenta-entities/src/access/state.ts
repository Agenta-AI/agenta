import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {checkProjectPermission, projectPermissionQueryKey} from "./api"

/**
 * One effective permission of the signed-in person in the project on screen.
 *
 * Package code cannot call the app's permission hook, so the check lives here and reads the
 * project from `projectIdAtom`, the one project any surface is scoped to.
 */
const projectPermissionQueryAtomFamily = atomFamily((action: string) =>
    atomWithQuery<boolean>((get) => {
        const projectId = get(projectIdAtom)
        return {
            queryKey: projectPermissionQueryKey(projectId ?? "", action),
            queryFn: () => checkProjectPermission(projectId ?? "", action),
            enabled: Boolean(get(sessionAtom) && projectId),
            staleTime: 30_000,
            // One failed request must not read as "may not": ask once more.
            retry: 1,
        }
    }),
)

/**
 * Does the reader hold `action` here? False while the check is in flight and false on an error,
 * so a gated read is never sent before the answer is in.
 */
export const projectPermissionAtomFamily = atomFamily((action: string) =>
    atom((get) => get(projectPermissionQueryAtomFamily(action)).data === true),
)

/**
 * Did the backend refuse `action`? False while the answer is unknown (in flight or failed), so a
 * caller can tell "may not" from "not known yet".
 */
export const projectPermissionDeniedAtomFamily = atomFamily((action: string) =>
    atom((get) => get(projectPermissionQueryAtomFamily(action)).data === false),
)

/**
 * Can the answer for `action` still become "yes"? True while a check is in flight, including a
 * refetch over a cached "no". A cached "yes" is usable at once, so its refetch is not waited for.
 */
export const projectPermissionPendingAtomFamily = atomFamily((action: string) =>
    atom((get) => {
        const query = get(projectPermissionQueryAtomFamily(action))
        return query.isFetching && query.data !== true
    }),
)

/**
 * May the reader read trace content (spans, traces and analytics) in this project?
 *
 * Every trace read in the packages gates on this, so a role without `view_spans` sends no span,
 * trace or analytics request at all instead of collecting refusals that read as missing data.
 */
export const canViewSpansAtom = projectPermissionAtomFamily("view_spans")

/**
 * Is the `view_spans` check still in flight? A reader who may read traces should see
 * "loading", not "no data", until the answer is in.
 */
export const canViewSpansPendingAtom = atom(
    (get) => get(projectPermissionQueryAtomFamily("view_spans")).isLoading,
)
