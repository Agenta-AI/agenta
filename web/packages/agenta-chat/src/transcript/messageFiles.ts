import type {RenderItem} from "../model"

import type {MessageFile} from "./AttachmentChips"

/** The byte size the transcript replay records on an attachment part, when it has one. */
const recordedSize = (metadata: unknown): number | undefined => {
    if (typeof metadata !== "object" || metadata === null || !("agenta" in metadata))
        return undefined
    const {agenta} = metadata
    if (typeof agenta !== "object" || agenta === null || !("size" in agenta)) return undefined
    return typeof agenta.size === "number" ? agenta.size : undefined
}

/** The files of one message, in the order it carries them. */
export const messageFiles = (items: readonly RenderItem[]): MessageFile[] =>
    items.flatMap((item) =>
        item.kind === "files"
            ? item.parts.map((file) => ({
                  name: file.filename || file.mediaType || "attachment",
                  mediaType: file.mediaType ?? "",
                  src: file.url || undefined,
                  size: recordedSize(file.providerMetadata),
              }))
            : [],
    )
