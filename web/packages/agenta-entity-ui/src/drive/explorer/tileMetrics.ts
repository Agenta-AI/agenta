export const GRID_COLUMNS = {pane: 3, page: 4} as const
export const GRID_GAP = 8
/** 8 + 56 of picture + 6 + 18 of name + 16 of meta (18 on a phone) + 8. */
export const tileHeight = (touch: boolean) => (touch ? 114 : 112)
/** The progress bar and its space. */
export const TILE_PROGRESS_HEIGHT = 14
