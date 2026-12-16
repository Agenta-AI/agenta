/** DriveFileCard — a file the agent created or updated during a turn, under the answer. */
import {FileName} from "@agenta/ui/composed"
import {HoverCard, HoverCardContent, HoverCardTrigger} from "@agenta/ui/ui"
import {useSetAtom} from "jotai"

import {useChatFileCards} from "./chatFileCards"
import {DriveFileHoverCard} from "./DriveFileHoverCard"
import {DriveFileTile} from "./DriveFileTile"
import {driveFileIcon} from "./driveIcons"
import {useDriveSessionId} from "./driveSessionContext"
import {driveQuickLookAtomFamily} from "./quickLook"
import {useDriveFileLookup} from "./useDriveFileLookup"

const REF =
    "relative -top-px inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-sm border-0 bg-secondary px-1.5 align-middle text-label text-foreground transition-colors duration-[var(--duration-fast)] hover:bg-accent focus-ring"

/** A file named in prose, as a chip. It opens the file; a hover or a focus shows what is in it. */
export function DriveFileInlineRef({path}: {path: string}) {
    const openQuickLook = useSetAtom(driveQuickLookAtomFamily(useDriveSessionId() ?? ""))
    const {hover} = useChatFileCards()
    const name = path.split("/").pop() ?? path
    const open = () => openQuickLook({path})
    const chip = (
        <button type="button" onClick={open} className={REF}>
            <span className="flex shrink-0 text-muted-foreground">
                {driveFileIcon(path, 12, "text-current")}
            </span>
            <FileName name={name} />
        </button>
    )
    if (!hover) return chip
    return (
        <HoverCard openDelay={300} closeDelay={150}>
            <HoverCardTrigger asChild>{chip}</HoverCardTrigger>
            <HoverCardContent
                side="bottom"
                align="start"
                sideOffset={4}
                collisionPadding={8}
                className="w-auto max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg p-0 font-normal"
            >
                <DriveFileHoverCard path={path} onOpen={open} />
            </HoverCardContent>
        </HoverCard>
    )
}

/** A file an answer links to; it shows once the drive listing holds that exact file. */
export function DriveFileCard({path}: {path: string}) {
    const {entry, target} = useDriveFileLookup()(path, true)
    return entry ? <DriveFileTile path={path} size={entry.size} target={target} /> : null
}
