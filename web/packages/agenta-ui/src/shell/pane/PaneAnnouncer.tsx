import {createContext, useCallback, useContext, useMemo, useState, type ReactNode} from "react"

export type PaneAnnounce = (text: string, priority?: "polite" | "assertive") => void

const silent: PaneAnnounce = () => {}
const PaneAnnounceContext = createContext<PaneAnnounce>(silent)

/** Speaks a line once through the pane's live region. Outside a pane it does nothing. */
export const usePaneAnnounce = (): PaneAnnounce => useContext(PaneAnnounceContext)

/** Two regions that are always in the tree: a region that arrives with its text says nothing. */
export function PaneAnnouncer({children}: {children: ReactNode}) {
    const [said, setSaid] = useState({polite: "", assertive: "", turn: 0})
    const announce = useCallback<PaneAnnounce>((text, priority = "polite") => {
        setSaid((prev) => ({
            polite: priority === "polite" ? text : "",
            assertive: priority === "assertive" ? text : "",
            turn: prev.turn + 1,
        }))
    }, [])
    // The same line twice is a new node, so it is read twice.
    const regions = useMemo(
        () => (
            <>
                <div role="status" aria-live="polite" className="sr-only">
                    <span key={said.turn}>{said.polite}</span>
                </div>
                <div aria-live="assertive" className="sr-only">
                    <span key={said.turn}>{said.assertive}</span>
                </div>
            </>
        ),
        [said],
    )
    return (
        <PaneAnnounceContext.Provider value={announce}>
            {children}
            {regions}
        </PaneAnnounceContext.Provider>
    )
}
