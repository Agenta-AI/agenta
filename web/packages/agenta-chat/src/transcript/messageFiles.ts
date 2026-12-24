import {filePartSize} from "../assets"
import type {RenderItem} from "../model"

import type {MessageFile} from "./AttachmentChips"

/** The files of one message, in the order it carries them. */
export const messageFiles = (items: readonly RenderItem[]): MessageFile[] =>
    items.flatMap((item) =>
        item.kind === "files"
            ? item.parts.map((file) => ({
                  name: file.filename || file.mediaType || "attachment",
                  mediaType: file.mediaType ?? "",
                  src: file.url || undefined,
                  size: filePartSize(file),
              }))
            : [],
    )
