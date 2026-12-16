import type { LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import { chatSearchWords } from "./messages";
import {
	ChatSearchError,
	type ChatSearchHit,
	type ChatSearchQuery,
	clipHitText,
	dayBounds,
	type MessageSearcher,
} from "./types";

const SEARCH_URL = "https://slack.com/api/assistant.search.context";
// The API's own maximum; the per-user limit of about 10 calls a minute rules out reading further pages.
const LIMIT = 20;

interface SearchResponse {
	ok: boolean;
	error?: string;
	results?: { messages?: unknown[] };
}

/**
 * Searches the posts of the Slack workspace's public channels with Slack's Real-time Search API
 * (`assistant.search.context`), with the bot token and the `action_token` of the requester's post, so that Slack
 * runs the search as that user. It returns at most {@link LIMIT} posts.
 *
 * Only public channels are searched: a bot token can be granted `search:read.public` alone, and every member of the
 * workspace may read its public channels. Needs the Bot scope `search:read.public`, and the event subscription
 * `app_mention`, whose events carry the `action_token`.
 *
 * @feature search_messages
 */
export class SlackMessageSearch implements MessageSearcher {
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
	 * Searches messages for `query`.
	 *
	 * @throws {ChatSearchError} When `requester` is not a Slack user, there is no `actionToken`, or Slack refuses or
	 *   fails.
	 */
	async search(
		query: ChatSearchQuery,
		requester: ChatUser,
		actionToken: string | null,
	): Promise<ChatSearchHit[]> {
		const words = chatSearchWords(this.#locale()).slack;
		if (requester.platform !== "slack") {
			throw new ChatSearchError(words.slackUsersOnly);
		}
		if (actionToken === null) {
			throw new ChatSearchError(words.noActionToken);
		}
		const { from, until } = dayBounds(query);
		const params = new URLSearchParams({
			query: query.text,
			action_token: actionToken,
			channel_types: "public_channel",
			content_types: "messages",
			limit: String(LIMIT),
			sort: query.sort === "newest" ? "timestamp" : "score",
			sort_dir: "desc",
		});
		if (from !== null) {
			// Slack does not say whether `after` is inclusive; a second earlier keeps a post at midnight either way.
			params.set("after", String(Math.floor(from / 1000) - 1));
		}
		if (until !== null) {
			params.set("before", String(Math.floor(until / 1000)));
		}
		const body = await this.#call(params);
		return (body.results?.messages ?? []).flatMap((message) => {
			const hit = toHit(message);
			return hit === null ? [] : [hit];
		});
	}

	async #call(params: URLSearchParams): Promise<SearchResponse> {
		const words = chatSearchWords(this.#locale()).slack;
		let response: Response;
		try {
			response = await this.#fetch(SEARCH_URL, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${this.#botToken}`,
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: params,
			});
		} catch (error) {
			console.error(
				"Slack assistant.search.context could not be called",
				error,
			);
			throw new ChatSearchError(words.unreachable);
		}
		if (response.status === 429) {
			await response.body?.cancel();
			throw new ChatSearchError(words.reasons.ratelimited);
		}
		let body: SearchResponse;
		try {
			body = (await response.json()) as SearchResponse;
		} catch {
			console.error(
				`Slack assistant.search.context answered ${response.status} without JSON`,
			);
			throw new ChatSearchError(words.noAnswer(response.status));
		}
		if (!body.ok) {
			const error = body.error ?? "unknown_error";
			console.warn(`Slack assistant.search.context failed: ${error}`);
			const reasons: Readonly<Record<string, string>> = words.reasons;
			throw new ChatSearchError(
				Object.hasOwn(reasons, error) ? reasons[error] : words.failed(error),
			);
		}
		return body;
	}
}

function toHit(value: unknown): ChatSearchHit | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const message = value as Record<string, unknown>;
	const channelId = stringOf(message.channel_id);
	const ts = stringOf(message.message_ts);
	if (channelId === null || ts === null) {
		return null;
	}
	const seconds = Number(ts);
	return {
		channel: { id: channelId, name: stringOf(message.channel_name) },
		author: {
			id: stringOf(message.author_user_id),
			name: stringOf(message.author_name),
		},
		text: clipHitText(stringOf(message.content) ?? ""),
		postedAt: Number.isFinite(seconds)
			? new Date(seconds * 1000).toISOString()
			: "",
		url: stringOf(message.permalink),
	};
}

function stringOf(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}
