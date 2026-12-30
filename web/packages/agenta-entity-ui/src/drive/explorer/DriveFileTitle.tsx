import {FileName, SimpleTooltip} from "@agenta/ui/composed"

/** The open file's name in the header; a double click renames it. */
export function DriveFileTitle({
    name,
    readOnlyReason,
    onRename,
}: {
    name: string
    readOnlyReason: string | null
    onRename?: () => void
}) {
    return (
        <SimpleTooltip title={readOnlyReason} side="bottom">
            <span
                aria-current="page"
                onDoubleClick={onRename}
                className="flex min-w-0 text-label font-normal leading-5 text-foreground in-data-[part-size=phone]:font-medium"
            >
                <FileName name={name} />
            </span>
        </SimpleTooltip>
    )
}
