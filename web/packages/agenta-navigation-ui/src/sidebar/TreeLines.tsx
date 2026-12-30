import type {SidebarSessionItem} from "@agenta/navigation/sidebar"

type TreeColumns = NonNullable<SidebarSessionItem["tree"]>["row"]["columns"]

/** The indent of one level. */
export const TREE_STEP = 16
/** How far a branch reaches to its name. The first line's place in the row is in `sidebar.css`. */
const BRANCH = 8

/** The lines from a session to the sessions it started: one gray, with a rounded branch. */
export const TreeLines = ({columns}: {columns: TreeColumns}) =>
    columns.map(({guide}, level) => {
        if (guide === "none") return null
        const left = `calc(var(--sb-tree-x) + ${level * TREE_STEP}px)`
        const line = "pointer-events-none absolute border-0 border-solid border-border-strong/50"
        return (
            <span key={level} aria-hidden data-tree-line={guide}>
                {guide === "elbow" ? null : (
                    <span
                        className={`${line} -top-[var(--sb-gap)] bottom-0 border-l`}
                        style={{left}}
                    />
                )}
                {guide === "pipe" ? null : (
                    <span
                        className={`${line} -top-[var(--sb-gap)] h-[calc(50%+var(--sb-gap))] rounded-bl-sm border-b border-l`}
                        style={{left, width: BRANCH}}
                    />
                )}
            </span>
        )
    })
