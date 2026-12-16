import {createContext, useContext} from "react"

import type {MessageFile} from "@agenta/chat/transcript"

import {cn} from "@/lib/utils"

import {EmbedFile} from "./EmbedFile"

/** Loads a file with the visitor's key; a plain URL cannot carry it. */
export const FileBlobContext = createContext<(fileId: string) => Promise<Blob>>(() =>
    Promise.reject(new Error("No visitor to load the file for")),
)

/** The files of one message in the widget. */
export const EmbedFileList = ({
    files,
    align,
}: {
    files: readonly MessageFile[]
    align: "start" | "end"
}) => {
    const fileBlob = useContext(FileBlobContext)
    return (
        <div className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}>
            {files.map((file, index) => (
                <EmbedFile
                    key={`${file.src}-${index}`}
                    url={file.src}
                    name={file.name}
                    mediaType={file.mediaType}
                    fileBlob={fileBlob}
                />
            ))}
        </div>
    )
}
