/** Cut a file name's base to `max` characters and keep its extension: "quarterly-financial-r….pdf". */
export const truncateFileName = (name: string, max: number): string => {
    const dot = name.lastIndexOf(".")
    const hasExt = dot > 0 && dot < name.length - 1
    const base = hasExt ? name.slice(0, dot) : name
    const ext = hasExt ? name.slice(dot) : ""
    if (base.length <= max) return name
    return `${base.slice(0, max)}…${ext}`
}

/** The short kind a file card names: "PDF", "PNG", "Folder". */
export const fileKindLabel = (name: string, mediaType: string): string => {
    const dot = name.lastIndexOf(".")
    if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase()
    const subtype = mediaType.split("/")[1]
    return subtype ? subtype.toUpperCase() : "FILE"
}
