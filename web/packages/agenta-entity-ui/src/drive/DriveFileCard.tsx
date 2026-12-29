/** DriveFileCard — a file the agent created or updated during a turn, under the answer. */
import {FileName, INLINE_REF, InlineRefLabel} from "@agenta/ui/composed"
import {HoverCard, HoverCardContent, HoverCardTrigger} from "@agenta/ui/ui"
import {useSetAtom} from "jotai"

import {useChatFileCards} from "./chatFileCards"
import {DriveFileHoverCard} from "./DriveFileHoverCard"
import {DriveFileTile} from "./DriveFileTile"
import {driveFileIcon} from "./driveIcons"
import {useDriveSessionId} from "./driveSessionContext"
import {driveQuickLookAtomFamily} from "./quickLook"
import {useDriveFileLookup} from "./useDriveFileLookup"

/** A file named in prose. It opens the file; a hover or a focus shows what is in it. */
export function DriveFileInlineRef({path}: {path: string}) {
    const openQuickLook = useSetAtom(driveQuickLookAtomFamily(useDriveSessionId() ?? ""))
    const {hover} = useChatFileCards()
    const name = path.split("/").pop() ?? path
    const open = () => openQuickLook({path})
    const chip = (
        <button type="button" onClick={open} className={INLINE_REF}>
            <InlineRefLabel icon={driveFileIcon(path, 14, "text-current")}>
                <FileName name={name} />
            </InlineRefLabel>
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
                className="w-auto max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg p-0 font-normal no-underline"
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
