import type {ReactNode} from "react"

import {CardRow} from "@agenta/ui/composed"

import {useRegisterResultMention} from "./resultMentions"

/** A result the answer names becomes a chip there; one it does not name is a card under it. */
export const ResultMention = ({
    id,
    name,
    chip,
    mark,
    title,
    detail,
    end,
}: {
    id: string
    /** The words the answer is searched for. */
    name?: string
    chip: (words: ReactNode, href?: string, authoredHref?: string) => ReactNode
    mark: ReactNode
    title: string
    detail?: string
    end?: ReactNode
}) => {
    const {shown, ready} = useRegisterResultMention(name ? {id, text: name, render: chip} : null)
    if (shown || !ready) return null
    return <CardRow mark={mark} title={title} detail={detail} end={end} />
}
