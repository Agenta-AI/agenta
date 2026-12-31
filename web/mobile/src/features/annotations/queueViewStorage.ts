/** Keys of the sizes the queue keeps per browser (helpers in `@/lib/storedSize`). */
export const PANEL_WIDTH_KEY = "agenta:annotation-queue:panel-width"
/** A note's height, per evaluator field; every annotation form keeps it. */
export const noteHeightKey = (slug: string, fieldKey: string) =>
    `agenta:annotation:note-height:${slug}:${fieldKey}`
