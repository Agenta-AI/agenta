import * as React from "react"

const LiftScopeContext = React.createContext(false)

/** Around a surface whose kit controls centre their text by eye (`data-lift` in pane.css). */
function LiftScope({children}: {children: React.ReactNode}) {
    return <LiftScopeContext.Provider value>{children}</LiftScopeContext.Provider>
}

/** For an overlay, which is drawn outside the surface that opened it. */
function useLiftScope(): {"data-lift"?: ""} {
    return React.useContext(LiftScopeContext) ? {"data-lift": ""} : {}
}

export {LiftScope, useLiftScope}
