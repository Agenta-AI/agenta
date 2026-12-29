import {useState} from "react"

import {useDrillInUI, type WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import subagentViewsCatalog from "@agenta/i18n/catalogs/entityUi.subagentViews"
import {AutosizeTextarea, ItemHero, ItemHeroSkeleton} from "@agenta/ui/composed"
import {RobotIcon as Robot, TrashIcon as Trash} from "@agenta/ui/icons"
import {PaneBody, useIsPanePhone, type PaneAction} from "@agenta/ui/pane"
import {Field} from "@agenta/ui/ui"
import {
    useViewForm,
    useViewHeader,
    useViewTitle,
    type ConfigItemRef,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {ArrowSquareOut} from "@phosphor-icons/react"

import {toolReferenceSlug} from "../itemDescriptors"
import {ResolvedSubagents, type SubagentFacts} from "../ResolvedSubagents"
import {SubagentDetailParts} from "../SubagentDetailParts"
import {SubagentMark} from "../SubagentMark"
import {
    findSubagentIndex,
    setSubagentDescription,
    toolsOf,
    uniqueSlugRef,
} from "../subagentReference"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useSubagentRemoval} from "../useSubagentRemoval"

import {ReadOnlyAgentBanner} from "./ReadOnlyAgentBanner"
import {RemovedItemState} from "./RemovedItemState"
import type {SubagentViewParams} from "./subagentView"

const DESCRIPTION_ID = "agent-subagent-description"

/**
 * Edits a copy of the subagent's description. Save applies it to the agent configuration;
 * auto-save then saves the version. Cancel drops the copy. The subagent is found by its key in the
 * list as it is now, so a builder save that changes the list never puts another one here.
 */
const SubagentViewBody = ({params, target, nav}: ViewProps<SubagentViewParams>) => {
    const t = useT(subagentViewsCatalog, configItemsCatalog)
    const {workflowReference: bridge} = useDrillInUI()
    const revisionId = target.kind === "agent_draft" ? target.revisionId : ""
    const {agent, readOnly, save} = useAgentConfigWriter(revisionId)
    const removeSubagent = useSubagentRemoval(revisionId)
    const tools = toolsOf(agent)
    // By its slug when unique: a write elsewhere can drop the copied `name` that keyed it.
    const [itemRef] = useState<ConfigItemRef>(() => {
        const opened = findSubagentIndex(tools, params.item)
        return (opened < 0 ? null : uniqueSlugRef(tools[opened], tools)) ?? params.item
    })
    const index = findSubagentIndex(tools, itemRef)
    const entry = index < 0 ? null : (tools[index] as Record<string, unknown>)
    // The text the view opened with. A builder save meanwhile does not reset the person's edits.
    const [original] = useState(() =>
        typeof entry?.description === "string" ? entry.description : "",
    )
    const [draft, setDraft] = useState(original)
    useViewForm({
        dirty: entry !== null && draft !== original,
        blocked: null,
        actionRow: entry === null || readOnly ? false : undefined,
        save: async () =>
            save((current) => ({
                ...current,
                tools: setSubagentDescription(toolsOf(current), itemRef, draft),
            })),
    })

    if (!entry) return <RemovedSubagentView name={slugOf(params.item)} onBack={nav.cancel} />

    const slug = toolReferenceSlug(entry) ?? ""
    return (
        <ResolvedSubagents bridge={bridge} tools={tools}>
            {(factsOf) => {
                const facts = factsOf(entry)
                const header = {
                    // The saved name would show first, then change.
                    name: facts.nameLoading ? null : facts.name,
                    onRemove: readOnly
                        ? undefined
                        : () => {
                              removeSubagent({kind: "entry", tool: entry}, facts.label)
                              // The form belongs to the subagent that is gone.
                              nav.cancel()
                          },
                }
                return (
                    <>
                        {bridge ? (
                            <LinkedHeader bridge={bridge} slug={slug} {...header} />
                        ) : (
                            <Header {...header} />
                        )}
                        <PaneBody>
                            <Hero facts={facts} />
                            {readOnly ? <ReadOnlyAgentBanner /> : null}
                            <Field
                                label={t("entityUi.subagentViews.description")}
                                tooltip={t("entityUi.subagentViews.descriptionHint")}
                                htmlFor={DESCRIPTION_ID}
                            >
                                <AutosizeTextarea
                                    id={DESCRIPTION_ID}
                                    autoSize={{minRows: 2}}
                                    className="leading-4.5"
                                    value={draft}
                                    disabled={readOnly}
                                    onChange={(event) => setDraft(event.target.value)}
                                />
                            </Field>
                            {bridge ? <SubagentDetailParts bridge={bridge} slug={slug} /> : null}
                        </PaneBody>
                    </>
                )
            }}
        </ResolvedSubagents>
    )
}

const slugOf = (item: ConfigItemRef): string => item.key.replace(/^@slug:/, "")

const RemovedSubagentView = ({name, onBack}: {name: string; onBack: () => void}) => {
    const t = useT(subagentViewsCatalog)
    useViewTitle(name)
    return (
        <RemovedItemState
            icon={<Robot />}
            message={t("entityUi.subagentViews.removedState")}
            onBack={onBack}
        />
    )
}

interface HeaderProps {
    /** Null while it loads. */
    name: string | null
    onRemove?: () => void
}

/** Split, so the bridge's hook is never called through an optional member. */
const LinkedHeader = ({
    bridge,
    slug,
    ...header
}: HeaderProps & {bridge: WorkflowReferenceBridge; slug: string}) => {
    const {detail} = bridge.useSubagentDetail(slug)
    const href = detail?.workflowId ? bridge.agentHref?.(detail.workflowId) : null
    return <Header {...header} href={href} />
}

/** The view's title, "Open agent" and the ··· menu. */
const Header = ({name, onRemove, href}: HeaderProps & {href?: string | null}) => {
    const t = useT(configItemsCatalog, integrationViewsCatalog)
    useViewTitle(name)
    const actions: PaneAction[] = href
        ? [
              {
                  key: "open",
                  label: t("entityUi.configItems.openAgent"),
                  icon: <ArrowSquareOut />,
                  display: "icon",
                  onSelect: () => window.open(href, "_blank", "noreferrer"),
              },
          ]
        : []
    useViewHeader({
        actions,
        menu: onRemove
            ? [
                  {
                      key: "remove",
                      label: t("entityUi.integrationViews.removeFromAgent"),
                      icon: <Trash />,
                      tone: "destructive",
                      onSelect: onRemove,
                  },
              ]
            : undefined,
    })
    return null
}

const Hero = ({facts}: {facts: SubagentFacts}) =>
    // The phone header has the name.
    useIsPanePhone() ? null : facts.nameLoading ? (
        <ItemHeroSkeleton meta={false} />
    ) : (
        <ItemHero mark={<SubagentMark icon={facts.icon} size={40} />} title={facts.label} />
    )

export default SubagentViewBody
