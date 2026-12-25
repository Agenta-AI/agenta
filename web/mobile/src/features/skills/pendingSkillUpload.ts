import type {PendingSkillUpload} from "@agenta/skills-ui"
import {atom} from "jotai"

/** An upload picked on the list, read by the create page it opens. */
export const pendingSkillUploadAtom = atom<PendingSkillUpload | null>(null)
