import {atom, useAtomValue} from "jotai"
import {unwrap} from "jotai/utils"

// A lazy import keeps package.json out of the first load.
const versionAtom = unwrap(atom(async () => (await import("../../../package.json")).version))

/** This app's version, as "v0.133.10"; undefined until it loads. */
export const useAppVersion = () => {
    const version = useAtomValue(versionAtom)
    return version ? `v${version}` : undefined
}
