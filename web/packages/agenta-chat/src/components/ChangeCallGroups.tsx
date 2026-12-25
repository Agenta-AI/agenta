/**
 * The grouped change card (task 26.2): several change calls of one paused turn in one card. Each
 * call is one group "Saved together as v{base + 1}", because each call saves its own version (two
 * calls on one base can end in one save and one conflict). A group lists one row per change; a
 * row opens in place and shows the same detail as the single card. The other groups ("Needs you
 * first", "Applies at once") are section 46.
 */
import {useT} from "@agenta/i18n"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"

import {useChangeVersions} from "../hooks/useChangeVersions"
import type {ApprovalPreview} from "../skin/types"

import {AgentMark, useBaseWorkflowId} from "./changeParts"
import {
    APPROVAL_BODY_CLASS,
    ApprovalHeader,
    ChangeSummaryRow,
    groupChanges,
    RiskLine,
} from "./ChangeSections"

/** One call: its version line, the conflict state before a click, and its rows. */
const CallGroup = ({preview, showAgent}: {preview: ApprovalPreview; showAgent: boolean}) => {
    const t = useT(chatChangeCardStatesCatalog)
    const tChange = useT(chatChangeCardCatalog)
    const versions = useChangeVersions(preview.base)
    const {baseVersion, latestVersion} = versions
    const agentName = versions.agentName ?? preview.agentName
    const conflict =
        baseVersion !== undefined && latestVersion !== undefined && latestVersion > baseVersion
    const blocks = groupChanges(preview.changes ?? [])
    const label = [
        showAgent ? agentName : undefined,
        baseVersion !== undefined
            ? t("chat.changeCardStates.savedTogether", {version: baseVersion + 1})
            : undefined,
    ]
        .filter(Boolean)
        .join(" · ")
    return (
        <div className="flex min-w-0 flex-col" data-testid="change-call-group">
            {label ? (
                <span className="truncate px-2 pb-0.5 pt-1.5 text-meta text-muted-foreground">
                    {label}
                </span>
            ) : null}
            {conflict ? (
                <div className="px-2 py-1" data-testid="change-conflict">
                    <RiskLine>
                        {tChange("chat.changeCard.conflict", {
                            latest: latestVersion,
                            base: baseVersion,
                        })}
                    </RiskLine>
                </div>
            ) : null}
            {preview.proposedValues ? (
                <p
                    className="m-0 px-2 text-meta text-muted-foreground"
                    data-testid="change-proposed"
                >
                    {tChange("chat.changeCard.proposedValues")}
                </p>
            ) : null}
            {preview.cannotApply ? (
                <p
                    className="m-0 px-2 text-meta text-destructive"
                    data-testid="change-cannot-apply"
                >
                    {tChange("chat.changeCard.cannotApply")}
                </p>
            ) : null}
            {blocks.map((block, index) => (
                <ChangeSummaryRow key={`${block.path.join("›")}-${index}`} block={block} />
            ))}
        </div>
    )
}

/** The grouped card's header and groups; the footer (note and buttons) is the card's. */
export const ChangeCallGroups = ({previews}: {previews: ApprovalPreview[]}) => {
    const t = useT(chatChangeCardStatesCatalog)
    const tChange = useT(chatChangeCardCatalog)
    const count = previews.reduce(
        (sum, preview) => sum + groupChanges(preview.changes ?? []).length,
        0,
    )
    const agents = new Set(previews.map((preview) => preview.agentName))
    // One agent: its name from the first call's base revision, as each group reads its own.
    const oneBase = agents.size === 1 ? previews[0]?.base : undefined
    const {agentName} = useChangeVersions(oneBase)
    const workflowId = useBaseWorkflowId(oneBase)
    const agent = agents.size === 1 ? (agentName ?? [...agents][0]) : undefined
    const title = agent
        ? tChange("chat.changeCard.changesTo", {count, agent})
        : t("chat.changeCardStates.changesCount", {count})
    return (
        <div className="flex min-w-0 flex-col" data-testid="change-call-groups">
            <ApprovalHeader mark={<AgentMark workflowId={workflowId} />} title={title} />
            {/* Up to 64 changes per call: the groups scroll, the footer stays. */}
            <div className={APPROVAL_BODY_CLASS}>
                {previews.map((preview, index) => (
                    <CallGroup key={index} preview={preview} showAgent={!agent} />
                ))}
            </div>
        </div>
    )
}
