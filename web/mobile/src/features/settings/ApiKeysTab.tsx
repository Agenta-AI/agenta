import {useCallback, useState} from "react"

import {useProfile} from "@agenta/entities/profile"
import {richText, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import {useApiKeys, type ApiKeyRow} from "@agenta/settings"
import {ApiKeysPage} from "@agenta/settings-ui"

import {useCurrentProject} from "../context/useCurrentProject"
import {useProjectPermission} from "../context/useProjectPermission"

import {KeyRevealDialog} from "./KeyRevealDialog"
import {memberRoleLabel} from "./MemberRoleCell"
import {PersonalKeysNotice} from "./PersonalKeysNotice"
import {RevokeKeyDialog} from "./RevokeKeyDialog"
import type {SettingsTabProps} from "./settingsTabProps"

/**
 * The reader's personal API keys. Every default role may make one; the gate is the effective
 * `edit_api_keys` from the backend, so a custom role that leaves it out sees no buttons.
 */
export const ApiKeysTab = ({workspaceId, projectId}: SettingsTabProps) => {
    const t = useT(commonCatalog, settingsApiKeysTabCatalog, settingsMemberRolesCatalog)
    const canEdit = useProjectPermission(projectId, "edit_api_keys")
    const project = useCurrentProject(workspaceId, projectId)
    const {user} = useProfile()
    const [pendingRevoke, setPendingRevoke] = useState<{
        row: ApiKeyRow
        resolve: (ok: boolean) => void
    } | null>(null)
    const [createdKey, setCreatedKey] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    const confirmDelete = useCallback(
        (row: ApiKeyRow) => new Promise<boolean>((resolve) => setPendingRevoke({row, resolve})),
        [],
    )
    const answerRevoke = useCallback(
        (ok: boolean) => {
            pendingRevoke?.resolve(ok)
            setPendingRevoke(null)
        },
        [pendingRevoke],
    )

    const keys = useApiKeys({
        workspaceId,
        canView: true,
        canEdit,
        confirmDelete,
        onCreated: (secret) => {
            setError(null)
            setCreatedKey(secret)
        },
        onWorkspacePending: () => setError(t("settings.apiKeysTab.workspacePending")),
        onError: (verb) =>
            setError(
                verb === "create"
                    ? t("settings.apiKeysTab.createError")
                    : t("settings.apiKeysTab.deleteError"),
            ),
    })

    return (
        <div className="flex flex-col gap-2">
            {error ? (
                <p role="alert" className="text-destructive m-0 text-meta">
                    {error}
                </p>
            ) : null}
            <ApiKeysPage
                rows={keys.keys}
                listing={keys.listing}
                failed={keys.failed}
                onRetry={keys.retry}
                creating={keys.creating}
                canEdit={canEdit}
                notice={<PersonalKeysNotice projectId={projectId} me={user ?? null} />}
                onCreate={() => {
                    setError(null)
                    void keys.create()
                }}
                onDelete={(row) => {
                    setError(null)
                    void keys.remove(row)
                }}
            />

            <RevokeKeyDialog
                body={
                    pendingRevoke
                        ? richText(
                              t("settings.apiKeysTab.revokeBody", {
                                  prefix: pendingRevoke.row.prefix,
                              }),
                              {code: (text) => <code className="text-code-sm">{text}</code>},
                          )
                        : null
                }
                busy={keys.deleting}
                onAnswer={answerRevoke}
            />

            <KeyRevealDialog
                secret={createdKey}
                title={t("settings.apiKeysTab.revealTitle")}
                facts={[
                    t("settings.apiKeysTab.revealActsAsYou", {
                        project: project?.project_name ?? "",
                        role: memberRoleLabel(project?.user_role ?? "", t),
                    }),
                    t("settings.apiKeysTab.revealStopsIfYouLeave"),
                ]}
                onClose={() => setCreatedKey(null)}
            />
        </div>
    )
}
