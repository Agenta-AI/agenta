import type {ComponentType} from "react"

export interface DriveMarkdownProps {
    content: string
    className?: string
}

/** The host's markdown renderer, registered at startup; without one the text shows plain. */
let markdownRenderer: ComponentType<DriveMarkdownProps> | null = null

export const registerDriveMarkdown = (component: ComponentType<DriveMarkdownProps>): void => {
    markdownRenderer = component
}

export const DriveMarkdown = ({content, className}: DriveMarkdownProps) => {
    const Renderer = markdownRenderer
    if (Renderer) return <Renderer content={content} className={className} />
    return (
        <pre className={`whitespace-pre-wrap break-words text-code ${className ?? ""}`}>
            {content}
        </pre>
    )
}
