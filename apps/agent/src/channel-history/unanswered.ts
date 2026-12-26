import type { ChannelHistory, ChannelPost, ChannelRead } from "./types";

/** A post that mentions someone who has not answered it, with the channel it is in. */
export interface UnansweredPost {
	channel: ChannelRead;
	post: ChannelPost;
}

/**
 * Finds the posts of the period that mention `userId` by name and that they have not answered: they posted nothing
 * after it in the same thread (a reply to a top-level post opens its thread) and put no reaction on it. A reply
 * after the period counts, as long as the read kept it (`period: "after"`). `@channel`, `@here`, `@everyone` and
 * user groups are not mentions by name and are not counted; neither are their own posts.
 *
 * Decided here rather than by the model, so that a post is never called answered or not by a guess.
 *
 * @param history What `ChannelHistoryReader.read` returned for the period, read without `authorId`.
 * @param userId The platform's user ID of the person, as mentions write it (`<@U0123>`).
 * @returns The posts, by channel in the order read, oldest first within a channel.
 * @feature channel_history
 */
export function unansweredMentions(
	history: ChannelHistory,
	userId: string,
): UnansweredPost[] {
	const mention = new RegExp(`<@${escapeRegExp(userId)}(?:\\|[^>]*)?>`);
	return history.channels.flatMap((channel) =>
		channel.posts.flatMap((post, index) => {
			if (
				post.period !== "during" ||
				post.authorId === userId ||
				!mention.test(post.text) ||
				post.reactions.some((reaction) => reaction.userIds.includes(userId))
			) {
				return [];
			}
			const thread = post.threadId ?? post.id;
			const answered = channel.posts
				.slice(index + 1)
				.some(
					(later) =>
						later.authorId === userId &&
						(later.threadId ?? later.id) === thread,
				);
			return answered ? [] : [{ channel, post }];
		}),
	);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
