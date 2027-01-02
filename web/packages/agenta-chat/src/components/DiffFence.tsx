import {CodeBlockContainer, CodeBlockCopyButton, type CustomRenderer} from "streamdown"

import {DiffLine, DiffLines, type DiffLineKind} from "../transcript/changes/DiffLine"

const KINDS: Record<string, DiffLineKind | undefined> = {"+": "add", "-": "remove"}

const readLine = (line: string): {kind: DiffLineKind; text: string} => {
    const kind = /^(\+\+\+|---)/.test(line) ? undefined : KINDS[line[0]]
    if (kind) return {kind, text: line.slice(1).replace(/^ /, "")}
    return {kind: "same", text: line.replace(/^ {1,2}/, "")}
}

/** A ```diff block in the code block's fill, with the same lines as a changed file's card. */
const DiffFence: CustomRenderer["component"] = ({code, language, isIncomplete}) => (
    <CodeBlockContainer isIncomplete={isIncomplete} language={language}>
        <div className="pointer-events-none flex items-center justify-end">
            <div className="pointer-events-auto" data-streamdown="code-block-actions">
                <CodeBlockCopyButton code={code} />
            </div>
        </div>
        <div
            role="region"
            aria-label={language}
            tabIndex={0}
            className="focus-ring-inset overflow-x-auto py-2 font-mono text-code-sm leading-5 text-foreground in-data-[phone-scale]:text-code"
        >
            <DiffLines>
                {code
                    .replace(/\n$/, "")
                    .split("\n")
                    .map((line, at) => (
                        <DiffLine key={at} {...readLine(line)} />
                    ))}
            </DiffLines>
        </div>
    </CodeBlockContainer>
)

export const DIFF_RENDERERS: CustomRenderer[] = [
    {language: ["diff", "patch"], component: DiffFence},
]
