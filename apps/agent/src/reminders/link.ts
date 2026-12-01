import { platformOfThread } from "../chat/platforms";

/**
 * Builds a link to a message posted in a thread, such as a question card, for a reminder to point at, as the
 * thread's platform links it (`ChatPlatform.messageLink`).
 *
 * @param threadId The Chat SDK thread ID (Slack: `slack:<channel>:<thread_ts>`).
 * @param messageId The message's ID as the Chat SDK returned it on posting (Slack: its `ts`).
 * @returns The link, or `null` if the thread ID is not on a known platform.
 */
export function messageLink(
	threadId: string,
	messageId: string,
): string | null {
	return (
		platformOfThread(threadId)?.messageLink(threadId, messageId) ?? null
	);
}
