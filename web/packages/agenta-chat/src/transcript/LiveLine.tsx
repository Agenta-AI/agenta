import {useEffect, useState} from "react"

import {formatElapsed} from "../hooks/useTurnClock"
import type {LiveSignal} from "../model/turnSignal"

import {SignalMark} from "./SignalMark"
import {SwapWords} from "./SwapWords"
import {useSignalText} from "./useSignalText"

/** A cold start's clock: it counts from the send, because no run line exists yet. */
const ColdClock = ({since}: {since: number}) => {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    return (
        <span className="shrink-0 tabular-nums">
            {formatElapsed(Math.max(0, now - since), {live: true})}
        </span>
    )
}

/** The one running signal at the lowest point of the turn. */
export const LiveLine = ({live, since}: {live: LiveSignal; since: number | null}) => {
    const {text, format} = useSignalText(live.words, since)
    return (
        <div
            role="status"
            className="flex h-6 min-w-0 items-center gap-2 text-label text-muted-foreground"
        >
            <SignalMark mark={live.mark} format={format} />
            <SwapWords text={text} />
            {live.clock && since !== null ? <ColdClock since={since} /> : null}
        </div>
    )
}
