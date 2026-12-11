/** A picked file, folder or skill as one chip; it sends as inline code or as `/token`. */
import type {JSX} from "react"

import {
    $applyNodeReplacement,
    DecoratorNode,
    type DOMExportOutput,
    type LexicalNode,
    type NodeKey,
    type SerializedLexicalNode,
    type Spread,
} from "lexical"

import type {MentionChipKind} from "../assets/palette"

import {MentionChip} from "./MentionChip"

export type SerializedMentionChipNode = Spread<
    {chip: MentionChipKind; label: string; value: string},
    SerializedLexicalNode
>

export class MentionChipNode extends DecoratorNode<JSX.Element> {
    __chip: MentionChipKind
    __label: string
    __value: string

    static getType(): string {
        return "mention-chip"
    }

    static clone(node: MentionChipNode): MentionChipNode {
        return new MentionChipNode(node.__chip, node.__label, node.__value, node.__key)
    }

    static importJSON(json: SerializedMentionChipNode): MentionChipNode {
        return $createMentionChipNode(json.chip, json.label, json.value)
    }

    constructor(chip: MentionChipKind, label: string, value: string, key?: NodeKey) {
        super(key)
        this.__chip = chip
        this.__label = label
        this.__value = value
    }

    exportJSON(): SerializedMentionChipNode {
        return {
            ...super.exportJSON(),
            type: "mention-chip",
            version: 1,
            chip: this.__chip,
            label: this.__label,
            value: this.__value,
        }
    }

    createDOM(): HTMLElement {
        const span = document.createElement("span")
        span.contentEditable = "false"
        return span
    }

    updateDOM(): false {
        return false
    }

    exportDOM(): DOMExportOutput {
        const span = document.createElement("span")
        span.textContent = this.getTextContent()
        return {element: span}
    }

    getTextContent(): string {
        if (this.__chip === "skill") return this.__value
        // A fence longer than any backtick run in the path keeps the code span whole.
        const run = Math.max(0, ...(this.__value.match(/`+/g) ?? []).map((m) => m.length))
        const fence = "`".repeat(run + 1)
        const pad = run > 0 ? " " : ""
        // `@` marks the span as a mention, so the transcript draws it as a chip again.
        return `@${fence}${pad}${this.__value}${pad}${fence}`
    }

    isInline(): true {
        return true
    }

    isKeyboardSelectable(): boolean {
        return false
    }

    decorate(): JSX.Element {
        return <MentionChip chip={this.__chip} label={this.__label} />
    }
}

export function $createMentionChipNode(
    chip: MentionChipKind,
    label: string,
    value: string,
): MentionChipNode {
    return $applyNodeReplacement(new MentionChipNode(chip, label, value))
}

export function $isMentionChipNode(node: LexicalNode | null | undefined): node is MentionChipNode {
    return node instanceof MentionChipNode
}
