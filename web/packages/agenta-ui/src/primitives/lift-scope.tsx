import * as React from "react"

/** The size of the parts of a pane (`data-part-size`). */
type PartSize = "phone" | "narrow" | "regular"

const LiftScopeContext = React.createContext<PartSize | null>(null)

/** Around a surface whose kit controls centre their text by eye (`data-lift` in pane.css). */
function LiftScope({size, children}: {size: PartSize; children: React.ReactNode}) {
    return <LiftScopeContext.Provider value={size}>{children}</LiftScopeContext.Provider>
}

/** For an overlay, which is drawn outside the surface that opened it. On a phone it has its scale. */
function useLiftScope(): {"data-lift"?: ""; "data-part-size"?: "phone"} {
    const size = React.useContext(LiftScopeContext)
    if (size === null) return {}
    return size === "phone" ? {"data-lift": "", "data-part-size": "phone"} : {"data-lift": ""}
}

export {LiftScope, useLiftScope, type PartSize}
