import {lazy, Suspense} from "react"

import type {RegistrySkillParams} from "@agenta/editor/drill-in"
import {SkillViewSkeleton} from "@agenta/entity-ui/drill-in"
import type {ViewProps} from "@agenta/ui/view-stack"

const Body = lazy(() => import("./RegistrySkillViewBody"))

/** The registry skill body, loaded on first open. */
export const RegistrySkillBody = (props: ViewProps<RegistrySkillParams>) => (
    <Suspense fallback={<SkillViewSkeleton meta />}>
        <Body {...props} />
    </Suspense>
)
