/** Bytes that are here already: an error on them is not a failed fetch. */
export const isObjectUrl = (src: string): boolean => src.startsWith("blob:")
