/** An app's stored file access: its level, what the header says about it, and the setting. */
import {useCallback, useState, type ReactNode} from "react"

import type {AppAccess} from "@agenta/entities/drive"

import {AccessSetting} from "./AppAccessDialogs"
import {useGrantLevel, type GrantStore} from "./htmlAppEnv"

/** "read-only": it asked to write and may not, and the person can change that. */
export type AppAccessHint = "read-only" | "no-access"

export interface AppAccessState {
    /** Null: never answered. */
    level: AppAccess | null
    hint: AppAccessHint | null
    openSetting: () => void
}

export function useAppAccess({
    mountId,
    dir,
    folder,
    appName,
    grants,
    canEditMounts,
    needsWrite,
}: {
    mountId: string | null
    /** App dir, mount-relative: the grant's key. */
    dir: string
    /** The same folder, by name. */
    folder: string
    appName: string
    grants: GrantStore
    canEditMounts: boolean
    needsWrite: boolean
}): AppAccessState & {dialog: ReactNode} {
    const level = useGrantLevel(grants, mountId, dir, canEditMounts)
    const [setting, setSetting] = useState({open: false, opened: 0})
    const openSetting = useCallback(
        () => setSetting(({opened}) => ({open: true, opened: opened + 1})),
        [],
    )
    const close = () => setSetting(({opened}) => ({open: false, opened}))
    const save = (next: AppAccess) => {
        close()
        // Read chosen here is deliberate, so the app is not asked about writing again.
        if (mountId) grants.set(mountId, dir, {level: next, writeRefused: next === "read"})
    }
    const readOnly = canEditMounts && level === "read" && needsWrite
    return {
        level,
        hint: level === "none" ? "no-access" : readOnly ? "read-only" : null,
        openSetting,
        dialog: (
            <AccessSetting
                key={`${mountId ?? ""}/${dir}:${setting.opened}`}
                open={setting.open}
                appName={appName}
                folder={folder}
                current={level ?? "none"}
                canWrite={canEditMounts}
                onCancel={close}
                onSave={save}
            />
        ),
    }
}
