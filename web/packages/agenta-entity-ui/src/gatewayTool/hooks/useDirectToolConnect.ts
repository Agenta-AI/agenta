import {useCallback, useEffect, useRef, useState} from "react"

import {
    createToolConnection,
    fetchToolConnection,
    invalidateToolConnections,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"
import {defaultConnectionName, generateDefaultSlug, randomAlphanumeric} from "@agenta/shared/utils"
import {usePaneToast} from "@agenta/ui/pane"

import {openToolAuthPopup} from "../utils/openToolAuthPopup"

export interface DirectConnectInput {
    integrationKey: string
    integrationName: string
    authSchemes?: string[]
    /** Existing connections for this integration; names the new one `Name 2`, `Name 3`… */
    existingCount?: number
}

const latest = async (id: string | null | undefined): Promise<ToolConnection | null> => {
    if (!id) return null
    try {
        return (await fetchToolConnection(id)).connection ?? null
    } catch {
        return null
    }
}

/** One-click connect under a generated name; `onSettled` gets the connection as it ended up. */
export function useDirectToolConnect(
    onSettled?: (integrationKey: string, connection: ToolConnection | null) => void,
) {
    const [connectingKey, setConnectingKey] = useState<string | null>(null)
    const cleanupRef = useRef<(() => void) | null>(null)
    const busyRef = useRef(false)
    const toast = usePaneToast()
    const mountedRef = useRef(true)
    const onSettledRef = useRef(onSettled)
    onSettledRef.current = onSettled

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            cleanupRef.current?.()
        }
    }, [])

    const connect = useCallback(
        async ({
            integrationKey,
            integrationName,
            authSchemes,
            existingCount,
        }: DirectConnectInput) => {
            // One attempt at a time: a second would create a second connection.
            if (!integrationKey || busyRef.current) return
            busyRef.current = true
            setConnectingKey(integrationKey)
            const name = defaultConnectionName(integrationName, existingCount ?? 0)
            const slug = generateDefaultSlug(name || integrationKey, randomAlphanumeric(3))
            const hasOauth =
                !authSchemes?.length ||
                authSchemes.some((scheme) => scheme.toLowerCase().includes("oauth"))
            const settle = async (id: string | null | undefined) => {
                const connection = await latest(id)
                invalidateToolConnections()
                busyRef.current = false
                if (!mountedRef.current) return
                setConnectingKey(null)
                onSettledRef.current?.(integrationKey, connection)
            }
            try {
                const result = await createToolConnection({
                    connection: {
                        slug,
                        name: name || slug,
                        provider_key: "composio",
                        integration_key: integrationKey,
                        data: {auth_scheme: hasOauth ? "oauth" : "api_key"},
                    },
                })
                invalidateToolConnections()
                const id = result.connection?.id
                const redirectUrl = (result.connection?.data as Record<string, unknown> | undefined)
                    ?.redirect_url
                if (typeof redirectUrl !== "string" || !redirectUrl || !mountedRef.current) {
                    await settle(id)
                    return
                }
                cleanupRef.current = openToolAuthPopup(
                    redirectUrl,
                    () => {
                        cleanupRef.current = null
                        void settle(id)
                    },
                    toast,
                )
                if (!cleanupRef.current) {
                    busyRef.current = false
                    setConnectingKey(null)
                }
            } catch {
                busyRef.current = false
                if (mountedRef.current) setConnectingKey(null)
            }
        },
        [toast],
    )

    return {connect, connectingKey}
}
