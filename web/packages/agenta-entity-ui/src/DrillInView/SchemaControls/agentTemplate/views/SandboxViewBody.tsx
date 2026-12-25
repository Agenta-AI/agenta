import {workflowMolecule} from "@agenta/entities/workflow"
import {useT, type CatalogKey} from "@agenta/i18n"
import advancedViewCatalog from "@agenta/i18n/catalogs/entityUi.advancedView"
import {RowBadgeView} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {Field, Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {savedSandboxKind, useSandboxChoice} from "../sandboxChoice"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {AdvancedViewParams} from "./advancedViews"
import {PartHero} from "./PartHero"

/** What each sandbox is, under its name in the list. */
const SANDBOX_HELP: Partial<Record<string, CatalogKey<typeof advancedViewCatalog>>> = {
    local: "entityUi.advancedView.sandboxLocalHelp",
    daytona: "entityUi.advancedView.sandboxDaytonaHelp",
}

const SandboxViewBody = ({target}: ViewProps<AdvancedViewParams>) => {
    const t = useT(advancedViewCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {shownSandboxKind, sandboxKind, sandboxOptions, label} = useSandboxChoice(
        writer.schema,
        writer.agent,
    )
    const saved = savedSandboxKind(
        useAtomValue(workflowMolecule.selectors.serverConfiguration(writer.revisionId)),
    )
    useViewTitle(t("entityUi.advancedView.sandbox"))
    const runsIn = t("entityUi.advancedView.runsIn")
    return (
        <PaneBody>
            <PartHero part="sandbox" />
            <Field
                label={
                    <span className="inline-flex items-center gap-1.5">
                        {runsIn}
                        {saved !== null && saved !== sandboxKind ? (
                            <RowBadgeView
                                badge={{
                                    kind: "status",
                                    tone: "info",
                                    label: t("entityUi.advancedView.edited"),
                                    tooltip: t("entityUi.advancedView.editedNotSaved"),
                                }}
                            />
                        ) : null}
                    </span>
                }
            >
                <SandboxSelect
                    label={runsIn}
                    text={label}
                    value={shownSandboxKind ?? ""}
                    options={sandboxOptions.map((option) => {
                        const help = SANDBOX_HELP[option.value]
                        return {...option, help: help && t(help)}
                    })}
                    disabled={writer.readOnly}
                    onChange={(kind) =>
                        writer.update((agent) => ({
                            ...agent,
                            sandbox: {
                                ...(agent.sandbox && typeof agent.sandbox === "object"
                                    ? agent.sandbox
                                    : {}),
                                kind,
                            },
                        }))
                    }
                />
            </Field>
        </PaneBody>
    )
}

const SandboxSelect = ({
    id,
    label,
    text,
    value,
    options,
    disabled,
    onChange,
}: {
    /** From the `Field` around it. */
    id?: string
    label: string
    /** The name of the value, also for one that cannot be picked. */
    text: string | undefined
    value: string
    options: readonly {value: string; label: string; help?: string}[]
    disabled: boolean
    onChange: (kind: string) => void
}) => (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} aria-label={label}>
            <SelectValue>{text}</SelectValue>
        </SelectTrigger>
        <SelectContent>
            {options.map((option) => (
                <SelectItem key={option.value} value={option.value} description={option.help}>
                    {option.label}
                </SelectItem>
            ))}
        </SelectContent>
    </Select>
)

export default SandboxViewBody
