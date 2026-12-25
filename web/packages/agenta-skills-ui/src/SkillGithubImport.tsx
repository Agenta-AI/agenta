import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {Banner, EmptyBlock, InputAffix, ListGroupSkeleton, LoadingButton} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/styles"
import {Field} from "@agenta/ui/ui"
import {CompassIcon, GithubLogoIcon, ShieldCheckIcon} from "@phosphor-icons/react"

import {SkillCandidateList} from "./SkillCandidateList"
import type {GithubImport} from "./useGithubImport"
import {useSkippedFilesText} from "./useSkippedFilesText"

/** The GitHub step without its Import button: the host draws that in its own footer. */
export function SkillGithubImport({flow}: {flow: GithubImport}) {
    const t = useT(skillsEditorCatalog)
    const skippedText = useSkippedFilesText()
    const {scan, picked, importing} = flow
    const found = scan.kind === "found" ? scan.found : null
    const scanning = scan.kind === "scanning"
    // Only the picked skills' left-out files, or every skill's while none is picked.
    const leftOut = found
        ? [...found.leftOut].flatMap(([key, files]) =>
              !picked.size || picked.has(key) ? files : [],
          )
        : []
    return (
        <div
            className={cn("flex min-w-0 flex-col gap-4", importing && "opacity-50")}
            inert={importing}
        >
            <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                    event.preventDefault()
                    if (flow.url.trim() && !scanning) void flow.find()
                }}
            >
                <Field
                    label={t("skills.editor.repoLink")}
                    tooltip={t("skills.editor.repoLinkHint")}
                    error={scan.kind === "invalid" ? t("skills.editor.notARepo") : undefined}
                >
                    <InputAffix
                        autoFocus
                        prefix={<GithubLogoIcon aria-hidden />}
                        value={flow.url}
                        onValueChange={flow.setUrl}
                        placeholder={t("skills.editor.repoLinkPlaceholder")}
                    />
                </Field>
                <LoadingButton
                    type="submit"
                    variant={scan.kind === "idle" || scanning ? "default" : "outline"}
                    loading={scanning}
                    disabled={!flow.url.trim()}
                    className="self-end in-data-[part-size=phone]:w-full"
                >
                    {t("skills.editor.findSkills")}
                </LoadingButton>
            </form>
            {scan.kind === "failed" ? <Banner tone="destructive">{scan.reason}</Banner> : null}
            {flow.importError ? <Banner tone="destructive">{flow.importError}</Banner> : null}
            {scanning ? <ListGroupSkeleton rows={4} label lines={2} /> : null}
            {found && !found.candidates.length ? (
                <EmptyBlock
                    icon={<CompassIcon />}
                    title={t("skills.editor.noNew", {repo: found.repo})}
                    description={t("skills.editor.noNewHint")}
                />
            ) : null}
            {leftOut.length ? <Banner tone="warning">{skippedText(leftOut)}</Banner> : null}
            {found ? (
                <SkillCandidateList
                    label={t("skills.editor.newSkills")}
                    candidates={found.candidates}
                    picked={picked}
                    onPick={flow.setPicked}
                    unavailable={found.unavailable}
                />
            ) : null}
            {found?.candidates.length ? (
                <Banner tone="neutral" icon={<ShieldCheckIcon />}>
                    {t("skills.editor.trustNote")}
                </Banner>
            ) : null}
        </div>
    )
}
