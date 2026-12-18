interface MdNode {
    type: string
    value?: string
    children?: MdNode[]
}

/** The text with a break node where the person pressed Shift+Enter. */
const withBreaks = (value: string): MdNode[] =>
    value
        .split(/\r?\n/)
        .flatMap((line, at): MdNode[] => [
            ...(at ? [{type: "break"}] : []),
            ...(line ? [{type: "text", value: line}] : []),
        ])

/** Keeps what a person typed: a tag is text, never HTML, and a new line is a new line. */
export const remarkAsTyped = () => (tree: MdNode) => {
    const walk = (node: MdNode, inline: boolean) => {
        node.children = node.children?.flatMap((child): MdNode[] => {
            if (child.type === "html") {
                const words = withBreaks(child.value ?? "")
                return inline ? words : [{type: "paragraph", children: words}]
            }
            if (child.type === "text") return withBreaks(child.value ?? "")
            walk(child, child.type === "paragraph" || child.type === "heading" || inline)
            return [child]
        })
    }
    walk(tree, false)
}
