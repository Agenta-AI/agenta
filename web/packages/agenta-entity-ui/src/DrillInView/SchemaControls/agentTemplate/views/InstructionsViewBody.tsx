import {useState} from "react"

import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import instructionsViewCatalog from "@agenta/i18n/catalogs/entityUi.instructionsView"
import {useViewForm, useViewHeaderSlot, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {createPortal} from "react-dom"

import {MarkdownBodySkeleton, MarkdownToolbarSkeleton} from "../../DrawerSkeletons"
import {MarkdownEditor} from "../../MarkdownEditor"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {InstructionsViewParams} from "./instructionsView"

const instructionsOf = (agent: Record<string, unknown>): Record<string, unknown> =>
    agent.instructions && typeof agent.instructions === "object"
        ? (agent.instructions as Record<string, unknown>)
        : {}

/**
 * Edits a copy of AGENTS.md. Save applies it to the agent configuration; auto-save then saves the
 * version. Cancel drops the copy.
 */
const InstructionsViewBody = ({target}: ViewProps<InstructionsViewParams>) => {
    const t = useT(instructionsViewCatalog, configItemsCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    // The text the view opened with. A builder save meanwhile does not reset the person's edits.
    const [original] = useState(
        () => (instructionsOf(writer.agent).agents_md as string | null | undefined) ?? "",
    )
    const [draft, setDraft] = useState(original)
    const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
    // Read only (a Viewer, or a phone) shows the text with no editor toolbar.
    const showToolbar = !writer.readOnly
    const headerSlot = useViewHeaderSlot()
    useViewTitle(t("entityUi.instructionsView.title"))
    useViewForm({
        dirty: draft !== original,
        valid: !writer.readOnly,
        leaveDescription: t("entityUi.configItems.saveOrDiscardDraft"),
        save: async () => {
            writer.update((agent) => ({
                ...agent,
                instructions: {...instructionsOf(agent), agents_md: draft},
            }))
            return true
        },
    })
    // The tools: on the header's line where the chrome has a slot, else a band under it.
    const tools = (
        <>
            <div className="relative min-w-0 flex-1">
                <div ref={setToolbarHost} className="peer min-w-0" />
                {/* The tools' shape holds the place until the editor puts them in. */}
                <MarkdownToolbarSkeleton
                    className={`absolute inset-y-0 hidden peer-empty:flex ${headerSlot ? "right-0" : "left-0"}`}
                />
            </div>
        </>
    )
    // Edge to edge (F01 f3), with no frame around the text. `md-prose-panel` sets the panel text
    // scale (editor-theme.css).
    return (
        <div className="md-prose-panel flex min-h-0 flex-1 flex-col">
            {!showToolbar ? null : headerSlot ? (
                createPortal(tools, headerSlot)
            ) : (
                // Tone alone sets the band apart (SURF-01); the left edge and the text sit at 16px.
                <div className="flex shrink-0 items-center gap-1 bg-muted py-1.5 pl-4 pr-2">
                    {tools}
                </div>
            )}
            <MarkdownEditor
                value={draft}
                onChange={setDraft}
                disabled={writer.readOnly}
                autoFocus={!writer.readOnly}
                showToolbar={showToolbar}
                toolbarContainer={showToolbar ? toolbarHost : undefined}
                toolbarWrap={!headerSlot}
                // The rendered view only: no switch to the Markdown source.
                view="rendered"
                hideHeader
                bordered={false}
                grow
                loadingSkeleton={<MarkdownBodySkeleton />}
                placeholder={t("entityUi.instructionsView.placeholder")}
            />
        </div>
    )
}

export default InstructionsViewBody
