/** The head revisions of a skill; the registry row's Download reads the same cache. */
export const skillRevisionsQueryKey = (projectId: string, workflowId: string) =>
    ["skills", "revisions", projectId, workflowId] as const

/** The agents that use a skill. */
export const skillUsageQueryKey = (projectId: string, workflowId: string) =>
    ["skills", "usage", projectId, workflowId] as const

/** A built-in skill's content, by its reserved slug. */
export const builtinSkillQueryKey = (projectId: string, slug: string) =>
    ["skills", "builtin", projectId, slug] as const
