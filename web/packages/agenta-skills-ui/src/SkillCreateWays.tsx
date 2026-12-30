import {useRef} from "react"

import {useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {IconTile, ListGroup, ListRow, useFileDrop} from "@agenta/ui/composed"
import {GitHubMark} from "@agenta/ui/icons"
import {PencilSimpleIcon, UploadSimpleIcon} from "@phosphor-icons/react"

import {startSkillUpload, type PendingSkillUpload, type SkillUploadRead} from "./useSkillUploadRead"

const IDLE: SkillUploadRead = {kind: "idle"}

/** The ways to start a skill: with AI, write, upload (a click, or a drop on the list), GitHub. */
export function SkillCreateWays({
    onCreateWithAi,
    onWrite,
    onUpload,
    onImport,
    read = IDLE,
}: {
    /** Absent: the host has no Builder chat to open. */
    onCreateWithAi?: () => void
    onWrite: () => void
    onUpload: (pending: PendingSkillUpload) => void
    onImport: () => void
    /** What the Upload row does now; the other ways stay on. */
    read?: SkillUploadRead
}) {
    const t = useT(skillsAgentCatalog)
    const fileInput = useRef<HTMLInputElement>(null)
    const reading = read.kind === "reading"
    const {over, handlers} = useFileDrop(
        (transfer) => onUpload(startSkillUpload(transfer)),
        !reading,
    )
    return (
        <div {...handlers}>
            <ListGroup lines={2} aria-label={t("skills.agent.ways")}>
                {onCreateWithAi ? (
                    <ListRow
                        mark={
                            <IconTile size={24}>
                                <BuilderIcon />
                            </IconTile>
                        }
                        title={t("skills.agent.aiTitle")}
                        meta={t("skills.agent.aiHint")}
                        onOpen={onCreateWithAi}
                    />
                ) : null}
                <ListRow
                    mark={
                        <IconTile size={24}>
                            <PencilSimpleIcon />
                        </IconTile>
                    }
                    title={t("skills.agent.writeTitle")}
                    meta={t("skills.agent.writeHint")}
                    onOpen={onWrite}
                />
                <ListRow
                    mark={
                        <IconTile size={24}>
                            <UploadSimpleIcon />
                        </IconTile>
                    }
                    title={t("skills.agent.uploadTitle")}
                    meta={
                        over
                            ? t("skills.agent.uploadOver")
                            : reading
                              ? t("skills.agent.reading", {name: read.name})
                              : t("skills.agent.uploadHint")
                    }
                    dropOver={over}
                    end={
                        reading
                            ? {kind: "busy", label: t("skills.agent.reading", {name: read.name})}
                            : read.kind === "failed" && !over
                              ? {kind: "error", text: read.reason}
                              : undefined
                    }
                    // The picker must open inside this click, or the browser blocks it.
                    onOpen={() => fileInput.current?.click()}
                />
                <ListRow
                    mark={
                        <IconTile size={24}>
                            <GitHubMark />
                        </IconTile>
                    }
                    title={t("skills.agent.importTitle")}
                    meta={t("skills.agent.importHint")}
                    onOpen={onImport}
                />
            </ListGroup>
            <input
                ref={fileInput}
                type="file"
                multiple
                accept=".zip,.skill,.md,text/markdown,text/plain"
                className="hidden"
                aria-hidden
                tabIndex={-1}
                onChange={(event) => {
                    // A copy: clearing the input empties its live list.
                    const files = Array.from(event.target.files ?? [])
                    event.target.value = ""
                    if (files.length) onUpload(startSkillUpload(files))
                }}
            />
        </div>
    )
}
