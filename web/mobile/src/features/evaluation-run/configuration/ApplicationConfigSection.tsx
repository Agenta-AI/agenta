import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {ReferenceChip} from "@agenta/observability-ui/traceDrawer"
import {SkeletonBlock} from "@agenta/ui/ui"
import dynamic from "next/dynamic"

import {useRunReferenceLinks} from "../overview/useRunReferenceLinks"

import {ConfigJsonBlock} from "./ConfigJsonBlock"
import {ConfigRows, type ConfigRowData} from "./ConfigRows"
import {ConfigSection} from "./ConfigSection"
import type {ApplicationConfig} from "./useApplicationConfig"

// The prompt view carries the editors: it loads only with this section.
const RevisionConfigView = dynamic(
    () => import("@agenta/entity-ui/variant/config").then((m) => m.RevisionConfigView),
    {ssr: false, loading: () => <SkeletonBlock className="h-40 w-full rounded-md" />},
)

const MISSING = "—"

/**
 * The Application section: the app as one reference chip that also names the variant and its
 * version, as the trace drawer shows it (it links to the revision when the variants page is on),
 * and the prompt template the run used, read only, as a form, JSON
 * or YAML. A custom workflow without a schema shows its stored JSON.
 */
export const ApplicationConfigSection = ({
    application,
    idSuffix = "",
    diff,
}: {
    application: ApplicationConfig
    /** Compare mode: which fields differ from the base run's. */
    diff?: {app: boolean; variant: boolean}
    /** Keeps the section id unique when several runs show side by side. */
    idSuffix?: string
}) => {
    const t = useT(runConfigurationCatalog)
    const links = useRunReferenceLinks()
    const {appName, variantName, version, customWithoutSchema} = application
    const title = t("evaluations.runConfiguration.application")

    // The drawer's application chip: "app / variant" with the version tag.
    const chipLabel = [appName, variantName].filter(Boolean).join(" / ")

    if (application.appFailed && !appName) {
        return (
            <ConfigSection id={`config-application${idSuffix}`} title={title}>
                <p className="m-0 text-body text-muted-foreground">
                    {t("evaluations.runConfiguration.appUnavailable")}
                </p>
            </ConfigSection>
        )
    }

    const rows: ConfigRowData[] = [
        {
            key: "application",
            label: title,
            differs: diff ? diff.app || diff.variant : undefined,
            value: chipLabel ? (
                <ReferenceChip
                    kind="app"
                    label={chipLabel}
                    href={links.variant(application.applicationId, application.revisionId)}
                    identifiers={{
                        id: application.applicationId,
                        version,
                        revisionId: application.revisionId,
                    }}
                />
            ) : (
                MISSING
            ),
        },
        {
            key: "type",
            label: t("evaluations.runConfiguration.type"),
            value: customWithoutSchema ? (
                <span className="flex flex-col gap-0.5">
                    {t("evaluations.runConfiguration.customWorkflow")}
                    <span className="text-muted-foreground">
                        {t("evaluations.runConfiguration.noSchemaNote")}
                    </span>
                </span>
            ) : (
                t("evaluations.runConfiguration.workflow")
            ),
        },
    ]

    return (
        <ConfigSection id={`config-application${idSuffix}`} title={title}>
            <ConfigRows rows={rows} />
            {application.configFailed ? (
                <p className="m-0 text-body text-muted-foreground">
                    {t("evaluations.runConfiguration.configUnavailable")}
                </p>
            ) : customWithoutSchema ? (
                <ConfigJsonBlock value={application.snapshot} />
            ) : (
                <section
                    aria-label={t("evaluations.runConfiguration.promptTemplate")}
                    className="flex min-w-0 flex-col gap-2"
                >
                    <RevisionConfigView revisionId={application.revisionId} kind="variant" />
                </section>
            )}
        </ConfigSection>
    )
}
