import {useState} from "react"

import {useT} from "@agenta/i18n"
import createProjectCatalog from "@agenta/i18n/catalogs/shell.createProject"
import {extractApiErrorMessage} from "@agenta/shared/utils"
import {useMutation, useQueryClient} from "@tanstack/react-query"
import {useRouter} from "next/router"

import {readLimitRefusal} from "../limits/limitRefusal"
import {LimitRefusalNotice} from "../limits/LimitRefusalNotice"
import {ProjectLimitNotice} from "../limits/ProjectLimitNotice"
import {useLimitRefusal} from "../limits/useLimitRefusal"
import {CreateProjectSheet} from "../nav/CreateProjectSheet"
import {useOrganizationProjects} from "../nav/useOrganizationProjects"
import {isAtLimit} from "../settings/licenseApi"
import {switchSettingsContext} from "../settings/switchContext"
import {invalidateLicenseUsage, useLicenseUsage} from "../settings/useLicenseUsage"

import type {SidebarPlace} from "./place"

/** Makes a project and moves to it. The plan's limit shows before a name is typed. */
export const CreateProjectDialog = ({
    place: {workspaceId, projectId},
    open,
    onOpenChange,
}: {
    place: SidebarPlace
    open: boolean
    onOpenChange: (open: boolean) => void
}) => {
    const t = useT(createProjectCatalog)
    const router = useRouter()
    const queryClient = useQueryClient()
    const {query} = useOrganizationProjects(workspaceId, projectId)
    const [error, setError] = useState<string | null>(null)
    const usage = useLicenseUsage(projectId, open)
    const atLimit = isAtLimit(usage.data?.projects)
    const {refusal, refuse, clear} = useLimitRefusal(usage, usage.data?.projects)
    const create = useMutation({
        mutationFn: async (name: string) => {
            const {createProject} = await import("@agenta/entities/project")
            return createProject({name: name.trim()}, workspaceId)
        },
        onSuccess: async (created) => {
            onOpenChange(false)
            void invalidateLicenseUsage(queryClient)
            // The page it moves to reads the same list for its title.
            await query.refetch()
            switchSettingsContext(router, {
                workspaceId: created.organization_id ?? created.workspace_id ?? workspaceId,
                projectId: created.project_id,
            })
        },
        onError: (failure) => {
            const limit = readLimitRefusal(failure)
            if (limit) refuse(limit)
            else setError(extractApiErrorMessage(failure) || t("shell.createProject.failed"))
        },
    })
    const reset = () => {
        setError(null)
        clear()
    }

    return (
        <CreateProjectSheet
            open={open}
            onOpenChange={(next) => {
                reset()
                onOpenChange(next)
            }}
            onSubmit={(name) => {
                reset()
                create.mutate(name)
            }}
            isPending={create.isPending}
            submitDisabled={atLimit || Boolean(refusal)}
            notice={
                atLimit && usage.data?.projects ? (
                    <ProjectLimitNotice usage={usage.data.projects} projectId={projectId} />
                ) : refusal ? (
                    <LimitRefusalNotice
                        refusal={refusal}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        onNavigate={() => onOpenChange(false)}
                    />
                ) : null
            }
            error={error}
        />
    )
}
