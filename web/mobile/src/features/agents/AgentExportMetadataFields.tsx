import type {AgentTemplateExportMetadata} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Field, Input, Textarea} from "@agenta/ui/ui"

import type {MetadataProblems} from "./agentExportMetadata"

/** The package's key, name, version and description, editable before export. */
export const AgentExportMetadataFields = ({
    metadata,
    problems,
    showProblems,
    onChange,
}: {
    metadata: AgentTemplateExportMetadata
    problems: MetadataProblems
    /** Problems show once the person tried to export, not while they type. */
    showProblems: boolean
    onChange: (next: AgentTemplateExportMetadata) => void
}) => {
    const t = useT(agentsExport)
    const invalid = (field: keyof AgentTemplateExportMetadata) =>
        showProblems && Boolean(problems[field])
    const errorOf = (field: keyof AgentTemplateExportMetadata) => {
        const problem = showProblems ? problems[field] : undefined
        if (problem === "required") return t("agents.export.fieldRequired")
        if (problem === "keyFormat") return t("agents.export.keyFormat")
        if (problem === "versionFormat") return t("agents.export.versionFormat")
        return undefined
    }
    const set = (field: keyof AgentTemplateExportMetadata) => (value: string) =>
        onChange({...metadata, [field]: value})

    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
                label={t("agents.export.name")}
                error={errorOf("name")}
                className="sm:col-span-2"
            >
                <Input
                    value={metadata.name}
                    maxLength={200}
                    aria-invalid={invalid("name")}
                    onChange={(event) => set("name")(event.target.value)}
                />
            </Field>
            <Field label={t("agents.export.key")} error={errorOf("key")}>
                <Input
                    value={metadata.key}
                    maxLength={64}
                    spellCheck={false}
                    autoCapitalize="none"
                    aria-invalid={invalid("key")}
                    className="font-mono"
                    onChange={(event) => set("key")(event.target.value)}
                />
            </Field>
            <Field label={t("agents.export.version")} error={errorOf("version")}>
                <Input
                    value={metadata.version}
                    maxLength={64}
                    spellCheck={false}
                    autoCapitalize="none"
                    aria-invalid={invalid("version")}
                    className="font-mono"
                    onChange={(event) => set("version")(event.target.value)}
                />
            </Field>
            <Field
                label={t("agents.export.description")}
                error={errorOf("description")}
                className="sm:col-span-2"
            >
                <Textarea
                    value={metadata.description}
                    maxLength={1000}
                    rows={2}
                    aria-invalid={invalid("description")}
                    onChange={(event) => set("description")(event.target.value)}
                />
            </Field>
        </div>
    )
}
