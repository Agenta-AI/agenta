/** Draws a file's body under what it puts in the explorer's header: its actions and its More rows. */
import {useState, type ReactNode} from "react"

import {DriveBodyChromeProvider, PLAIN_CHROME, type DriveBodyChrome} from "../../src/drive/openFile"

export const UnderHeader = ({children}: {children: ReactNode}) => {
    const [chrome, setChrome] = useState<DriveBodyChrome>(PLAIN_CHROME)
    return (
        <DriveBodyChromeProvider onChange={setChrome}>
            <header>
                {[...chrome.actions, ...chrome.menu].map(({key, label, onSelect}) => (
                    <button key={key} type="button" onClick={() => onSelect?.()}>
                        {label}
                    </button>
                ))}
                {chrome.readOnlyReason ? <p>{chrome.readOnlyReason}</p> : null}
            </header>
            {children}
        </DriveBodyChromeProvider>
    )
}
