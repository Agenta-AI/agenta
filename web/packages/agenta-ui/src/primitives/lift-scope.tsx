import * as React from "react"

interface LiftAttributes {
    "data-lift"?: ""
    "data-phone-scale"?: ""
}

const NONE: LiftAttributes = {}
const LIFT: LiftAttributes = {"data-lift": ""}
const PHONE: LiftAttributes = {"data-lift": "", "data-phone-scale": ""}

const LiftScopeContext = React.createContext(NONE)

/**
 * Around a surface whose kit controls centre their text by eye (`data-lift` in pane.css). `phone`:
 * what opens from it also takes the phone scale (`data-phone-scale` in pane-phone.css).
 */
function LiftScope({phone = false, children}: {phone?: boolean; children: React.ReactNode}) {
    return (
        <LiftScopeContext.Provider value={phone ? PHONE : LIFT}>
            {children}
        </LiftScopeContext.Provider>
    )
}

/** For an overlay, which is drawn outside the surface that opened it. */
function useLiftScope(): LiftAttributes {
    return React.useContext(LiftScopeContext)
}

export {LiftScope, useLiftScope}
