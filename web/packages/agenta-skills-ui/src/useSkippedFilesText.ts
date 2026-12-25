import {useCallback} from "react"

import type {SkippedFile} from "@agenta/entity-ui/drill-in"
import {formatList, useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"

import {baseOf} from "./skillDraft"

/** A file that an upload leaves out: not text, too large, or a path that cannot be stored. */
export interface LeftOutFile {
    path: string
    reason: SkippedFile["reason"] | "taken" | "path"
}

const REASON_KEY = {
    binary: "skills.editor.reasonBinary",
    "too large": "skills.editor.reasonTooLarge",
    taken: "skills.editor.reasonTaken",
    path: "skills.editor.reasonPath",
} as const satisfies Record<LeftOutFile["reason"], string>

/** "Skipped 2 files: logo.png (binary), tickets.csv (too large)". */
export const useSkippedFilesText = () => {
    const t = useT(skillsEditorCatalog)
    return useCallback(
        (files: readonly LeftOutFile[]) =>
            t("skills.editor.filesSkipped", {
                count: files.length,
                names: formatList(
                    files.map((file) => `${baseOf(file.path)} (${t(REASON_KEY[file.reason])})`),
                ),
            }),
        [t],
    )
}
