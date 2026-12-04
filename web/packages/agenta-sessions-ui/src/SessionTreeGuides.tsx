import {memo, useEffect, useRef, type CSSProperties} from "react"

import type {SessionTreeColumn, SessionTreePiece, SessionTreePulse} from "@agenta/sessions/tree"
import clsx from "clsx"

/**
 * Where the guides sit in one kind of row, in px from the positioned box that holds them.
 * `start` is the first column's left edge, `step` the indent of one level, `trunk` the line's x
 * inside a column, `reach` where the bend stops, `gap` the space after it before the content.
 * `bleedTop`/`bleedBottom` carry the line across the gap to the next row. `mark` is the height of
 * the row's icon: a parent's line starts under it. 0 for a row with no icon. `overlap` runs the
 * lines that far under a filled icon, so no gap shows at its edge; 0 for a hollow one.
 */
export interface SessionTreeGeometry {
    start: number
    step: number
    trunk: number
    reach: number
    gap: number
    bleedTop: number
    bleedBottom: number
    mark: number
    overlap: number
}

/** The three lists that draw a session tree. Each matches its row's padding, Mark and gap. */
export const SESSION_TREE_GEOMETRY = {
    /** Sidebar rows: 28px, `px-2`, no icon, 4px apart. */
    rail: {
        start: 8,
        step: 16,
        trunk: 6,
        reach: 15,
        gap: 2,
        bleedTop: 2,
        bleedBottom: 2,
        mark: 0,
        overlap: 0,
    },
    /** Menu rows (`SessionCardList` compact): 32px, a 16px icon at 8px, 4px below. */
    menu: {
        start: 8,
        step: 16,
        trunk: 8,
        reach: 18,
        gap: 0,
        bleedTop: 0,
        bleedBottom: 4,
        mark: 16,
        overlap: 2,
    },
    /** Table rows: the guides sit in the session cell, around its 24px Mark; `py-1`, 4px below. */
    table: {
        start: 0,
        step: 24,
        trunk: 12,
        reach: 25,
        gap: 0,
        bleedTop: 4,
        bleedBottom: 8,
        mark: 24,
        overlap: 2,
    },
    /** Table rows led by an 8px status dot, 10px before the title (the agent's activity). */
    dotTable: {
        start: 0,
        step: 18,
        trunk: 4,
        reach: 18,
        gap: 0,
        bleedTop: 4,
        bleedBottom: 8,
        mark: 8,
        overlap: 0,
    },
} satisfies Record<string, SessionTreeGeometry>

/** The left padding that puts a row's content after its guides. */
export const sessionTreeIndent = (geometry: SessionTreeGeometry, depth: number): number =>
    depth === 0 ? 0 : geometry.step * depth + geometry.gap

const BEND = 6
/** The light's speed along a talking line, the pause before it runs again, and its length. */
const PULSE_SPEED_PX_PER_S = 140
const PULSE_REST_MS = 900
const PULSE_BAND_PX = 16
/** A report (a pulse up) runs once and must end while it shows (`SESSION_TREE_REPORT_MS`). */
const PULSE_REPORT_TRAVEL_MS = 1600

const reducedMotion = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches

/**
 * One piece's share of a talking line's light. The line is cut into pieces, one or two per
 * row, but the light is one: every piece measures the whole line on screen (its peers share the
 * edge and the x), and runs the same band on the same clock, showing only the part that crosses
 * it. So the light moves at one speed from end to end, whatever the cut. The bend fades as the
 * light turns into the child.
 */
const PulseLight = ({
    pulse,
    straight,
    style,
    className,
}: {
    pulse: SessionTreePulse
    straight: boolean
    style: CSSProperties
    className: string
}) => {
    const box = useRef<HTMLSpanElement>(null)
    const band = useRef<HTMLSpanElement>(null)
    useEffect(() => {
        const self = box.current
        const target = straight ? band.current : self
        if (!self || !target || typeof target.animate !== "function" || reducedMotion()) return
        const rect = self.getBoundingClientRect()
        const peers = Array.from(
            document.querySelectorAll<HTMLElement>("[data-session-tree-pulse]"),
        ).filter(
            (peer) =>
                peer.dataset.sessionTreePulse === pulse.edge &&
                Math.abs(peer.getBoundingClientRect().left - rect.left) <= 1,
        )
        const tops = peers.map((peer) => peer.getBoundingClientRect().top)
        const bottoms = peers.map((peer) => peer.getBoundingClientRect().bottom)
        const start = Math.min(rect.top, ...tops)
        const end = Math.max(rect.bottom, ...bottoms)
        const up = pulse.edge.endsWith(":up")
        const length = end - start + PULSE_BAND_PX
        const speed = up
            ? Math.max(PULSE_SPEED_PX_PER_S, length / (PULSE_REPORT_TRAVEL_MS / 1000))
            : PULSE_SPEED_PX_PER_S
        const travel = length / (speed / 1000)
        const period = up ? travel : travel + PULSE_REST_MS
        const share = travel / period
        // The band's top, relative to this piece, at the start and at the end of its run.
        const first = start - PULSE_BAND_PX - rect.top
        const last = end - rect.top
        const [from, to] = up ? [last, first] : [first, last]
        const keyframes: Keyframe[] = straight
            ? [
                  {transform: `translateY(${from}px)`, offset: 0},
                  {transform: `translateY(${to}px)`, offset: share},
                  {transform: `translateY(${to}px)`, offset: 1},
              ]
            : (() => {
                  // When the light reaches the bend, and when it has passed it.
                  const reach = up ? 0 : (rect.top - start) / (end - start + PULSE_BAND_PX)
                  const pass = up
                      ? (rect.bottom - rect.top + PULSE_BAND_PX) / (end - start + PULSE_BAND_PX)
                      : 1
                  const lit = (value: number) => Math.min(1, Math.max(0, value * share))
                  return [
                      {opacity: up ? 1 : 0, offset: 0},
                      {opacity: up ? 1 : 0, offset: lit(reach)},
                      {opacity: 1, offset: lit(up ? reach : pass)},
                      {opacity: 0, offset: Math.min(1, lit(pass) + 0.12)},
                      {opacity: 0, offset: 1},
                  ]
              })()
        const animation = target.animate(keyframes, {
            duration: period,
            iterations: up ? 1 : Infinity,
            easing: "linear",
        })
        // A talk loops on one clock from 0. A report starts now: every piece of its line mounts in
        // the same frame, so they share this time.
        animation.startTime = up ? ((document.timeline.currentTime as number | null) ?? 0) : 0
        return () => animation.cancel()
    }, [pulse.count, pulse.edge, pulse.index, straight])

    if (!straight)
        return (
            <span
                ref={box}
                aria-hidden
                data-session-tree-pulse={pulse.edge}
                className={className}
                style={{...style, opacity: 0}}
            />
        )
    return (
        <span
            ref={box}
            aria-hidden
            data-session-tree-pulse={pulse.edge}
            className={className}
            style={style}
        >
            <span
                ref={band}
                className="absolute left-0 top-0 w-px"
                style={{
                    height: PULSE_BAND_PX,
                    transform: `translateY(-${PULSE_BAND_PX}px)`,
                    background:
                        "linear-gradient(to bottom, transparent, currentColor 50%, transparent)",
                }}
            />
        </span>
    )
}

type Part = "top" | "bottom" | "bend" | "drop"

/** A column as drawn: the model's columns, plus the parent's drop in its own column. */
type GuideColumn = SessionTreeColumn & {drop?: SessionTreePiece | null}

const LINE = "absolute w-px bg-current"
const BEND_LINE =
    "absolute box-border border-0 border-b border-l border-solid border-current rounded-bl-[6px]"

/** One piece's box inside its column. */
const partStyle = (
    part: Part,
    column: Pick<SessionTreeColumn, "guide">,
    geometry: SessionTreeGeometry,
): CSSProperties => {
    // The row's middle, inside a column that reaches `bleedTop` above and `bleedBottom` below it.
    const shift = (geometry.bleedTop - geometry.bleedBottom) / 2
    const mid = `calc(50% + ${shift}px)`
    if (part === "drop")
        return {
            left: geometry.trunk,
            top: `calc(50% + ${shift + geometry.mark / 2 - geometry.overlap}px)`,
            bottom: 0,
        }
    if (part === "bend")
        return {
            left: geometry.trunk,
            top: `calc(50% + ${shift - BEND}px)`,
            width: geometry.reach - geometry.trunk,
            height: BEND,
        }
    if (part === "bottom") return {left: geometry.trunk, top: mid, bottom: 0}
    const turns = column.guide === "elbow"
    return {left: geometry.trunk, top: 0, height: turns ? `calc(50% + ${shift - BEND}px)` : mid}
}

const partClass = (part: Part) => (part === "bend" ? BEND_LINE : LINE)

const PARTS: Part[] = ["top", "bottom", "bend", "drop"]

/**
 * The guides of one row of a session tree, drawn in the row's positioned box. The plain line and
 * the lineage line are two layers whose opacity sits on the layer, so pieces that meet never draw
 * darker. A pulse lights the pieces of a talking line one after the other.
 */
export const SessionTreeGuides = memo(function SessionTreeGuides({
    columns,
    drop,
    depth,
    geometry,
}: {
    columns: readonly SessionTreeColumn[]
    /** The parent's line under its icon, in the column of its children (`depth`). */
    drop: SessionTreePiece | null
    depth: number
    geometry: SessionTreeGeometry
}) {
    // A row with no icon needs no drop: its children's line starts at the row's edge.
    const dropColumn: GuideColumn | null =
        drop && geometry.mark > 0
            ? {guide: "pipe", top: null, bottom: null, bend: null, drop}
            : null
    const all: readonly GuideColumn[] = dropColumn ? [...columns, dropColumn] : columns
    if (all.length === 0) return null
    return (
        <>
            {all.map((column, index) => {
                if (column.guide === "none") return null
                const box: CSSProperties = {
                    left: geometry.start + geometry.step * (column === dropColumn ? depth : index),
                    width: geometry.step,
                    top: -geometry.bleedTop,
                    bottom: -geometry.bleedBottom,
                }
                const pieces = PARTS.map((part) => [part, column[part] ?? null] as const).filter(
                    (entry): entry is readonly [Part, SessionTreePiece] => entry[1] !== null,
                )
                const layer = (tone: SessionTreePiece["tone"]) =>
                    pieces
                        .filter(([, piece]) => piece.tone === tone)
                        .map(([part]) => (
                            <span
                                key={part}
                                className={partClass(part)}
                                style={partStyle(part, column, geometry)}
                            />
                        ))
                return (
                    <span
                        key={column === dropColumn ? "drop" : index}
                        aria-hidden
                        data-session-tree-guide={column === dropColumn ? "drop" : column.guide}
                        className="pointer-events-none absolute"
                        style={box}
                    >
                        <span className="absolute inset-0 text-border-strong opacity-45 dark:opacity-65">
                            {layer("base")}
                        </span>
                        <span className="absolute inset-0 text-foreground opacity-60">
                            {layer("lineage")}
                        </span>
                        {pieces.flatMap(([part, piece]) =>
                            piece.pulses.map((pulse) => (
                                <PulseLight
                                    key={`${part}:${pulse.edge}`}
                                    pulse={pulse}
                                    straight={part !== "bend"}
                                    className={
                                        part === "bend"
                                            ? clsx(BEND_LINE, "text-foreground")
                                            : "absolute w-px overflow-hidden text-foreground"
                                    }
                                    style={partStyle(part, column, geometry)}
                                />
                            )),
                        )}
                    </span>
                )
            })}
        </>
    )
})
