import { defaultLocale, type LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import {
	ChatSearchError,
	type ChatSearchHit,
	type ChatSearchQuery,
	clipHitText,
	dayBounds,
	type MessageSearcher,
} from "./types";

const DISCORD_API = "https://discord.com/api/v10";
const DISCORD_EPOCH_MS = 1420070400000n;
// The API's own maximum for one page.
const LIMIT = 25;

const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const ROLE_OVERWRITE = 0;
const PRIVATE_THREAD = 12;

interface DiscordChannel {
	id: string;
	name?: string;
	type?: number;
	parent_id?: string | null;
	permission_overwrites?: {
		id: string;
		type: number;
		allow: string;
		deny: string;
	}[];
}

interface DiscordRole {
	id: string;
	permissions: string;
}

interface DiscordMessage {
	id: string;
	channel_id: string;
	content?: string;
	timestamp?: string;
	hit?: boolean;
	author?: { id?: string; username?: string; global_name?: string | null };
}

interface SearchResponse {
	messages?: DiscordMessage[][];
	threads?: DiscordChannel[];
}

/**
 * Searches the posts of the Discord server (`DISCORD_GUILD_ID`) with Discord's Search Guild Messages
 * (`GET /guilds/{guild.id}/messages/search`) and the bot token.
 *
 * Discord answers with what the bot can read, and has no way to search as a given member, so the hits are cut down
 * to the channels every member of the server can read: those where `@everyone` has View Channel and Read Message
 * History after the channel's own overwrite for `@everyone`, and the public threads in them. Channels opened to some
 * roles only are never searched, for anyone. Needs the bot's Message Content intent, as the Gateway already does.
 */
export class DiscordMessageSearch implements MessageSearcher {
	readonly #botToken: string;
	readonly #guildId: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Discord API. `locale` is the language of the
	 *   reasons it throws; defaults to `ja`.
	 */
	constructor(deps: {
		botToken: string;
		guildId: string;
		fetch?: typeof fetch;
		locale?: LocaleSource;
	}) {
		this.#botToken = deps.botToken;
		this.#guildId = deps.guildId;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Searches messages for `query`; `actionToken` is ignored.
	 *
	 * @throws {ChatSearchError} When `requester` is not a Discord user, the server has not been indexed yet, or
	 *   Discord refuses or fails.
	 */
	async search(
		query: ChatSearchQuery,
		requester: ChatUser,
	): Promise<ChatSearchHit[]> {
		if (requester.platform !== "discord") {
			throw new ChatSearchError(
				"Discord の検索は Discord のユーザーの依頼でだけできます",
			);
		}
		const guild = encodeURIComponent(this.#guildId);
		const [channels, roles, found] = await Promise.all([
			this.#get<DiscordChannel[]>(`/guilds/${guild}/channels`),
			this.#get<DiscordRole[]>(`/guilds/${guild}/roles`),
			this.#get<SearchResponse>(
				`/guilds/${guild}/messages/search?${searchParams(query)}`,
			),
		]);
		const readable = readableByEveryone(this.#guildId, channels, roles);
		const names = new Map(channels.map((channel) => [channel.id, channel]));
		for (const thread of found.threads ?? []) {
			names.set(thread.id, thread);
			if (
				thread.type !== PRIVATE_THREAD &&
				typeof thread.parent_id === "string" &&
				readable.has(thread.parent_id)
			) {
				readable.add(thread.id);
			}
		}
		const hits: ChatSearchHit[] = [];
		for (const group of found.messages ?? []) {
			const message = group.find((entry) => entry.hit === true) ?? group[0];
			if (message === undefined || !readable.has(message.channel_id)) {
				continue;
			}
			hits.push({
				channel: {
					id: message.channel_id,
					name: names.get(message.channel_id)?.name ?? null,
				},
				author: {
					id: message.author?.id ?? null,
					name: message.author?.global_name ?? message.author?.username ?? null,
				},
				text: clipHitText(message.content ?? ""),
				postedAt: message.timestamp ?? "",
				url: `https://discord.com/channels/${this.#guildId}/${message.channel_id}/${message.id}`,
			});
		}
		return hits;
	}

	async #get<T>(path: string): Promise<T> {
		let response: Response;
		try {
			response = await this.#fetch(`${DISCORD_API}${path}`, {
				headers: { Authorization: `Bot ${this.#botToken}` },
			});
		} catch (error) {
			console.error(`Discord GET ${path} could not be called`, error);
			throw new ChatSearchError(
				"Discord に接続できませんでした。しばらくしてからやり直してください",
			);
		}
		if (response.status === 202) {
			await response.body?.cancel();
			throw new ChatSearchError(
				"Discord がこのサーバーの投稿の索引をまだ作っています。少し待ってからやり直してください",
			);
		}
		if (response.status === 429) {
			await response.body?.cancel();
			throw new ChatSearchError(
				"Discord の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			);
		}
		if (response.status === 403) {
			await response.body?.cancel();
			console.warn(`Discord GET ${path} answered 403`);
			throw new ChatSearchError(
				"bot にサーバーの投稿を検索する権限がありません。管理者に bot の Read Message History の権限を確かめてもらってください",
			);
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.warn(`Discord GET ${path} answered ${response.status}`);
			throw new ChatSearchError(
				`Discord で検索できませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
		return (await response.json()) as T;
	}
}

function searchParams(query: ChatSearchQuery): URLSearchParams {
	const params = new URLSearchParams({
		content: query.text,
		limit: String(LIMIT),
		sort_by: query.sort === "newest" ? "timestamp" : "relevance",
		sort_order: "desc",
	});
	const { from, until } = dayBounds(query);
	if (from !== null) {
		params.set("min_id", snowflakeAt(from - 1));
	}
	if (until !== null) {
		params.set("max_id", snowflakeAt(until));
	}
	return params;
}

/** Returns the smallest snowflake of the millisecond `at`, for `min_id` and `max_id`. */
function snowflakeAt(at: number): string {
	return String((BigInt(at) - DISCORD_EPOCH_MS) << 22n);
}

/**
 * Returns the IDs of the channels whose posts every member of the guild can read: `@everyone`'s permissions (the
 * role whose ID is the guild's), with the channel's overwrite for `@everyone` applied.
 */
function readableByEveryone(
	guildId: string,
	channels: readonly DiscordChannel[],
	roles: readonly DiscordRole[],
): Set<string> {
	const everyone = roles.find((role) => role.id === guildId);
	const base = everyone === undefined ? 0n : BigInt(everyone.permissions);
	const readable = new Set<string>();
	for (const channel of channels) {
		let permissions = base;
		if ((base & ADMINISTRATOR) === 0n) {
			const overwrite = channel.permission_overwrites?.find(
				(entry) => entry.type === ROLE_OVERWRITE && entry.id === guildId,
			);
			if (overwrite !== undefined) {
				permissions =
					(permissions & ~BigInt(overwrite.deny)) | BigInt(overwrite.allow);
			}
		} else {
			permissions = VIEW_CHANNEL | READ_MESSAGE_HISTORY;
		}
		const needed = VIEW_CHANNEL | READ_MESSAGE_HISTORY;
		if ((permissions & needed) === needed) {
			readable.add(channel.id);
		}
	}
	return readable;
}
