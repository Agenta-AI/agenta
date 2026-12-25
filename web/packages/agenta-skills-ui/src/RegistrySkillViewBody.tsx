/**
 * The skill view of a registry skill. The agent's skill view renders it for an `@ag.embed` entry,
 * through the skills bridge. Save commits a new revision in the registry, with the revision the
 * edit started from as its base; the agent configuration does not change.
 */
import {useMemo, useRef, useState} from "react"

import type {RegistrySkillParams} from "@agenta/editor/drill-in"
import {
    hasBadFilePath,
    SkillFieldsSkeleton,
    SkillViewSkeleton,
    useSkillLoadingHeader,
    type SkippedFile,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {
    archiveSkill,
    commitSkillRevision,
    fetchBuiltinSkill,
    fetchSkillRevisions,
    querySkillReferencedBy,
    skillContentSchema,
    unarchiveSkill,
} from "@agenta/skills"
import {invalidateSkillsListCache} from "@agenta/skills/state"
import {Banner, RowBadgeView, type RowBadge} from "@agenta/ui/composed"
import {
    PaneBody,
    useIsPanePhone,
    usePaneToast,
    type PaneAction,
    type PaneMenuItem,
} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {
    useViewForm,
    useViewHeader,
    useViewTitle,
    type ViewForm,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {ArchiveIcon, ArrowCounterClockwiseIcon} from "@phosphor-icons/react"
import {useQuery} from "@tanstack/react-query"
import {useAtomValue} from "jotai"

import {ArchiveSkillDialog} from "./ArchiveSkillDialog"
import {builtinSkillQueryKey, skillRevisionsQueryKey, skillUsageQueryKey} from "./queryKeys"
import {isRevisionConflict, refusalOf} from "./refusal"
import {
    fromSkillDraft,
    rebaseSkillDraft,
    toRegistryDraft,
    toSkillDraft,
    type SkillDraft,
} from "./skillDraft"
import {SkillHero} from "./SkillHero"
import {SkillPaneEditor} from "./SkillPaneEditor"
import {skillTitle} from "./skillTitle"
import {SkillUploadStep} from "./SkillUploadStep"
import {SkillUsedBy} from "./SkillUsedBy"
import type {SkillListItem} from "./types"
import {useRegistrySkill} from "./useRegistrySkill"
import {useSkillMenu} from "./useSkillMenu"
import {useSkillPaste} from "./useSkillPaste"
import {useSkillProblem} from "./useSkillProblem"
import {useSkippedFilesText} from "./useSkippedFilesText"

const NO_HEADER = {}
const NOTHING_TO_SAVE: ViewForm = {
    dirty: false,
    blocked: null,
    actionRow: false,
    save: async () => false,
}

const RegistrySkillViewBody = ({params, nav, readOnly}: ViewProps<RegistrySkillParams>) => {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const {item, query} = useRegistrySkill(params.slug)
    useViewTitle(item ? skillTitle(item) : params.slug)
    if (!item)
        return query.isPending && !firstReadFailed(query) ? (
            <SkillViewSkeleton meta />
        ) : (
            <LoadFailed busy={query.isFetching} onRetry={() => void query.refetch()} />
        )
    const shared = {skill: item, projectId, readOnly: Boolean(readOnly)}
    return item.origin === "builtin" ? (
        <BuiltinSkill key={item.id} {...shared} />
    ) : (
        <ProjectSkill key={item.id} {...shared} nav={nav} />
    )
}

function LoadFailed({busy, onRetry}: {busy: boolean; onRetry: () => void}) {
    const t = useT(skillsEditorCatalog, commonCatalog)
    useViewHeader(NO_HEADER)
    useViewForm(NOTHING_TO_SAVE)
    return (
        <PaneBody>
            <Banner
                tone="destructive"
                actions={[{label: t("common.retry"), onSelect: onRetry, busy}]}
            >
                {t("skills.editor.loadFailed")}
            </Banner>
        </PaneBody>
    )
}

/** The name is known and the text still loads. */
function LoadingText({title}: {title: string}) {
    const phone = useIsPanePhone()
    useSkillLoadingHeader()
    return (
        <PaneBody>
            {phone ? null : (
                <SkillHero name={title} meta={<SkeletonBlock className="my-0.5 h-3 w-28" />} />
            )}
            <SkillFieldsSkeleton />
        </PaneBody>
    )
}

/** The revision that the edit started from. */
interface SkillBase {
    id: string
    draft: SkillDraft
}

interface BodyProps {
    skill: SkillListItem
    projectId: string
    /** The host gives no edit: a phone, or a viewer. */
    readOnly: boolean
}

/** A skill that Agenta ships: its text comes from the static catalogue, by its reserved slug. */
function BuiltinSkill({skill, projectId}: BodyProps) {
    const t = useT(skillsEditorCatalog)
    const phone = useIsPanePhone()
    const slug = skill.workflowSlug ?? skill.slug
    const query = useQuery({
        queryKey: builtinSkillQueryKey(projectId, slug),
        queryFn: () => fetchBuiltinSkill({projectId, slug}),
        enabled: Boolean(projectId),
        staleTime: Infinity,
    })
    useViewForm(NOTHING_TO_SAVE)
    if (firstReadFailed(query))
        return <LoadFailed busy={query.isFetching} onRetry={() => void query.refetch()} />
    if (!query.data) return <LoadingText title={skillTitle(skill)} />
    return (
        <SkillPaneEditor
            draft={toSkillDraft({description: skill.description, ...query.data})}
            onChange={() => undefined}
            readOnly
            hasFiles={false}
            notices={<Banner tone="neutral">{t("skills.editor.builtinReadOnly")}</Banner>}
            hero={phone ? null : <SkillHero name={skillTitle(skill)} />}
        />
    )
}

function ProjectSkill({
    skill,
    projectId,
    readOnly: hostReadOnly,
    nav,
}: BodyProps & Pick<ViewProps<RegistrySkillParams>, "nav">) {
    const revisions = useQuery({
        queryKey: skillRevisionsQueryKey(projectId, skill.id),
        queryFn: () => fetchSkillRevisions({projectId, workflowId: skill.id}),
        enabled: Boolean(projectId),
        staleTime: 15_000,
    })
    const head = revisions.data?.[0]
    // The draft starts from the head once: a background refetch must not move the base of the save.
    const [base, setBase] = useState<SkillBase | null>(null)
    if (head && !base) setBase({id: head.id, draft: toRegistryDraft(head.skill)})
    const refetchBase = async (): Promise<SkillBase | null> => {
        const latest = (await revisions.refetch()).data?.[0]
        if (!latest) return null
        const next = {id: latest.id, draft: toRegistryDraft(latest.skill)}
        setBase(next)
        return next
    }

    if (base)
        return (
            <ProjectSkillEditor
                skill={skill}
                projectId={projectId}
                base={base}
                refetchBase={refetchBase}
                hostReadOnly={hostReadOnly}
                nav={nav}
            />
        )
    return (revisions.isPending && !firstReadFailed(revisions)) || head ? (
        <LoadingText title={skillTitle(skill)} />
    ) : (
        <LoadFailed busy={revisions.isFetching} onRetry={() => void revisions.refetch()} />
    )
}

function ProjectSkillEditor({
    skill,
    projectId,
    base,
    refetchBase,
    hostReadOnly,
    nav,
}: {
    skill: SkillListItem
    projectId: string
    base: SkillBase
    /** Moves the base to the newest revision. */
    refetchBase: () => Promise<SkillBase | null>
    hostReadOnly: boolean
    nav: ViewProps<RegistrySkillParams>["nav"]
}) {
    const [draft, setDraft] = useState(base.draft)
    const [uploading, setUploading] = useState(false)
    const [skipped, setSkipped] = useState<SkippedFile[]>([])
    const dirty = JSON.stringify(draft) !== JSON.stringify(base.draft)
    if (uploading)
        return (
            <SkillUploadStep
                draft={draft}
                dirty={dirty}
                onClose={() => setUploading(false)}
                onApply={(next, left) => {
                    setDraft(next)
                    setSkipped(left)
                    setUploading(false)
                }}
            />
        )
    return (
        <ProjectSkillFields
            skill={skill}
            projectId={projectId}
            base={base}
            refetchBase={refetchBase}
            hostReadOnly={hostReadOnly}
            nav={nav}
            draft={draft}
            setDraft={setDraft}
            dirty={dirty}
            skipped={skipped}
            onUpload={() => setUploading(true)}
        />
    )
}

function ProjectSkillFields({
    skill,
    projectId,
    base,
    refetchBase,
    hostReadOnly,
    nav,
    draft,
    setDraft,
    dirty,
    skipped,
    onUpload,
}: {
    skill: SkillListItem
    projectId: string
    base: SkillBase
    /** Moves the base to the newest revision. */
    refetchBase: () => Promise<SkillBase | null>
    hostReadOnly: boolean
    nav: ViewProps<RegistrySkillParams>["nav"]
    draft: SkillDraft
    setDraft: (next: SkillDraft) => void
    dirty: boolean
    skipped: SkippedFile[]
    onUpload: () => void
}) {
    const t = useT(skillsEditorCatalog, commonCatalog)
    const toast = usePaneToast()
    const phone = useIsPanePhone()
    const skippedText = useSkippedFilesText()
    const archived = Boolean(skill.archived)
    const readOnly = hostReadOnly || archived
    // Read only shows the saved skill, never a draft typed before the view turned read only.
    const shown = readOnly ? base.draft : draft
    const problem = useSkillProblem(draft)
    const [refused, setRefused] = useState<string | null>(null)
    const [archiveOpen, setArchiveOpen] = useState(false)
    const [restoring, setRestoring] = useState(false)

    const usage = useQuery({
        queryKey: skillUsageQueryKey(projectId, skill.id),
        queryFn: () => querySkillReferencedBy({projectId, workflowId: skill.id}),
        enabled: Boolean(projectId),
        staleTime: 15_000,
    })
    const agents = useMemo(
        () =>
            (usage.data?.referenced_by ?? []).map((entry) => ({
                id: entry.agent_workflow_id ?? entry.agent_slug ?? "",
                name: entry.agent_name ?? entry.agent_slug ?? "",
            })),
        [usage.data],
    )

    useViewForm({
        dirty: !readOnly && dirty,
        blocked: problem,
        actionRow: readOnly ? false : undefined,
        leaveDescription: t("skills.editor.leaveRegistry"),
        saveErrorText: t("skills.editor.saveFailed"),
        save: async () => {
            const parsed = skillContentSchema.safeParse(fromSkillDraft(draft))
            if (!parsed.success) return false
            setRefused(null)
            try {
                await commitSkillRevision({
                    projectId,
                    workflowId: skill.id,
                    skill: parsed.data,
                    // A commit landed meanwhile conflicts instead of silently overwriting it.
                    baseRevisionId: base.id,
                })
            } catch (error) {
                if (isRevisionConflict(error)) {
                    // Retry then saves these edits on top of what the other person saved.
                    const next = await refetchBase()
                    if (next) setDraft(rebaseSkillDraft(base.draft, draft, next.draft))
                    return false
                }
                const reason = refusalOf(error)
                setRefused(reason)
                return reason ? "stay" : false
            }
            invalidateSkillsListCache()
            // The next open loads the new head.
            void getHostQueryClient().invalidateQueries({
                queryKey: skillRevisionsQueryKey(projectId, skill.id),
            })
            return true
        },
    })
    useSkillPaste(draft, setDraft, !readOnly)

    const archive = async () => {
        await archiveSkill({projectId, workflowId: skill.id})
        invalidateSkillsListCache()
        nav.cancel()
    }
    const restore = async () => {
        setRestoring(true)
        try {
            await unarchiveSkill({projectId, workflowId: skill.id})
        } catch {
            setRestoring(false)
            toast.show({
                kind: "error",
                text: t("skills.editor.restoreFailed"),
                action: {label: t("common.retry"), onSelect: () => void latestRestore.current()},
            })
            return
        }
        invalidateSkillsListCache()
        toast.show({kind: "success", text: t("skills.editor.restored")})
        nav.cancel()
    }
    const latestRestore = useRef(restore)
    latestRestore.current = restore

    const menu: PaneMenuItem[] = useSkillMenu(
        fromSkillDraft(shown),
        readOnly ? undefined : onUpload,
    )
    const archiveItem: PaneMenuItem = {
        key: "archive",
        label: t("skills.editor.archive"),
        icon: <ArchiveIcon aria-hidden />,
        tone: "destructive",
        onSelect: () => setArchiveOpen(true),
    }
    const actions: PaneAction[] =
        archived && !hostReadOnly
            ? [
                  {
                      key: "restore",
                      label: t("skills.editor.restore"),
                      icon: <ArrowCounterClockwiseIcon aria-hidden />,
                      display: "button",
                      busy: restoring,
                      onSelect: () => void restore(),
                  },
              ]
            : []
    const archivedBadge: RowBadge = {
        kind: "status",
        tone: "destructive",
        label: t("skills.editor.archived"),
    }

    return (
        <>
            <SkillPaneEditor
                draft={shown}
                onChange={setDraft}
                readOnly={readOnly}
                showMissing={problem !== null}
                actions={actions}
                menu={readOnly ? menu : [...menu, archiveItem]}
                notices={
                    <>
                        {refused ? <Banner tone="destructive">{refused}</Banner> : null}
                        {!readOnly && hasBadFilePath(draft.files) ? (
                            <Banner tone="destructive">{t("skills.editor.badPath")}</Banner>
                        ) : null}
                        {skipped.length ? (
                            <Banner tone="warning">{skippedText(skipped)}</Banner>
                        ) : null}
                    </>
                }
                hero={
                    // A phone shows the skill to read only: its name is in the bar.
                    phone && readOnly ? null : (
                        <SkillHero
                            name={readOnly ? skillTitle(skill) : draft.name}
                            status={archived ? <RowBadgeView badge={archivedBadge} /> : undefined}
                            meta={
                                usage.isPending ? (
                                    <SkeletonBlock className="my-0.5 h-3 w-28" />
                                ) : agents.length ? (
                                    <SkillUsedBy agents={agents} />
                                ) : undefined
                            }
                            edit={
                                readOnly
                                    ? undefined
                                    : {
                                          onChange: (name) => setDraft({...draft, name}),
                                          showMissing: true,
                                      }
                            }
                        />
                    )
                }
            />
            <ArchiveSkillDialog
                open={archiveOpen}
                onOpenChange={setArchiveOpen}
                name={skillTitle(skill)}
                usedBy={agents.length}
                onArchive={archive}
            />
        </>
    )
}

export default RegistrySkillViewBody
