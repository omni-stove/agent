import { parsePlatform } from "../users/registry";

/**
 * Builds a link to a message posted in a thread, such as a question card, for a reminder to point at.
 *
 * The Slack link goes through slack.com/archives, as the thread links do (see `parseThreadId`), because the
 * workspace's domain is not part of the IDs. `thread_ts` opens the reply inside its thread.
 *
 * @param threadId The Chat SDK thread ID (Slack: `slack:<channel>:<thread_ts>`).
 * @param messageId The message's ID as the Chat SDK returned it on posting (Slack: its `ts`).
 * @returns The link, or `null` if the thread ID is not on a known platform.
 */
export function messageLink(
	threadId: string,
	messageId: string,
): string | null {
	const [platformName, channelId, threadTs] = threadId.split(":");
	const platform =
		platformName === undefined ? null : parsePlatform(platformName);
	if (platform === null || !channelId || !threadTs || messageId === "") {
		return null;
	}
	switch (platform) {
		case "slack": {
			const channel = encodeURIComponent(channelId);
			const query = new URLSearchParams({
				thread_ts: threadTs,
				cid: channelId,
			});
			return `https://slack.com/archives/${channel}/p${messageId.replace(".", "")}?${query}`;
		}
	}
}
