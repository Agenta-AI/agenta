import type {SessionStream} from "@agenta/entities/session"

/**
 * When a session was last active. `updated_at` stays empty until the first heartbeat or edit, so
 * a new session falls back to its creation time, as the server's last-activity sort does.
 */
export const sessionActivityAt = (
    row: Pick<SessionStream, "updated_at" | "created_at">,
): string | null => row.updated_at ?? row.created_at ?? null
