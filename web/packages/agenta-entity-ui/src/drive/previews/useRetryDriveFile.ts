import {useCallback, useState} from "react"

import {mountFileBlobQueryKey, mountFileBlobVersionsKey} from "@agenta/entities/drive"
import {type Mount, mountFileContentQueryKey} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

import {DRIVE_SOURCE_KEY} from "../driveFileSource"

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
                  mountFileBlobQueryKey(projectId, mountId, path),
                  mountFileBlobVersionsKey(projectId, mountId, path),
              ]
            : [[DRIVE_SOURCE_KEY]]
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
