import type { LocaleSource } from "../i18n/locale";
import { chatHistoryWords } from "./messages";
import {
	ChatHistoryError,
	type ThreadHistory,
	type ThreadHistoryReader,
	type ThreadPost,
} from "./types";

const DISCORD_API = "https://discord.com/api/v10";
// `discord:<guild>:<channel>:<thread>`. A conversation without the thread part is a whole channel or DM, which is
// not read: it is not a thread, and could be far longer than one.
const THREAD_ID = /^discord:(?:\d+|@me):(\d+):(\d+)$/;
// The API's own maximum for one page.
const PAGE_SIZE = 100;

const DEFAULT = 0;
const REPLY = 19;
const THREAD_STARTER_MESSAGE = 21;

interface DiscordMessage {
	id: string;
	type?: number;
	content?: string;
	timestamp?: string;
	author?: { id?: string; username?: string; global_name?: string | null };
}

/**
 * Reads the posts of a Discord thread (`discord:<guild>:<channel>:<thread>`) with the bot token: Get Channel
 * Messages of the thread, which Discord addresses as a channel of its own.
 *
 * A thread opened from a message keeps that message in the parent channel, under the thread's own ID, and only a
 * placeholder (type 21) in the thread; the message is read from the parent and put in the placeholder's place.
 * System messages (joins, pins, renames) are left out. Needs the bot's View Channel and Read Message History
 * permissions on the thread, and the Message Content intent, as the Gateway already does.
 *
 * @feature read_this_thread
 */
export class DiscordThreadHistory implements ThreadHistoryReader {
	readonly #botToken: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Discord API. `locale` is the language of the
	 *   reasons it throws.
	 */
	constructor(deps: {
		botToken: string;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#botToken = deps.botToken;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale;
	}

	/**
	 * Reads the thread's posts, oldest first.
	 *
	 * @throws {ChatHistoryError} When `threadId` is not a Discord thread, or Discord refuses or fails.
	 */
	async readThread(threadId: string, maxPosts: number): Promise<ThreadHistory> {
		const match = THREAD_ID.exec(threadId);
		if (match === null) {
			throw new ChatHistoryError(chatHistoryWords(this.#locale()).notThread);
		}
		const [, parentId, threadChannelId] = match;
		const thread = encodeURIComponent(threadChannelId);
		const messages: DiscordMessage[] = [];
		let after = "0";
		let shown = 0;
		for (;;) {
			const page = await this.#get<DiscordMessage[]>(
				`/channels/${thread}/messages?${new URLSearchParams({
					after,
					limit: String(PAGE_SIZE),
				})}`,
			);
			if (page === null) {
				throw new ChatHistoryError(
					chatHistoryWords(this.#locale()).discord.notFound,
				);
			}
			// Discord lists a page newest first whichever way it is paged.
			const sorted = [...page].sort(byId);
			messages.push(...sorted);
			shown += sorted.filter(isShown).length;
			if (page.length < PAGE_SIZE || shown > maxPosts) {
				break;
			}
			after = sorted[sorted.length - 1].id;
		}
		const posts: ThreadPost[] = [];
		for (const message of messages) {
			if (message.type === THREAD_STARTER_MESSAGE) {
				const starter = await this.#get<DiscordMessage>(
					`/channels/${encodeURIComponent(parentId)}/messages/${thread}`,
					{ missingIsNull: true },
				);
				if (starter !== null) {
					posts.push(toPost(starter));
				}
			} else if (isShown(message)) {
				posts.push(toPost(message));
			}
		}
		return {
			posts: posts.slice(0, maxPosts),
			truncated: posts.length > maxPosts,
		};
	}

	/**
	 * @returns The answer's JSON, or `null` when Discord answers 404, or also 403 with `missingIsNull`: a starter
	 *   message that was deleted, or lies in a parent the bot cannot read, leaves the rest of the thread readable.
	 */
	async #get<T>(
		path: string,
		options: { missingIsNull?: boolean } = {},
	): Promise<T | null> {
		const words = chatHistoryWords(this.#locale()).discord;
		let response: Response;
		try {
			response = await this.#fetch(`${DISCORD_API}${path}`, {
				headers: { Authorization: `Bot ${this.#botToken}` },
			});
		} catch (error) {
			console.error(`Discord GET ${path} could not be called`, error);
			throw new ChatHistoryError(words.unreachable);
		}
		if (
			response.status === 404 ||
			(response.status === 403 && options.missingIsNull === true)
		) {
			await response.body?.cancel();
			console.warn(`Discord GET ${path} answered ${response.status}`);
			return null;
		}
		if (response.status === 429) {
			await response.body?.cancel();
			throw new ChatHistoryError(words.rateLimited);
		}
		if (response.status === 403) {
			await response.body?.cancel();
			console.warn(`Discord GET ${path} answered 403`);
			throw new ChatHistoryError(words.forbidden);
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.warn(`Discord GET ${path} answered ${response.status}`);
			throw new ChatHistoryError(words.failed(response.status));
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Discord GET ${path} answered without JSON`);
			throw new ChatHistoryError(words.failed(response.status));
		}
	}
}

function isShown(message: DiscordMessage): boolean {
	return (
		message.type === undefined ||
		message.type === DEFAULT ||
		message.type === REPLY ||
		message.type === THREAD_STARTER_MESSAGE
	);
}

function byId(a: DiscordMessage, b: DiscordMessage): number {
	const left = BigInt(a.id);
	const right = BigInt(b.id);
	return left < right ? -1 : left > right ? 1 : 0;
}

function toPost(message: DiscordMessage): ThreadPost {
	return {
		authorId: nonEmpty(message.author?.id),
		authorName:
			nonEmpty(message.author?.global_name) ??
			nonEmpty(message.author?.username),
		text: message.content ?? "",
		postedAt: message.timestamp ?? "",
	};
}

function nonEmpty(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}
