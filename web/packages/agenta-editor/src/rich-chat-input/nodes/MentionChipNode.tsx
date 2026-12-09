/**
 * A file, folder or skill picked from a palette, drawn as one chip in the draft. The markdown export
 * reads `getTextContent`, so a skill sends as its `/token` and a file or folder as inline code.
 */
import type {JSX} from "react"

import {
    $applyNodeReplacement,
    DecoratorNode,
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

    getTextContent(): string {
        return this.__chip === "skill" ? this.__value : `\`${this.__value}\``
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
