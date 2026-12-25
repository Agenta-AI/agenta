/** The agent's "New skill" view: choose how, then write, upload or import; each skill joins the agent. */
import {useCallback, useState, type ReactNode} from "react"

import type {NewSkillBodyProps} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import skillsPageCatalog from "@agenta/i18n/catalogs/skills.page"
import {projectIdAtom} from "@agenta/shared/state"
import {buildSkillEmbedEntry} from "@agenta/skills"
import {Banner} from "@agenta/ui/composed"
import {PaneBody, UnsavedChangesDialog, usePaneFeatures, usePaneToast} from "@agenta/ui/pane"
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

export function AgentSkillCreateBody({
    onAdd,
    onFinish,
    onCancel,
    onCreateWithAi,
}: NewSkillBodyProps) {
    const t = useT(skillsAgentCatalog, skillsPageCatalog, skillsEditorCatalog)
    const toast = usePaneToast()
    const {createWithAi} = usePaneFeatures()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    /** What the person did while a written skill would be lost. */
    const [asking, setAsking] = useState<"back" | "cancel" | null>(null)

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
    useViewTitle(t("skills.agent.newSkill"))

    /** The part of the form that each step decides. The finish of a write leaves the view itself. */
    const forms: Record<typeof step, Pick<ViewForm, "blocked" | "save"> & Partial<ViewForm>> = {
        choose: {blocked: null, actionRow: false, save: async () => "stay"},
        write: {
            blocked: problem,
            saveLabel: t("skills.agent.createAndAdd"),
            saveErrorText: t("skills.editor.createFailed"),
            save: async () => ((await flow.create()) === "failed" ? false : "stay"),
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
        import: {
            blocked: github.picked.size ? null : t("skills.editor.chooseToImport"),
            saveWhenClean: true,
            // Nothing to import yet: the step has its own Find skills.
            actionRow:
                github.scan.kind === "found" && github.scan.found.candidates.length
                    ? undefined
                    : false,
            saveLabel: github.picked.size
                ? t("skills.editor.importSkills", {count: github.picked.size})
                : t("skills.editor.importNone"),
            save: async () => {
                await github.runImport()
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
    useViewStep(title ? {title, onBack: () => (flow.dirty ? setAsking("back") : reset())} : null)
    useViewForm({
        dirty: flow.dirty,
        leaveTitle: t("skills.page.discardTitle"),
        leaveDescription: t("skills.page.discardNewBody"),
        leaveCanSave: false,
        ...(flow.dirty ? {cancel: () => setAsking("cancel")} : {}),
        ...forms[step],
    })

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
                    />
                </PaneBody>
            )
            break
        case "import":
            body = (
                <PaneBody>
                    <SkillGithubImport flow={github} />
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
                              title: t("skills.page.discardTitle"),
                              description: t("skills.page.discardNewBody"),
                              offer: "discard-only",
                          }
                        : null
                }
                saving={false}
                onAnswer={(answer) => {
                    setAsking(null)
                    if (answer !== "discard") return
                    if (asking === "cancel") onCancel()
                    else reset()
                }}
            />
        </>
    )
}
