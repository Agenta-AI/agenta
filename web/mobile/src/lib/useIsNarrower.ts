import {useLayoutEffect, useState} from "react"

/** True while the element given to the ref is under `width` px wide. */
export const useIsNarrower = (
    width: number,
): [narrower: boolean, ref: (element: HTMLElement | null) => void] => {
    const [element, setElement] = useState<HTMLElement | null>(null)
    const [narrower, setNarrower] = useState(false)
    useLayoutEffect(() => {
        if (!element) return
        const read = () => setNarrower(element.offsetWidth < width)
        read()
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(read)
        observer.observe(element)
        return () => observer.disconnect()
    }, [element, width])
    return [narrower, setElement]
}
