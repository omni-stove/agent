import type { LocaleSource } from "../i18n/locale";
import { chatHistoryWords } from "./messages";
import {
	ChatHistoryError,
	type ThreadHistory,
	type ThreadHistoryReader,
	type ThreadPost,
} from "./types";

const SLACK_API = "https://slack.com/api/";
// Slack's channel IDs and `ts` values never contain a colon; a DM's top level (`slack:D…:`) has no thread to read.
const THREAD_ID = /^slack:([A-Z0-9]+):(\d+\.\d+)$/;
// Slack recommends no more than 200 per page of `conversations.replies`.
const PAGE_SIZE = 200;

interface SlackPage {
	ok: boolean;
	error?: string;
	has_more?: boolean;
	response_metadata?: { next_cursor?: string };
}

interface SlackMessage {
	ts?: string;
	text?: string;
	user?: string;
	bot_id?: string;
	username?: string;
	bot_profile?: { name?: string };
}

interface SlackUser {
	name?: string;
	real_name?: string;
	profile?: { display_name?: string; real_name?: string };
}

/**
 * Reads the posts of a Slack thread (`slack:<channel>:<thread_ts>`) with the bot token: `conversations.replies`
 * for the posts, and `users.info` for the names of their posters.
 *
 * Needs the Bot scopes `channels:history` and `groups:history`, and `users:read` for the names; a name that cannot
 * be looked up is left `null` rather than failing the read.
 */
export class SlackThreadHistory implements ThreadHistoryReader {
	readonly #botToken: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Slack API. `locale` is the language of the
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
	 * Reads the thread's first post and its replies, oldest first.
	 *
	 * @throws {ChatHistoryError} When `threadId` is not a Slack thread, or Slack refuses or fails.
	 */
	async readThread(
		threadId: string,
		maxPosts: number,
	): Promise<ThreadHistory> {
		const match = THREAD_ID.exec(threadId);
		if (match === null) {
			throw new ChatHistoryError(chatHistoryWords(this.#locale()).notThread);
		}
		const [, channelId, threadTs] = match;
		const messages: SlackMessage[] = [];
		let cursor = "";
		let hasMore = false;
		do {
			const page = await this.#call<SlackPage & { messages?: SlackMessage[] }>(
				"conversations.replies",
				{
					channel: channelId,
					ts: threadTs,
					limit: String(Math.min(PAGE_SIZE, maxPosts + 1)),
					cursor,
				},
			);
			messages.push(...(page.messages ?? []));
			cursor = page.response_metadata?.next_cursor ?? "";
			hasMore = page.has_more === true || cursor !== "";
		} while (cursor !== "" && messages.length <= maxPosts);
		const kept = messages.slice(0, maxPosts);
		const names = await this.#userNames(
			kept.flatMap((message) =>
				typeof message.user === "string" ? [message.user] : [],
			),
		);
		return {
			posts: kept.map((message) => toPost(message, names)),
			truncated: messages.length > kept.length || hasMore,
		};
	}

	async #userNames(userIds: readonly string[]): Promise<Map<string, string>> {
		const names = new Map<string, string>();
		await Promise.all(
			[...new Set(userIds)].map(async (userId) => {
				const name = await this.#userName(userId);
				if (name !== null) {
					names.set(userId, name);
				}
			}),
		);
		return names;
	}

	async #userName(userId: string): Promise<string | null> {
		try {
			const response = await this.#fetch(
				`${SLACK_API}users.info?${new URLSearchParams({ user: userId })}`,
				{ headers: { Authorization: `Bearer ${this.#botToken}` } },
			);
			const body = (await response.json()) as SlackPage & {
				user?: SlackUser;
			};
			if (!body.ok || body.user === undefined) {
				console.warn(
					`Slack users.info failed: ${body.error ?? "no user"} (${response.status})`,
				);
				return null;
			}
			const { user } = body;
			return (
				nonEmpty(user.profile?.display_name) ??
				nonEmpty(user.profile?.real_name) ??
				nonEmpty(user.real_name) ??
				nonEmpty(user.name)
			);
		} catch (error) {
			console.warn("Slack users.info could not be called", error);
			return null;
		}
	}

	async #call<T extends SlackPage>(
		method: string,
		params: Record<string, string>,
	): Promise<T> {
		const words = chatHistoryWords(this.#locale()).slack;
		const query = new URLSearchParams(
			Object.entries(params).filter(([, value]) => value !== ""),
		);
		let response: Response;
		try {
			response = await this.#fetch(`${SLACK_API}${method}?${query}`, {
				headers: { Authorization: `Bearer ${this.#botToken}` },
			});
		} catch (error) {
			console.error(`Slack ${method} could not be called`, error);
			throw new ChatHistoryError(words.unreachable);
		}
		if (response.status === 429) {
			await response.body?.cancel();
			throw new ChatHistoryError(words.rateLimited);
		}
		let body: T;
		try {
			body = (await response.json()) as T;
		} catch {
			console.error(`Slack ${method} answered ${response.status} without JSON`);
			throw new ChatHistoryError(words.noAnswer(response.status));
		}
		if (!body.ok) {
			const error = body.error ?? "unknown_error";
			console.warn(`Slack ${method} failed: ${error}`);
			if (error === "ratelimited") {
				throw new ChatHistoryError(words.rateLimited);
			}
			const reasons: Readonly<Record<string, string>> = words.reasons;
			throw new ChatHistoryError(
				Object.hasOwn(reasons, error) ? reasons[error] : words.failed(error),
			);
		}
		return body;
	}
}

function toPost(
	message: SlackMessage,
	names: ReadonlyMap<string, string>,
): ThreadPost {
	const userId = nonEmpty(message.user);
	const seconds = Number(message.ts);
	return {
		authorId: userId ?? nonEmpty(message.bot_id),
		authorName:
			userId !== null
				? (names.get(userId) ?? null)
				: (nonEmpty(message.bot_profile?.name) ?? nonEmpty(message.username)),
		text: typeof message.text === "string" ? message.text : "",
		postedAt:
			typeof message.ts === "string" && Number.isFinite(seconds)
				? new Date(seconds * 1000).toISOString()
				: "",
	};
}

function nonEmpty(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}
