import {useState, type CSSProperties, type Ref} from "react"

import {SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX, textLength} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {cn} from "@agenta/ui/styles"
import {Field, Textarea} from "@agenta/ui/ui"

import type {SkillDraft} from "./skillDraft"
import {SkillMarkdownFrame} from "./SkillMarkdownFrame"

/** The characters of a text over its limit, for the field's counter; none while it fits. */
const overLimit = (text: string, max: number) => {
    const value = textLength(text)
    return value > max ? {value, max} : undefined
}

export interface SkillFieldsProps {
    draft: SkillDraft
    onChange: (patch: Partial<SkillDraft>) => void
    readOnly: boolean
    /** Paints empty required fields once a save was tried. */
    showMissing: boolean
    /** Keeps a line for the error of the Description, so a failed create moves nothing. */
    reserveError?: boolean
    /** "content": the Instructions grow with the text and the host scrolls. */
    size: "fill" | "content"
    /** For a page that measures the height of the Instructions box. */
    box?: {ref: Ref<HTMLDivElement>; style: CSSProperties; className?: string}
}

/** Description and Instructions: the text of SKILL.md. */
export function SkillFields({
    draft,
    onChange,
    readOnly,
    showMissing,
    reserveError = false,
    size,
    box,
}: SkillFieldsProps) {
    const t = useT(skillsEditorCatalog)
    const fill = size === "fill"
    const longDescription = overLimit(draft.description, SKILL_DESCRIPTION_MAX)
    const longBody = overLimit(draft.body, SKILL_BODY_MAX)
    const missingDescription = showMissing && !draft.description.trim()
    // The editor reports text after a short delay; typing clears the error at once.
    const [bodyTyped, setBodyTyped] = useState(false)
    const missingBody = showMissing && !draft.body.trim() && !bodyTyped
    const descriptionError = longDescription
        ? t("skills.editor.descriptionTooLong")
        : missingDescription
          ? t("skills.editor.descriptionMissing")
          : undefined
    return (
        <>
            <Field
                label={t("skills.editor.description")}
                // The phone's read-only view has no help to write one.
                tooltip={fill || !readOnly ? t("skills.editor.descriptionHint") : undefined}
                counter={longDescription}
                error={descriptionError}
                // The gap and the line of the error: the box above it grows with its text.
                className={reserveError && !descriptionError ? "pb-5.5" : undefined}
            >
                <Textarea
                    rows={1}
                    value={draft.description}
                    disabled={readOnly}
                    placeholder={t("skills.editor.descriptionPlaceholder")}
                    onChange={(event) => onChange({description: event.target.value})}
                    // Three whole lines, then it scrolls; on a phone it grows with the text.
                    className={cn(
                        "field-sizing-content min-h-0 resize-none py-1.25",
                        fill && "max-h-18 overflow-y-auto",
                    )}
                />
            </Field>
            <Field
                label={t("skills.editor.instructions")}
                counter={longBody}
                error={
                    longBody
                        ? t("skills.editor.instructionsTooLong")
                        : missingBody
                          ? t("skills.editor.instructionsMissing")
                          : undefined
                }
                className={cn(
                    fill && "[&_[data-slot=field-label-row]]:min-h-6",
                    fill && !box && "flex-1",
                )}
            >
                <div
                    ref={box?.ref}
                    style={box?.style}
                    onInput={(event) =>
                        setBodyTyped(Boolean((event.target as HTMLElement).textContent?.trim()))
                    }
                    className={cn(
                        "flex min-w-0 flex-col",
                        // Zero basis: a long text scrolls in the box and does not stretch the view.
                        fill && !box && "min-h-70 grow basis-0",
                        box?.className,
                    )}
                >
                    <SkillMarkdownFrame
                        aria-label={t("skills.editor.instructions")}
                        fill={fill}
                        value={draft.body}
                        onChange={(body) => onChange({body})}
                        placeholder={t(
                            readOnly
                                ? "skills.editor.nothingWritten"
                                : "skills.editor.instructionsPlaceholder",
                        )}
                        readOnly={readOnly}
                        invalid={missingBody || Boolean(longBody)}
                    />
                </div>
            </Field>
        </>
    )
}
