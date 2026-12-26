/** A file staged for upload before it is sent. */
export interface PendingAttachment {
    file: File
    uid: string
    name: string
}

/**
 * A file moving through (or done with) the upload pipeline. Only the fields the pipeline reads.
 */
export interface StagedUpload<TResponse = unknown> {
    /** Unique per staged ROW (the tray's React key, remove/retry handle, upload idempotency key). */
    uid: string
    name: string
    status?: "uploading" | "done" | "error"
    /** Upload progress 0–100 while `status === "uploading"`. */
    percent?: number
    /** The live browser File backing the row (absent on replayed/serialized entries). */
    originFileObj?: File
    /** Server response once the upload settled. */
    response?: TResponse
    error?: unknown
    /** Mirror of the File's media type/size, for rows whose blob is gone. */
    type?: string
    size?: number
}
