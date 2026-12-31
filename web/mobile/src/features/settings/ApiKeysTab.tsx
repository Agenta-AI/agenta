import {useState} from "react"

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
    const [revoking, setRevoking] = useState<ApiKeyRow | null>(null)
    // The project and role of the page where Create key was clicked, kept with the secret.
    const [createdKey, setCreatedKey] = useState<{
        secret: string
        project?: {name: string; role: string}
    } | null>(null)
    const [error, setError] = useState<string | null>(null)

    const keys = useApiKeys({
        workspaceId,
        canEdit,
        onCreated: (secret) => {
            setError(null)
            setCreatedKey({
                secret,
                project:
                    project?.project_name && project.user_role
                        ? {name: project.project_name, role: project.user_role}
                        : undefined,
            })
        },
        onWorkspacePending: () => setError(t("settings.apiKeysTab.workspacePending")),
        onError: (verb) =>
            setError(
                verb === "create"
                    ? t("settings.apiKeysTab.createError")
                    : t("settings.apiKeysTab.revokeError"),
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
                    setRevoking(row)
                }}
            />

            <RevokeKeyDialog
                body={
                    revoking
                        ? richText(t("settings.apiKeysTab.revokeBody", {prefix: revoking.prefix}), {
                              code: (text) => <code className="text-code-sm">{text}</code>,
                          })
                        : null
                }
                busy={keys.deleting}
                onCancel={() => setRevoking(null)}
                onConfirm={async () => {
                    if (revoking) await keys.remove(revoking)
                    setRevoking(null)
                }}
            />

            <KeyRevealDialog
                secret={createdKey?.secret ?? null}
                title={t("settings.apiKeysTab.revealTitle")}
                // Without the project's name and the reader's role, that line is left out.
                facts={[
                    ...(createdKey?.project
                        ? [
                              t("settings.apiKeysTab.revealActsAsYou", {
                                  project: createdKey.project.name,
                                  role: memberRoleLabel(createdKey.project.role, t),
                              }),
                          ]
                        : []),
                    t("settings.apiKeysTab.revealStopsIfYouLeave"),
                ]}
                onClose={() => setCreatedKey(null)}
            />
        </div>
    )
}
