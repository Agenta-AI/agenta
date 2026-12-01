import type {ReactNode} from "react"

import type {WorkflowRevisionSelectionResult} from "@agenta/entity-ui/selection"
import {useT} from "@agenta/i18n"
import evaluatorCatalog from "@agenta/i18n/catalogs/playground.evaluator"
import {AppPicker, RunOnSelector, type RunOnMode} from "@agenta/playground-ui/panels/evaluator"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {X} from "@phosphor-icons/react"

import {NavDrawer} from "../nav/NavDrawer"

/**
 * The evaluator playground's top bar: the evaluator's name, what it runs on, and in app mode the
 * app it runs on, with a button that disconnects it. No run controls when `runOn` is null: the
 * evaluator runs outside Agenta.
 */
export const EvaluatorPlaygroundHeader = ({
    workspaceId,
    projectId,
    evaluatorName,
    typeTag,
    runOn,
    appLabel,
    onRunOnChange,
    onConnectApp,
    onDisconnectApp,
}: {
    workspaceId: string
    projectId: string
    evaluatorName: string | null
    /** The evaluator's template ("LLM-as-a-judge"), after the title. */
    typeTag?: ReactNode
    runOn: RunOnMode | null
    /** The connected app's name, or null. */
    appLabel: string | null
    onRunOnChange: (mode: RunOnMode) => void
    onConnectApp: (app: WorkflowRevisionSelectionResult) => void
    onDisconnectApp: () => void
}) => {
    const t = useT(evaluatorCatalog)
    return (
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-2">
            <NavDrawer workspaceId={workspaceId} projectId={projectId} />
            <h1 className="m-0 min-w-0 truncate text-title text-foreground">
                {evaluatorName ?? t("playground.evaluator.evaluator")}
            </h1>
            <span className="shrink-0 text-title font-normal text-muted-foreground">
                Playground
            </span>
            {typeTag}
            {runOn === null ? null : (
                <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
                    <RunOnSelector mode={runOn} onPick={onRunOnChange} />
                    {runOn === "app" ? (
                        <AppPicker selectedLabel={appLabel} onSelect={onConnectApp} />
                    ) : null}
                    {runOn === "app" && appLabel !== null ? (
                        <SimpleTooltip
                            title={t("playground.evaluator.disconnectApp")}
                            side="bottom"
                        >
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("playground.evaluator.disconnectApp")}
                                onClick={onDisconnectApp}
                            >
                                <X aria-hidden />
                            </Button>
                        </SimpleTooltip>
                    ) : null}
                </div>
            )}
        </header>
    )
}
