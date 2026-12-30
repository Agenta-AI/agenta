/** The agent's "New skill" view: choose how, then write, upload or import; each skill joins the agent. */
import {useCallback, useRef, useState, type ReactNode} from "react"

import type {NewSkillBodyProps} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import skillsPageCatalog from "@agenta/i18n/catalogs/skills.page"
import {projectIdAtom} from "@agenta/shared/state"
import {buildSkillEmbedEntry} from "@agenta/skills"
import {Banner} from "@agenta/ui/composed"
import {
    PaneBody,
    UnsavedChangesDialog,
    useIsPanePhone,
    usePaneFeatures,
    usePaneLayout,
    usePaneToast,
    type LeaveProblem,
} from "@agenta/ui/pane"
import {
    useViewForm,
    useViewStep,
    useViewTitle,
    ViewStep,
    type ViewForm,
} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {SkillCandidateList} from "./SkillCandidateList"
import {SkillCreateWays} from "./SkillCreateWays"
import {SkillGithubImport} from "./SkillGithubImport"
import {SkillHero} from "./SkillHero"
import {SkillPaneEditor} from "./SkillPaneEditor"
import {SkippedFilesBanner} from "./SkippedFilesBanner"
import {useGithubImport, type ImportedSkill} from "./useGithubImport"
import {useSkillCreateFlow, type CreatedSkill} from "./useSkillCreateFlow"
import {useSkillPaste} from "./useSkillPaste"
import {useSkillProblem} from "./useSkillProblem"

/** The `@ag.embed` entry of each new skill; a skill with no slug cannot be added. */
const toEntries = (skills: (CreatedSkill | ImportedSkill)[]): Record<string, unknown>[] =>
    skills.flatMap((skill) =>
        skill.workflowSlug
            ? [
                  buildSkillEmbedEntry({
                      slug: skill.workflowSlug,
                      workflowId: skill.workflowId,
                      name: skill.name ?? skill.workflowSlug,
                      description: skill.description,
                      mode: "latest",
                  }),
              ]
            : [],
    )

const CREATE_FAILED_TOAST = "skill-create-failed"

export function AgentSkillCreateBody({
    onAdd,
    onFinish,
    onCancel,
    onCreateWithAi,
}: NewSkillBodyProps) {
    const t = useT(skillsAgentCatalog, skillsPageCatalog, skillsEditorCatalog, commonCatalog)
    const toast = usePaneToast()
    const {createWithAi} = usePaneFeatures()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    /** What the person did while a written skill would be lost. */
    const [asking, setAsking] = useState<"back" | "cancel" | null>(null)
    const [saveFailed, setSaveFailed] = useState(false)
    const ask = (leave: "back" | "cancel") => {
        setSaveFailed(false)
        setAsking(leave)
    }
    const phone = useIsPanePhone()
    const layout = usePaneLayout()
    const small = phone || (layout.kind === "docked" && layout.size === "narrow")

    const flow = useSkillCreateFlow({
        projectId,
        onAdded: useCallback((skills: CreatedSkill[]) => onAdd(toEntries(skills)), [onAdd]),
        onCreated: useCallback(
            (skills: CreatedSkill[]) => {
                toast.show({
                    kind: "success",
                    text:
                        skills.length === 1
                            ? t("skills.editor.created")
                            : t("skills.editor.added", {count: skills.length}),
                })
                onFinish()
            },
            [onFinish, t, toast],
        ),
    })
    const github = useGithubImport({
        projectId,
        onImported: (skills, skipped) => {
            const done = t("skills.editor.imported", {count: skills.length})
            toast.show({
                kind: "success",
                text: skipped
                    ? `${done} ${t("skills.editor.skippedCount", {count: skipped})}`
                    : done,
            })
            onAdd(toEntries(skills))
            onFinish()
        },
    })
    const {step, reset, draft, setDraft} = flow
    const problem = useSkillProblem(draft, {isNew: true})
    useSkillPaste(draft, setDraft, step === "write" && !flow.busy)
    const createLabel = t(phone ? "skills.page.createSkill" : "skills.agent.createAndAdd")
    const hasCandidates = github.scan.kind === "found" && github.scan.found.candidates.length > 0
    useViewTitle(t("skills.agent.newSkill"))

    /** The part of the form that each step decides. */
    const forms: Record<typeof step, Pick<ViewForm, "blocked" | "save"> & Partial<ViewForm>> = {
        choose: {blocked: null, actionRow: false, save: async () => "stay"},
        write: {
            blocked: problem,
            saveLabel: createLabel,
            saveErrorText: t("skills.editor.createFailed"),
            save: async () => {
                const result = await flow.create()
                return result === "done" ? true : result === "failed" ? false : "stay"
            },
        },
        upload: {
            blocked: flow.picked.size ? null : t("skills.page.chooseToAdd"),
            saveWhenClean: true,
            saveLabel: flow.picked.size
                ? t("skills.agent.addSkills", {count: flow.picked.size})
                : t("skills.agent.addTitle"),
            save: async () => {
                await flow.importUploads()
                return "stay"
            },
        },
        import: hasCandidates
            ? {
                  blocked: github.picked.size ? null : t("skills.editor.chooseToImport"),
                  saveWhenClean: true,
                  saveLabel: github.picked.size
                      ? t("skills.editor.importSkills", {count: github.picked.size})
                      : t("skills.editor.importNone"),
                  save: async () => {
                      await github.runImport()
                      return "stay"
                  },
              }
            : {
                  blocked: null,
                  // A larger pane has Find skills under the field.
                  actionRow: small ? undefined : false,
                  saveWhenClean: github.url.trim() ? true : undefined,
                  busy: github.scan.kind === "scanning" ? true : undefined,
                  saveLabel: t("skills.editor.findSkills"),
                  // The search is no save: the field stays on while it runs.
                  save: async () => {
                      void github.find()
                      return "stay"
                  },
              },
    }
    const titles: Record<typeof step, string | null> = {
        choose: null,
        write: t("skills.agent.writeTitle"),
        upload: t("skills.agent.uploadTitle"),
        import: t("skills.agent.importTitle"),
    }
    const title = titles[step]
    useViewStep(title ? {title, onBack: () => (flow.dirty ? ask("back") : reset())} : null)
    useViewForm({
        dirty: flow.dirty,
        leaveDescription: t("skills.page.discardNewBody"),
        ...(flow.dirty ? {cancel: () => ask("cancel")} : {}),
        ...forms[step],
    })

    const leaveProblem = (): LeaveProblem | undefined => {
        if (flow.busy) return undefined
        if (saveFailed) return {kind: "save-failed", text: t("skills.editor.createFailed")}
        return problem ? {kind: "invalid", reason: problem} : undefined
    }
    const createAndLeave = async () => {
        const result = await flow.create()
        if (result === "failed") {
            setSaveFailed(true)
            toast.show({
                id: CREATE_FAILED_TOAST,
                kind: "error",
                text: t("skills.editor.createFailed"),
                action: {label: t("common.retry"), onSelect: () => void latestCreate.current()},
            })
        }
        // Done leaves by itself; else the form says what is wrong.
        else if (result === "invalid") setAsking(null)
    }

    const latestCreate = useRef(createAndLeave)
    latestCreate.current = createAndLeave

    const error = flow.error ? <Banner tone="destructive">{flow.error}</Banner> : null
    const skipped = <SkippedFilesBanner files={flow.skipped} />
    let body: ReactNode
    switch (step) {
        case "choose":
            body = (
                <PaneBody>
                    <SkillCreateWays
                        onCreateWithAi={createWithAi ? onCreateWithAi : undefined}
                        onWrite={() => flow.write()}
                        onUpload={(pending) => void flow.upload(pending)}
                        onImport={() => flow.setStep("import")}
                        read={flow.read}
                    />
                </PaneBody>
            )
            break
        case "write":
            body = (
                <SkillPaneEditor
                    draft={draft}
                    onChange={setDraft}
                    isNew
                    saving={flow.busy}
                    showMissing={flow.attempted}
                    notices={
                        <>
                            {error}
                            {skipped}
                        </>
                    }
                    hero={
                        <>
                            <SkillHero
                                name={draft.name}
                                edit={{
                                    onChange: (name) => setDraft({...draft, name}),
                                    disabled: flow.busy,
                                    autoFocus: !draft.name,
                                    showMissing: flow.attempted,
                                }}
                            />
                            {flow.duplicate ? (
                                <Banner tone="warning">
                                    {t("skills.page.duplicateNew", {
                                        name:
                                            flow.duplicate.skill_name ?? flow.duplicate.name ?? "",
                                    })}
                                </Banner>
                            ) : null}
                        </>
                    }
                />
            )
            break
        case "upload":
            body = (
                <PaneBody>
                    {error}
                    {skipped}
                    <SkillCandidateList
                        label={t("skills.editor.skillsInUpload")}
                        candidates={flow.uploadCandidates}
                        picked={flow.picked}
                        onPick={flow.setPicked}
                        disabledReason={flow.busy ? t("skills.editor.adding") : undefined}
                    />
                </PaneBody>
            )
            break
        case "import":
            body = (
                <PaneBody>
                    <SkillGithubImport flow={github} findInFooter={small} />
                </PaneBody>
            )
    }
    return (
        <>
            {/* Each step swaps in with the view motion; back to the choice comes from the left. */}
            <ViewStep
                step={step}
                index={step === "choose" ? 0 : 1}
                className="flex min-h-0 flex-1 flex-col"
            >
                {body}
            </ViewStep>
            {/* Asks before a step back or Cancel drops a skill that is not created yet. */}
            <UnsavedChangesDialog
                question={
                    asking
                        ? {
                              description: t("skills.page.discardNewBody"),
                              saveLabel: createLabel,
                              offer: "save",
                              problem: leaveProblem(),
                          }
                        : null
                }
                saving={flow.busy}
                onAnswer={(answer) => {
                    if (answer === "save") {
                        void createAndLeave()
                        return
                    }
                    setAsking(null)
                    if (answer === "keep") return
                    if (asking === "cancel") onCancel()
                    else reset()
                }}
            />
        </>
    )
}
