import {useState} from "react"

import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {useSetAtom} from "jotai"

import {ImageCard} from "./ImageCard"
import {mediaViewerAtom} from "./MediaViewer"

const fileNameOf = (src: string): string => {
    if (src.startsWith("data:")) return ""
    const last = src.split(/[?#]/)[0].split("/").pop() ?? ""
    try {
        return decodeURIComponent(last)
    } catch {
        return last
    }
}

/** A picture an answer links to by its URL. */
export const WebImage = ({src, alt}: {src?: string; alt?: string}) => {
    const t = useT(drivePreviewCatalog)
    const openViewer = useSetAtom(mediaViewerAtom)
    const [failed, setFailed] = useState<string | null>(null)
    const name = (src && fileNameOf(src)) || alt?.trim() || t("entityUi.drivePreview.image")
    return (
        <ImageCard
            name={name}
            src={src}
            failed={!src || failed === src}
            onError={() => setFailed(src ?? null)}
            onRetry={() => setFailed(null)}
            onExpand={
                src
                    ? () =>
                          openViewer({
                              items: [
                                  {
                                      key: src,
                                      name,
                                      mediaType: "image/*",
                                      source: {kind: "url", url: src},
                                  },
                              ],
                              index: 0,
                          })
                    : undefined
            }
        />
    )
}
