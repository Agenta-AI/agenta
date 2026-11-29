/**
 * The color of a run in a comparison, by its slot: its place in the creation order of the
 * compared runs, 0 to 4 (`useCompareOrder`), so a run has one color on every run page. The data colors `data-1` to `data-5` in order (COLOR-05), so a chip, a row marker and a bar of
 * one run match.
 */
export const compareColor = (slot: number) => `var(--data-${slot + 1})`
