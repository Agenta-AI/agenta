import {lazy, Suspense, type ComponentProps} from "react"

const Panel = lazy(() => import("./TracesColumnsPanel"))

/** The Columns panel, loaded the first time the Display menu or the gear opens it. */
export const LazyTracesColumnsPanel = (props: ComponentProps<typeof Panel>) => (
    <Suspense fallback={null}>
        <Panel {...props} />
    </Suspense>
)
