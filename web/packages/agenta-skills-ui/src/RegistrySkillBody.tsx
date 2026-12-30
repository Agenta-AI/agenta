import {lazy, Suspense} from "react"

import type {RegistrySkillBodyProps} from "@agenta/editor/drill-in"
import {SkillViewSkeleton} from "@agenta/entity-ui/drill-in"

const Body = lazy(() => import("./RegistrySkillViewBody"))

/** The registry skill body, loaded on first open. */
export const RegistrySkillBody = (props: RegistrySkillBodyProps) => (
    <Suspense fallback={<SkillViewSkeleton meta />}>
        <Body {...props} />
    </Suspense>
)
