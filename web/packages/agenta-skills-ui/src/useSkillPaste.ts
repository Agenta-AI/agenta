import {useEffect, useRef} from "react"

import {mergePastedSkill} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {usePaneToast} from "@agenta/ui/pane"

import {fromSkillDraft, toSkillDraft, type SkillDraft} from "./skillDraft"

/** A SKILL.md pasted outside a field fills the skill. */
export function useSkillPaste(
    draft: SkillDraft,
    onChange: (next: SkillDraft) => void,
    enabled: boolean,
) {
    const t = useT(skillsEditorCatalog)
    const toast = usePaneToast()
    const latest = useRef({draft, onChange, t})
    latest.current = {draft, onChange, t}
    useEffect(() => {
        if (!enabled) return
        const onPaste = (event: ClipboardEvent) => {
            const target = event.target
            if (
                target instanceof HTMLElement &&
                target.closest('input,textarea,[contenteditable="true"]')
            )
                return
            const text = event.clipboardData?.getData("text/plain") ?? ""
            // Only a paste that opens with a metadata block, so other pastes fall through.
            if (!/^\uFEFF?---\r?\n/.test(text)) return
            event.preventDefault()
            const now = latest.current
            now.onChange(toSkillDraft(mergePastedSkill(fromSkillDraft(now.draft), text)))
            toast.show({kind: "success", text: now.t("skills.editor.filledFromPaste")})
        }
        document.addEventListener("paste", onPaste)
        return () => document.removeEventListener("paste", onPaste)
    }, [enabled, toast])
}
