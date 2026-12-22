import type {AgentTemplateExportMetadata} from "@agenta/entities/workflow"

const TEMPLATE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const TEMPLATE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/

export type MetadataProblem = "required" | "keyFormat" | "versionFormat"
export type MetadataProblems = Partial<Record<keyof AgentTemplateExportMetadata, MetadataProblem>>

/** The first problem of each metadata field, matching the server's rules. */
export const metadataProblems = (metadata: AgentTemplateExportMetadata): MetadataProblems => {
    const problems: MetadataProblems = {}
    for (const field of ["key", "name", "version", "description"] as const) {
        if (!metadata[field].trim()) problems[field] = "required"
    }
    if (!problems.key && !TEMPLATE_KEY_PATTERN.test(metadata.key)) problems.key = "keyFormat"
    if (!problems.version && !TEMPLATE_VERSION_PATTERN.test(metadata.version))
        problems.version = "versionFormat"
    return problems
}

/** The metadata as sent: every field trimmed. */
export const cleanMetadata = (
    metadata: AgentTemplateExportMetadata,
): AgentTemplateExportMetadata => ({
    key: metadata.key.trim(),
    name: metadata.name.trim(),
    version: metadata.version.trim(),
    description: metadata.description.trim(),
})
