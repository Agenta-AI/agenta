import {useRef, type CSSProperties, type Ref} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import type {SkillFile} from "@agenta/skills"
import {Banner} from "@agenta/ui/composed"
import {useClaimsPageFocus} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {Textarea} from "@agenta/ui/ui"

import {baseOf, dirOf, isMarkdownPath} from "./skillDraft"
import {SkillMarkdownFrame} from "./SkillMarkdownFrame"

export interface SkillFileViewProps {
    file: SkillFile
    /** A file that was just made: the caret goes into its text. */
    autoFocus: boolean
    onContent: (content: string) => void
    readOnly: boolean
    allowExecutable: boolean
    size: "fill" | "content"
    box?: {ref: Ref<HTMLDivElement>; style: CSSProperties; className?: string}
}

/** One bundled file: its path, then its text. */
export function SkillFileView({
    file,
    autoFocus,
    onContent,
    readOnly,
    allowExecutable,
    size,
    box,
}: SkillFileViewProps) {
    const t = useT(skillsEditorCatalog)
    const fill = size === "fill"
    const textRef = useRef<HTMLDivElement>(null)
    useClaimsPageFocus(textRef, autoFocus, () =>
        textRef.current
            ?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
            ?.focus({preventScroll: true}),
    )
    const dir = dirOf(file.path)
    const placeholder = t(readOnly ? "skills.editor.fileEmpty" : "skills.editor.filePlaceholder")
    return (
        <>
            <p
                title={file.path}
                className="m-0 flex min-w-0 gap-1 text-meta font-normal text-muted-foreground"
            >
                {dir ? <span className="min-w-0 shrink-[3] truncate">{dir} /</span> : null}
                <span className="min-w-0 truncate font-medium">{baseOf(file.path)}</span>
            </p>
            {file.executable && !allowExecutable ? (
                <Banner tone="warning">{t("skills.editor.turnOnPrograms")}</Banner>
            ) : null}
            <div
                ref={box?.ref}
                style={box?.style}
                className={cn(
                    "flex min-w-0 flex-col",
                    fill && !box && "min-h-70 grow basis-0",
                    box?.className,
                )}
            >
                <div ref={textRef} className="contents">
                    {isMarkdownPath(file.path) ? (
                        <SkillMarkdownFrame
                            aria-label={file.path}
                            autoFocus={autoFocus}
                            value={file.content}
                            onChange={onContent}
                            placeholder={placeholder}
                            readOnly={readOnly}
                            fill={fill}
                        />
                    ) : (
                        <Textarea
                            aria-label={file.path}
                            autoFocus={autoFocus}
                            value={file.content}
                            disabled={readOnly}
                            placeholder={placeholder}
                            spellCheck={false}
                            onChange={(event) => onContent(event.target.value)}
                            className={cn(
                                "resize-none font-mono text-code",
                                fill ? "h-full" : "field-sizing-content min-h-60",
                            )}
                        />
                    )}
                </div>
            </div>
        </>
    )
}
