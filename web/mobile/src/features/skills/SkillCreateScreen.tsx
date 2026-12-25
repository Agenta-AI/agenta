import {useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import skillsPageCatalog from "@agenta/i18n/catalogs/skills.page"
import {
    SkillCandidateList,
    SkillCreateWays,
    SkillEditor,
    SkillNameTitle,
    SkillGithubImport,
    SkippedFilesBanner,
    useGithubImport,
    useSkillCreateFlow,
    type CreatedSkill,
    type ImportedSkill,
} from "@agenta/skills-ui"
import {IconTile, LoadingButton} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {Alert, Button} from "@agenta/ui/ui"
import {GithubLogo} from "@phosphor-icons/react"
import {useAtom} from "jotai"
import Link from "next/link"
import {useRouter} from "next/router"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {PageLayout} from "../page-layout/PageLayout"
import {ConfirmModalDialog} from "../settings/ConfirmModalDialog"

import {pendingSkillUploadAtom} from "./pendingSkillUpload"
import {skillPageHref, skillsListHref} from "./skillRoutes"
import {useSkillLeaveGuard} from "./useSkillLeaveGuard"

/** The action of a step that has no Save in the page header, stuck to the page's end. */
const PageStepFooter = ({note, children}: {note?: string; children: ReactNode}) => (
    <div className="sticky bottom-0 z-sticky mt-2 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-0 border-t border-solid border-border-muted bg-background py-3">
        {note ? (
            <span className="grow basis-60 text-meta text-muted-foreground">{note}</span>
        ) : null}
        {children}
    </div>
)

/** New skill: the ways in, then the editor, the upload picks or the GitHub import. */
export const SkillCreateScreen = ({
    workspaceId,
    projectId,
}: {
    workspaceId: string
    projectId: string
}) => {
    useBindProjectContext(projectId)
    const t = useT(skillsPageCatalog, skillsEditorCatalog, commonCatalog)
    const router = useRouter()
    const base = `/w/${workspaceId}/p/${projectId}`
    const listHref = skillsListHref(base)
    const [pendingUpload, setPendingUpload] = useAtom(pendingSkillUploadAtom)

    // One new skill opens its page; several go back to the list, marked fresh.
    const leaveRef = useRef<(url: string) => void>(() => undefined)
    const showAdded = useCallback(
        (skills: (CreatedSkill | ImportedSkill)[]) => {
            const slugs = skills.flatMap((skill) =>
                skill.workflowSlug ? [skill.workflowSlug] : [],
            )
            leaveRef.current(
                slugs.length === 1
                    ? skillPageHref(base, slugs[0])
                    : slugs.length
                      ? `${listHref}?fresh=${slugs.map(encodeURIComponent).join(",")}`
                      : listHref,
            )
        },
        [base, listHref],
    )
    const toast = usePaneToast()
    const flow = useSkillCreateFlow({
        projectId,
        onCreated: useCallback(
            (skills: CreatedSkill[]) => {
                toast.show({
                    kind: "success",
                    text:
                        skills.length === 1
                            ? t("skills.editor.created")
                            : t("skills.editor.added", {count: skills.length}),
                })
                showAdded(skills)
            },
            [showAdded, t, toast],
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
            showAdded(skills)
        },
    })
    const {leave, confirmDialog, discardThen} = useSkillLeaveGuard(
        flow.dirty && !flow.busy,
        t("skills.page.discardNewBody"),
    )
    leaveRef.current = leave

    const create = async () => {
        if ((await flow.create()) !== "failed") return
        toast.show({
            kind: "error",
            text: t("skills.editor.createFailed"),
            action: {label: t("common.retry"), onSelect: () => void latestCreate.current()},
        })
    }
    // Retry creates the skill as it is then.
    const latestCreate = useRef(create)
    latestCreate.current = create

    // `?start=` opens on one way in, once the router has the query.
    const {write, setStep, upload} = flow
    const started = useRef(false)
    useEffect(() => {
        if (started.current || !router.isReady) return
        started.current = true
        const start = router.query.start
        if (start === "write") write()
        else if (start === "import") setStep("import")
        else if (start === "upload" && pendingUpload) {
            void upload(pendingUpload)
            setPendingUpload(null)
        } else if (start === "upload") {
            // The picked files do not survive a reload: drop the stale `start`.
            const query = {...router.query}
            delete query.start
            void router.replace({pathname: router.pathname, query}, undefined, {shallow: true})
        }
    }, [pendingUpload, router, setPendingUpload, setStep, upload, write])

    // The page header's slot for the editor's Files toggle (wide windows).
    const [filesSlot, setFilesSlot] = useState<HTMLDivElement | null>(null)

    const back =
        flow.step === "choose"
            ? {label: t("skills.page.skills"), href: listHref}
            : {label: t("skills.page.newSkill"), onBack: () => discardThen(flow.reset)}

    const stepHeading = (title: string, hint: string) => (
        <div className="flex flex-col gap-1">
            <h2 className="m-0 text-subtitle text-foreground">{title}</h2>
            <p className="m-0 text-body text-muted-foreground">{hint}</p>
        </div>
    )
    const errorAlert = flow.error ? <Alert type="error" showIcon message={flow.error} /> : null

    let body: ReactNode
    if (flow.step === "write") {
        body = (
            <SkillEditor
                draft={flow.draft}
                onChange={flow.setDraft}
                showMissing={flow.attempted}
                filesToggleSlot={filesSlot}
                notices={
                    <>
                        <SkippedFilesBanner files={flow.skipped} />
                        {flow.duplicate?.workflow_slug ? (
                            <Alert
                                type="warning"
                                showIcon
                                message={t("skills.page.duplicateNew", {
                                    name: flow.duplicate.skill_name ?? flow.duplicate.name ?? "",
                                })}
                                action={
                                    <Button size="sm" variant="outline" asChild>
                                        <Link
                                            href={skillPageHref(base, flow.duplicate.workflow_slug)}
                                        >
                                            {t("skills.page.openIt")}
                                        </Link>
                                    </Button>
                                }
                            />
                        ) : null}
                        {errorAlert}
                    </>
                }
            />
        )
    } else if (flow.step === "import") {
        const {picked, importing} = github
        body = (
            <div className="flex flex-col gap-4">
                <div className={importing ? "opacity-50" : undefined}>
                    <SkillGithubImport flow={github} />
                </div>
                {github.scan.kind === "found" && github.scan.found.candidates.length ? (
                    <PageStepFooter>
                        <LoadingButton
                            type="button"
                            onClick={() => void github.runImport()}
                            loading={importing}
                            disabled={!picked.size}
                        >
                            {picked.size
                                ? t("skills.editor.importSkills", {count: picked.size})
                                : t("skills.editor.importNone")}
                        </LoadingButton>
                    </PageStepFooter>
                ) : null}
            </div>
        )
    } else if (flow.step === "upload") {
        body = (
            <div className="flex flex-col gap-6">
                {stepHeading(t("skills.page.uploadTitle"), t("skills.page.uploadHint"))}
                <div className="flex flex-col gap-3">
                    <SkippedFilesBanner files={flow.skipped} />
                    <div
                        className={cn("flex flex-col gap-4", flow.busy && "opacity-50")}
                        inert={flow.busy}
                    >
                        <SkillCandidateList
                            label={t("skills.editor.skillsInUpload")}
                            candidates={flow.uploadCandidates}
                            picked={flow.picked}
                            onPick={flow.setPicked}
                        />
                    </div>
                    {errorAlert}
                    <PageStepFooter note={t("skills.editor.trustNote")}>
                        <LoadingButton
                            type="button"
                            onClick={() => void flow.importUploads()}
                            loading={flow.busy}
                            disabled={!flow.picked.size}
                        >
                            {flow.picked.size
                                ? t("skills.page.addSkills", {count: flow.picked.size})
                                : t("skills.page.chooseToAdd")}
                        </LoadingButton>
                    </PageStepFooter>
                </div>
            </div>
        )
    } else {
        body = (
            <SkillCreateWays
                onWrite={() => write()}
                onUpload={(pending) => void upload(pending)}
                onImport={() => setStep("import")}
                read={flow.read}
            />
        )
    }

    return (
        <>
            <PageLayout
                workspaceId={workspaceId}
                projectId={projectId}
                width="sm"
                back={back}
                // The GitHub step is its own page in the design: its Mark, title and hint on top.
                title={
                    flow.step === "import" ? (
                        <span className="flex min-w-0 items-center gap-3">
                            <IconTile
                                size={32}
                                className="shrink-0 bg-foreground/10 text-foreground"
                            >
                                <GithubLogo />
                            </IconTile>
                            <h1 className="m-0 min-w-0 truncate text-heading text-foreground">
                                {t("skills.page.importTitle")}
                            </h1>
                        </span>
                    ) : flow.step === "write" ? (
                        // The name is the page title, edited in place, as on the skill page.
                        <SkillNameTitle
                            value={flow.draft.name}
                            onChange={(name) => flow.setDraft({...flow.draft, name})}
                            disabled={flow.busy}
                            invalid={flow.attempted && !flow.draft.name.trim()}
                            error={t("skills.editor.nameMissing")}
                            autoFocus={!flow.draft.name}
                        />
                    ) : (
                        t("skills.page.newSkill")
                    )
                }
                documentTitle={
                    flow.step === "import"
                        ? t("skills.page.importTitle")
                        : t("skills.page.newSkill")
                }
                description={
                    flow.step === "import"
                        ? t("skills.page.importHint")
                        : flow.step === "write"
                          ? undefined
                          : t("skills.page.createDescriptionManual")
                }
                actions={
                    flow.step === "write" ? (
                        <>
                            <Button
                                variant="outline"
                                disabled={flow.busy}
                                onClick={() => void router.push(listHref)}
                            >
                                {t("skills.page.cancel")}
                            </Button>
                            <LoadingButton onClick={() => void create()} loading={flow.busy}>
                                {t("skills.page.createSkill")}
                            </LoadingButton>
                            <div ref={setFilesSlot} className="flex empty:hidden" />
                        </>
                    ) : undefined
                }
            >
                {/* Each step swaps in with the kit view transition (MOTION-01); inert while a create runs. */}
                <div
                    key={flow.step}
                    className="ag-view-enter"
                    inert={flow.step === "write" && flow.busy}
                >
                    {body}
                </div>
            </PageLayout>
            <ConfirmModalDialog dialog={confirmDialog} />
        </>
    )
}
