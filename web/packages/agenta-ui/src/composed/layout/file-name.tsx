import {cn} from "../../foundation/utils/cn"

/** A file name that is cut before its extension, so the kind of file always shows. */
export function FileName({name, className}: {name: string; className?: string}) {
    const dot = name.lastIndexOf(".")
    const cut = dot > 0 ? dot : name.length
    return (
        <span title={name} className={cn("flex min-w-0", className)}>
            <span className="truncate">{name.slice(0, cut)}</span>
            <span className="shrink-0">{name.slice(cut)}</span>
        </span>
    )
}
