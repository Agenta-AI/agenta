import {useIsCompactWindow} from "../../foundation/hooks/useWindowMatch"

/** True when a dock draws its phone layout (below 640px). False while the page hydrates. */
export const useDockPhone = (): boolean => useIsCompactWindow()
