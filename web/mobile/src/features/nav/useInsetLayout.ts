import {insetLayoutEnabledAtom} from "@agenta/shared/state"
import {useIsExpandedWindow} from "@agenta/ui/hooks"
import {useAtomValue} from "jotai"

/** True when the page and the pane are cards. A narrower window has no docked sidebar to set them on. */
export const useInsetLayout = (): boolean => {
    const enabled = useAtomValue(insetLayoutEnabledAtom)
    const expanded = useIsExpandedWindow()
    return enabled && expanded
}
