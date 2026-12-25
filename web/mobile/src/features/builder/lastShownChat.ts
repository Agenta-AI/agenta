/**
 * The chat the Builder panel last showed, per user and project. A remount of the panel for the
 * same subject (a move between a session and an agent page) shows it again instead of running the
 * open rule, so a new chat with a draft is not lost (design D6). Another subject runs the rule.
 * "Swap with the chat" writes it before it navigates, so the panel opens on the swapped chat.
 */
const lastShownChat = new Map<string, {subject: string; builderSessionId: string}>()

export const readLastShownChat = (userId: string, projectId: string) =>
    lastShownChat.get(`${userId}:${projectId}`) ?? null

/** `subject` is the panel's subject key (`subjectKey`): an agent's bare id. */
export const setLastShownChat = (
    userId: string,
    projectId: string,
    subject: string,
    builderSessionId: string,
) => {
    lastShownChat.set(`${userId}:${projectId}`, {subject, builderSessionId})
}
