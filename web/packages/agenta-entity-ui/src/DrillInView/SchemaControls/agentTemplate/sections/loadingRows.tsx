import type {ReactElement} from "react"

import {ListRowSkeleton} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"

/** One row of a section while it loads. The first one also says so to a screen reader. */
export const LoadingRow = ({index, label}: {index: number; label: string}) => (
    <>
        <ListRowSkeleton index={index} />
        {index === 0 ? (
            <span role="status" className="sr-only">
                {label}
            </span>
        ) : null}
    </>
)

/** A section's rows while they load, one per expected row. */
export const loadingRows = (count: number, label: string): ReactElement[] =>
    Array.from({length: count}, (_, index) => (
        <LoadingRow key={`loading-${index}`} index={index} label={label} />
    ))

/** Names that load, in the line under a section on a phone. */
export const LoadingNames = () => <SkeletonBlock className="inline-block h-3 w-24 align-middle" />
