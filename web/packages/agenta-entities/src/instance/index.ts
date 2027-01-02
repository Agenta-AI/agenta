import {getInstanceClient} from "@agenta/sdk/resources"
import {sessionAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"
import {z} from "zod"

const instanceOperationsSchema = z.object({count: z.number(), operations: z.array(z.string())})

/** Covers the answer's body too: the client's own timeout ends when the headers arrive. */
const DISCOVERY_TIMEOUT_MS = 5_000

/** The operation IDs this API serves, or null for an older API without the endpoint. */
export const fetchInstanceOperations = async (): Promise<string[] | null> => {
    const stalled = new AbortController()
    const timer = setTimeout(() => stalled.abort(), DISCOVERY_TIMEOUT_MS)
    try {
        // The query below retries.
        const data = await getInstanceClient().fetchInstanceOperations({
            abortSignal: stalled.signal,
            maxRetries: 0,
        })
        return instanceOperationsSchema.parse(data).operations
    } catch (error) {
        if ((error as {statusCode?: number} | null)?.statusCode === 404) return null
        throw error
    } finally {
        clearTimeout(timer)
    }
}

/** An answer is kept for the page's life. A failure is not: the next mount or focus asks again. */
const instanceOperationsQueryAtom = atomWithQuery<string[] | null>((get) => ({
    queryKey: ["instance-operations"],
    queryFn: fetchInstanceOperations,
    enabled: Boolean(get(sessionAtom)),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
    retryOnMount: true,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
}))

/**
 * Should the app request `operationId`? True when the API lists it, and for an older API without
 * the list. Undefined while the first read of a mount runs; false after it failed.
 */
export const shouldRequestInstanceOperationAtomFamily = atomFamily((operationId: string) =>
    atom((get): boolean | undefined => {
        const {data, isFetched} = get(instanceOperationsQueryAtom)
        if (data === undefined) return isFetched ? false : undefined
        return data === null || data.includes(operationId)
    }),
)
