import {useDelayedTrue} from "@agenta/entities/drive"
import {SkeletonBlock} from "@agenta/ui/ui"

/** A quick load shows no skeleton. */
const SKELETON_DELAY_MS = 140

const LINES = ["w-[92%]", "w-[84%]", "w-[96%]", "w-[60%]", "w-[92%]", "w-[84%]"]

/** Lines in the place of a text, a document or a table. */
export const LinesSkeleton = ({toolbar = false}: {toolbar?: boolean}) => {
    const shown = useDelayedTrue(true, SKELETON_DELAY_MS)
    return (
        <div aria-busy className="flex min-h-0 flex-1 flex-col">
            {toolbar ? (
                <div className="h-10 shrink-0 border-0 border-b border-solid border-border-muted" />
            ) : null}
            {shown ? (
                <div className={`flex flex-col gap-2 ${toolbar ? "p-3" : "p-4"}`}>
                    {LINES.map((width, i) => (
                        <SkeletonBlock key={i} active={false} className={`h-2.5 ${width}`} />
                    ))}
                </div>
            ) : null}
        </div>
    )
}

const BLOCK = {
    page: "aspect-video h-auto w-full max-w-88",
    bar: "h-8 w-full",
}

/** A plain block in the place of an image, a page or a player. */
export const BlockSkeleton = ({shape}: {shape: keyof typeof BLOCK}) => {
    const shown = useDelayedTrue(true, SKELETON_DELAY_MS)
    return shown ? (
        <SkeletonBlock active={false} className={`rounded-sm ${BLOCK[shape]}`} />
    ) : null
}
