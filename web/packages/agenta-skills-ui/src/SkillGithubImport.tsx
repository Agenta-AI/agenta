import {useId} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {
    Banner,
    EmptyBlock,
    IconTile,
    InputAffix,
    ListGroupSkeleton,
    LoadingButton,
} from "@agenta/ui/composed"
import {GitHubMark} from "@agenta/ui/icons"
import {Field} from "@agenta/ui/ui"
import {ShieldCheckIcon} from "@phosphor-icons/react"

import {SkillCandidateList} from "./SkillCandidateList"
import {SkippedFilesBanner} from "./SkippedFilesBanner"
import type {GithubImport} from "./useGithubImport"

/** The GitHub step without its Import button: the host draws that in its own footer. */
export function SkillGithubImport({
    flow,
    findInFooter = false,
}: {
    flow: GithubImport
    /** A small pane: the host's footer holds Find skills until there is something to import. */
    findInFooter?: boolean
}) {
    const t = useT(skillsEditorCatalog)
    const introId = useId()
    const {scan, picked, importing} = flow
    const found = scan.kind === "found" ? scan.found : null
    const scanning = scan.kind === "scanning"
    const read = scan.kind === "found" || scan.kind === "failed"
    // Only the picked skills' left-out files, or every skill's while none is picked.
    const leftOut = found
        ? [...found.leftOut].flatMap(([key, files]) =>
              !picked.size || picked.has(key) ? files : [],
          )
        : []
    return (
        <div className="flex min-w-0 flex-col gap-4">
            {findInFooter ? (
                <p id={introId} className="m-0 text-meta font-normal text-muted-foreground">
                    {t("skills.editor.repoLinkIntro")}
                </p>
            ) : null}
            <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                    event.preventDefault()
                    if (flow.url.trim() && !scanning) void flow.find()
                }}
            >
                <Field
                    label={t("skills.editor.repoLink")}
                    tooltip={findInFooter ? undefined : t("skills.editor.repoLinkHint")}
                    error={scan.kind === "invalid" ? t("skills.editor.notARepo") : undefined}
                    reserveError
                >
                    <InputAffix
                        autoFocus
                        className="gap-2.5"
                        aria-describedby={findInFooter ? introId : undefined}
                        prefix={
                            <IconTile size={20} className="[&_svg]:size-3.5">
                                <GitHubMark aria-hidden />
                            </IconTile>
                        }
                        value={flow.url}
                        onValueChange={flow.setUrl}
                        disabled={importing}
                        placeholder={t("skills.editor.repoLinkPlaceholder")}
                    />
                </Field>
                {findInFooter && !found?.candidates.length ? null : (
                    <LoadingButton
                        type="submit"
                        size="sm"
                        variant={read ? "outline" : "default"}
                        loading={scanning}
                        disabled={importing || !flow.url.trim()}
                        className="self-end"
                    >
                        {t("skills.editor.findSkills")}
                    </LoadingButton>
                )}
            </form>
            {scan.kind === "failed" ? <Banner tone="destructive">{scan.reason}</Banner> : null}
            {flow.importError ? <Banner tone="destructive">{flow.importError}</Banner> : null}
            {scanning ? <ListGroupSkeleton rows={4} label mark="checkbox" /> : null}
            <SkippedFilesBanner files={leftOut} />
            {found && !found.candidates.length ? (
                <EmptyBlock
                    title={t("skills.editor.noNew", {repo: found.repo})}
                    description={t("skills.editor.noNewHint")}
                />
            ) : null}
            {found?.candidates.length ? (
                <>
                    <SkillCandidateList
                        label={t("skills.editor.newSkills")}
                        candidates={found.candidates}
                        picked={picked}
                        onPick={flow.setPicked}
                        unavailable={found.unavailable}
                        disabledReason={importing ? t("skills.editor.importing") : undefined}
                    />
                    <Banner tone="neutral" icon={<ShieldCheckIcon />}>
                        {t("skills.editor.trustNote")}
                    </Banner>
                </>
            ) : null}
        </div>
    )
}
