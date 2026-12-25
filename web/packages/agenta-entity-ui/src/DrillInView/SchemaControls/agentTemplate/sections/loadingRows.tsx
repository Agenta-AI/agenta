import {Fragment, type ReactElement} from "react"

import {ListRowSkeleton} from "@agenta/ui/composed"

/** A section's rows while they load, one per expected row. The status is read with the first. */
export const loadingRows = (count: number, label: string): ReactElement[] =>
    Array.from({length: count}, (_, index) => (
        <Fragment key={`loading-${index}`}>
            <ListRowSkeleton index={index} />
            {index === 0 ? (
                <span role="status" className="sr-only">
                    {label}
                </span>
            ) : null}
        </Fragment>
    ))
