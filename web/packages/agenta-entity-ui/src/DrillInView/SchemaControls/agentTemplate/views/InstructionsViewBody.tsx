import {useState} from "react"

import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import instructionsViewCatalog from "@agenta/i18n/catalogs/entityUi.instructionsView"
import {PaneBody, PaneLoadView} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {MarkdownEditorSkeleton} from "../../DrawerSkeletons"
import {MarkdownEditor} from "../../MarkdownEditor"
import {asObj} from "../itemDescriptors"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {InstructionsViewParams} from "./instructionsView"

const textOf = (agent: Record<string, unknown>): string => {
    const text = asObj(agent.instructions)?.agents_md
    return typeof text === "string" ? text : ""
}

/** Edits a copy of AGENTS.md. Save writes it to the agent; auto-save then saves the version. */
const InstructionsViewBody = ({target}: ViewProps<InstructionsViewParams>) => {
    const t = useT(instructionsViewCatalog, configItemsCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    // The person's text and the text it started from. A builder save meanwhile does not reset it;
    // with no edits the view follows the configuration.
    const [edit, setEdit] = useState<{base: string; text: string} | null>(null)
    const current = textOf(writer.agent)
    const base = edit?.base ?? current
    const draft = edit?.text ?? current
    useViewTitle(t("entityUi.instructionsView.title"))
    useViewForm({
        dirty: draft !== base,
        blocked: null,
        actionRow: writer.readOnly ? false : undefined,
        leaveDescription: t("entityUi.configItems.saveOrDiscardDraft"),
        save: async () =>
            writer.update((agent) => ({
                ...agent,
                instructions: {...asObj(agent.instructions), agents_md: draft},
            })),
    })
    return (
        <PaneBody mode="fill">
            <PaneLoadView
                fill
                // An editor over a configuration that is not there would save an empty file.
                load={writer.loaded || edit ? {kind: "ready", value: draft} : {kind: "loading"}}
                label={t("entityUi.instructionsView.loading")}
                skeleton={<MarkdownEditorSkeleton />}
            >
                {(text) => (
                    // `md-prose-panel` sets the panel's text scale (editor-theme.css).
                    <div className="md-prose-panel flex min-h-0 flex-1 flex-col">
                        <MarkdownEditor
                            value={text}
                            onChange={(next) => setEdit({base, text: next})}
                            disabled={writer.readOnly}
                            autoFocus={!writer.readOnly}
                            view="rendered"
                            grow
                            loadingSkeleton={<MarkdownEditorSkeleton />}
                            placeholder={t("entityUi.instructionsView.placeholder")}
                        />
                    </div>
                )}
            </PaneLoadView>
        </PaneBody>
    )
}

export default InstructionsViewBody
