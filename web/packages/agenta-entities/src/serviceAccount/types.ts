/** A non-human member of one project, with one role. Its id is also its actor id. */
export interface ServiceAccount {
    id: string
    name: string
    description?: string | null
    role: string
    key_count: number
    created_at?: string | null
    updated_at?: string | null
    created_by_id?: string | null
    updated_by_id?: string | null
}

/** A key of a service account, without its secret. Deleted by `id`; it has no last use. */
export interface ServiceAccountKey {
    id: string
    prefix: string
    created_at?: string | null
    expires_at?: string | null
}

export interface ServiceAccountInput {
    name: string
    description?: string | null
    role: string
}
