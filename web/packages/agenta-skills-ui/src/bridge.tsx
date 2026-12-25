/** The drill-in `skills` bridge implementation each host feeds its DrillInUIProvider. */
import {useMemo} from "react"

import type {SkillsBridge} from "@agenta/editor/drill-in"
import {skillsListDataAtom, skillsResolveDataAtom} from "@agenta/skills/state"
import {useAtomValue} from "jotai"

import {AddSkillsBody} from "./AddSkillsBody"
import {AgentOnlySkillBody} from "./AgentOnlySkillBody"
import {AgentSkillCreateBody} from "./AgentSkillCreateBody"
import {RegistrySkillBody} from "./RegistrySkillBody"

/** Registry head versions by workflow slug — feeds the config rows' "vN available" nudge. */
function useHeadVersions(): Record<string, string> {
    const skills = useAtomValue(skillsListDataAtom)
    return useMemo(() => {
        const heads: Record<string, string> = {}
        for (const item of skills) {
            if (item.workflow_slug && item.version) {
                heads[item.workflow_slug] = item.version.replace(/^v/, "")
            }
        }
        return heads
    }, [skills])
}

/** Workflow slugs of archived registry skills — the config rows mark them as archived. */
function useArchivedSlugs(): ReadonlySet<string> {
    const registry = useAtomValue(skillsResolveDataAtom)
    return useMemo(
        () =>
            new Set(
                registry
                    .filter((entry) => entry.archived && entry.workflow_slug)
                    .map((entry) => entry.workflow_slug as string),
            ),
        [registry],
    )
}

export function useSkillsBridge(): SkillsBridge {
    return useMemo(
        () => ({
            enabled: true,
            AddSkillsBody,
            NewSkillBody: AgentSkillCreateBody,
            AgentOnlySkillBody,
            RegistrySkillBody,
            useHeadVersions,
            useArchivedSlugs,
        }),
        [],
    )
}
