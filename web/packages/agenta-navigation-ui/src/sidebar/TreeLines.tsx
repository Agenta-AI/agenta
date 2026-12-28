import type {SidebarSessionItem} from "@agenta/navigation/sidebar"

type TreeColumns = NonNullable<SidebarSessionItem["tree"]>["row"]["columns"]

/** The indent of one level. */
export const TREE_STEP = 16
/** The first line's place in the row, and how far a branch reaches to its name. */
const LINE_X = 14
const BRANCH = 8

/** The lines from a session to the sessions it started: one gray, with a rounded branch. */
export const TreeLines = ({columns}: {columns: TreeColumns}) =>
    columns.map(({guide}, level) => {
        if (guide === "none") return null
        const left = LINE_X + level * TREE_STEP
        const line = "pointer-events-none absolute border-0 border-solid border-border-strong/50"
        return (
            <span key={level} aria-hidden data-tree-line={guide}>
                {guide === "elbow" ? null : (
                    <span className={`${line} -top-0.5 bottom-0 border-l`} style={{left}} />
                )}
                {guide === "pipe" ? null : (
                    <span
                        className={`${line} -top-0.5 h-[calc(50%+2px)] rounded-bl-sm border-b border-l`}
                        style={{left, width: BRANCH}}
                    />
                )}
            </span>
        )
    })
