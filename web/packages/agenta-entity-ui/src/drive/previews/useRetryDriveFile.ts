import {useCallback, useState} from "react"

import {type Mount, mountFileContentQueryKey} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

/** Reads a file again, whatever its bytes come from. The banner stays while `retrying`. */
export const useRetryDriveFile = (mount: Mount | null, path: string) => {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const client = useAtomValue(queryClientAtom)
    const mountId = mount?.id
    const [retrying, setRetrying] = useState(false)
    const retry = useCallback(async () => {
        const keys = mountId
            ? [
                  mountFileContentQueryKey(projectId, mountId, path),
                  ["mounts", "file-blob", projectId, mountId, path],
                  ["mounts", "file-blob-version", projectId, mountId, path],
              ]
            : [["drive-source"]]
        setRetrying(true)
        try {
            await Promise.all(
                keys.map((queryKey) => client.refetchQueries({queryKey, type: "active"})),
            )
        } finally {
            setRetrying(false)
        }
    }, [client, projectId, mountId, path])
    return {retry, retrying}
}
