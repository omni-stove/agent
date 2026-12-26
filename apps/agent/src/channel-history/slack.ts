import type { LocaleSource } from "../i18n/locale";
import type { Env } from "../types";
import { channelHistoryWords } from "./messages";
import {
	type ChannelHistory,
	ChannelHistoryError,
	type ChannelHistoryReader,
	type ChannelHistoryRequest,
	type ChannelPost,
	type ChannelRead,
	MAX_HISTORY_CHANNELS,
	MAX_HISTORY_DAYS,
	type PostPeriod,
	type UnreadableChannel,
	type UnreadableKind,
} from "./types";

const SLACK_API = "https://slack.com/api/";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many days before the period the first posts of threads are looked for, so that a thread that started before
 * the period and got replies in it is read too.
 *
 * @feature channel_history
 */
export const THREAD_LOOKBACK_DAYS = 14;

/**
 * How many posts of the period are kept per channel; past it, the oldest are left out and the channel is marked
 * cut.
 *
 * @feature channel_history
 */
export const MAX_CHANNEL_POSTS = 1000;

/**
 * How many threads' replies are read per channel; past it, the threads with the oldest replies are left unread and
 * the channel is marked cut.
 *
 * @feature channel_history
 */
export const MAX_CHANNEL_THREADS = 100;

/**
 * How long one read waits in all when Slack limits the rate and tells how long to wait (`Retry-After`); a wait
 * longer than what is left ends the read with the channels read so far.
 *
 * @feature channel_history
 */
export const MAX_RATE_LIMIT_WAIT_MS = 30_000;

// Slack recommends no more than 200 per page of `conversations.history` and `conversations.replies`.
const PAGE_SIZE = 200;
// 15 pages are 3,000 posts: a busy channel's month with the lookback, at about 15 calls of a Tier 3 method.
const MAX_HISTORY_PAGES = 15;
const MAX_REPLY_PAGES = 5;
const LIST_PAGE_SIZE = 1000;
const MAX_CHANNEL_LIST_PAGES = 10;
const MEMBERS_PAGE_SIZE = 1000;
// `users.info` is called once per poster; a period with more posters than this shows the rest by their IDs.
const MAX_NAME_LOOKUPS = 100;
// Without `Retry-After` (a `ratelimited` error in a 200), Slack's documented minimum wait is used.
const DEFAULT_RETRY_AFTER_MS = 1000;

const CHANNEL_MENTION = /^<#([A-Z0-9]+)(?:\|[^>]*)?>$/;
// Slack writes channel names in lowercase, so an all-uppercase word of this shape is an ID, not a name.
const CHANNEL_ID = /^[CDG][A-Z0-9]{8,}$/;
const ARCHIVES_PATH = /^\/archives\/([A-Z0-9]+)\/?$/;
const SLACK_TS = /^(\d+)\.(\d+)$/;
// The posts people write; joins, leaves, topic changes and the like are left out.
const KEPT_SUBTYPES: ReadonlySet<string> = new Set([
	"bot_message",
	"file_share",
	"me_message",
	"thread_broadcast",
]);

interface SlackPage {
	ok: boolean;
	error?: string;
	needed?: string;
	has_more?: boolean;
	response_metadata?: { next_cursor?: string };
}

interface SlackChannel {
	id?: string;
	name?: string;
	is_channel?: boolean;
	is_group?: boolean;
	is_im?: boolean;
	is_mpim?: boolean;
	is_private?: boolean;
	is_ext_shared?: boolean;
	is_pending_ext_shared?: boolean;
	is_member?: boolean;
}

interface SlackMessage {
	ts?: string;
	thread_ts?: string;
	subtype?: string;
	text?: string;
	user?: string;
	bot_id?: string;
	username?: string;
	bot_profile?: { name?: string };
	reply_count?: number;
	latest_reply?: string;
	reactions?: { name?: string; users?: string[] }[];
}

interface SlackUser {
	name?: string;
	real_name?: string;
	is_restricted?: boolean;
	is_ultra_restricted?: boolean;
	profile?: { display_name?: string; real_name?: string };
}

/** A Slack call that did not give what was asked, as the channel it was for is listed. */
class SlackCallError extends Error {
	readonly kind: UnreadableKind;
	readonly reason: string;

	constructor(kind: UnreadableKind, reason: string) {
		super(reason);
		this.kind = kind;
		this.reason = reason;
	}
}

/** What one {@link SlackChannelHistory.read} keeps across its channels. */
interface ReadSession {
	request: ChannelHistoryRequest;
	waitedMs: number;
	/** Set once a wait was too long, after which no channel is read. */
	limited: boolean;
	publicChannels?: Promise<Map<string, string>>;
	requesterIsGuest?: Promise<boolean>;
}

/**
 * Reads Slack's public channels over a period with the bot token: `conversations.history` for the posts of the
 * period and of {@link THREAD_LOOKBACK_DAYS} days before it, and `conversations.replies` for the replies of the
 * threads that were started in the period or got a reply in it.
 *
 * Only public channels of the workspace are read. Private channels, direct and group messages, and channels shared
 * with another organization (`is_ext_shared`, whose members outside the company could be told what is read) are
 * refused; so is a channel a guest asking (`is_restricted` or `is_ultra_restricted`) is not a member of, as a guest
 * cannot open the public channels they were not invited to. A channel the bot is not in is answered with how to
 * invite it. A channel named by its name is looked for among the public channels only, so a private channel's name
 * is answered as not found and its existence is not told.
 *
 * Channels are read one after another. When Slack limits the rate, the read waits as long as `Retry-After` asks,
 * up to {@link MAX_RATE_LIMIT_WAIT_MS} in all; past it, the channels read so far are returned and the rest are
 * listed as not read. Posts are kept up to {@link MAX_CHANNEL_POSTS} per channel and threads read up to
 * {@link MAX_CHANNEL_THREADS} per channel, and a channel cut by either is marked so.
 *
 * Needs the Bot scopes `channels:read` (`conversations.info`, `conversations.list`, `conversations.members`),
 * `channels:history` and `users:read` (`users.info`).
 *
 * @feature channel_history
 */
export class SlackChannelHistory implements ChannelHistoryReader {
	readonly #botToken: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;
	readonly #sleep: (ms: number) => Promise<void>;

	/**
	 * @param deps `fetch` defaults to the global one and `sleep` to a timer; tests pass a fake Slack API and a sleep
	 *   that does not wait. `locale` is the language of the reasons.
	 */
	constructor(deps: {
		botToken: string;
		locale: LocaleSource;
		fetch?: typeof fetch;
		sleep?: (ms: number) => Promise<void>;
	}) {
		this.#botToken = deps.botToken;
		this.#locale = deps.locale;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#sleep =
			deps.sleep ??
			((ms) =>
				new Promise((resolve) => {
					setTimeout(resolve, ms);
				}));
	}

	/**
	 * Reads each channel of `request` that can be read; see the class for what is refused and the limits.
	 *
	 * @throws {ChannelHistoryError} With `input: true`, when no channel or more than {@link MAX_HISTORY_CHANNELS} are
	 *   asked, or the period is longer than {@link MAX_HISTORY_DAYS} days or ends before it starts.
	 */
	async read(request: ChannelHistoryRequest): Promise<ChannelHistory> {
		this.#check(request);
		const session: ReadSession = { request, waitedMs: 0, limited: false };
		const channels: ChannelRead[] = [];
		const unreadable: UnreadableChannel[] = [];
		const seen = new Set<string>();
		for (const asked of request.channels) {
			if (session.limited) {
				unreadable.push({
					asked,
					kind: "rate_limited",
					reason: this.#words().rateLimited,
				});
				continue;
			}
			try {
				const id = await this.#channelId(asked, session);
				if (seen.has(id)) {
					continue;
				}
				seen.add(id);
				channels.push(await this.#readChannel(asked, id, session));
			} catch (error) {
				if (!(error instanceof SlackCallError)) {
					throw error;
				}
				unreadable.push({ asked, kind: error.kind, reason: error.reason });
			}
		}
		await this.#name(channels);
		return { channels, unreadable };
	}

	#words() {
		return channelHistoryWords(this.#locale());
	}

	#check(request: ChannelHistoryRequest): void {
		const words = this.#words();
		if (request.channels.length === 0) {
			throw new ChannelHistoryError(words.noChannels, { input: true });
		}
		if (request.channels.length > MAX_HISTORY_CHANNELS) {
			throw new ChannelHistoryError(
				words.tooManyChannels(MAX_HISTORY_CHANNELS),
				{ input: true },
			);
		}
		if (
			!Number.isFinite(request.from) ||
			!Number.isFinite(request.until) ||
			request.until <= request.from
		) {
			throw new ChannelHistoryError(words.backwards, { input: true });
		}
		// A month that crosses a change of daylight saving time is an hour longer on the clock.
		const longest = MAX_HISTORY_DAYS * DAY_MS + DAY_MS / 24;
		if (request.until - request.from > longest) {
			throw new ChannelHistoryError(words.tooLong(MAX_HISTORY_DAYS), {
				input: true,
			});
		}
	}

	/** Returns the ID of the channel `asked` names: an ID, a mention, a link, or a public channel's name. */
	async #channelId(asked: string, session: ReadSession): Promise<string> {
		const text = asked.trim();
		const mention = CHANNEL_MENTION.exec(text);
		if (mention !== null) {
			return mention[1];
		}
		if (CHANNEL_ID.test(text)) {
			return text;
		}
		const fromLink = archivesChannel(text);
		if (fromLink !== null) {
			return fromLink;
		}
		session.publicChannels ??= this.#publicChannels(session);
		const id = (await session.publicChannels).get(
			text.replace(/^#/, "").toLowerCase(),
		);
		if (id === undefined) {
			throw new SlackCallError("not_found", this.#words().notFound);
		}
		return id;
	}

	async #publicChannels(session: ReadSession): Promise<Map<string, string>> {
		const ids = new Map<string, string>();
		let cursor = "";
		let pages = 0;
		do {
			const page = await this.#call<SlackPage & { channels?: SlackChannel[] }>(
				"conversations.list",
				{
					types: "public_channel",
					exclude_archived: "true",
					limit: String(LIST_PAGE_SIZE),
					cursor,
				},
				session,
			);
			for (const channel of page.channels ?? []) {
				if (
					typeof channel.id === "string" &&
					typeof channel.name === "string"
				) {
					ids.set(channel.name.toLowerCase(), channel.id);
				}
			}
			cursor = page.response_metadata?.next_cursor ?? "";
			pages += 1;
		} while (cursor !== "" && pages < MAX_CHANNEL_LIST_PAGES);
		return ids;
	}

	async #readChannel(
		asked: string,
		channelId: string,
		session: ReadSession,
	): Promise<ChannelRead> {
		const words = this.#words();
		const { channel } = await this.#call<SlackPage & { channel?: SlackChannel }>(
			"conversations.info",
			{ channel: channelId },
			session,
		);
		if (channel === undefined) {
			throw new SlackCallError("not_found", words.notFound);
		}
		if (channel.is_im === true || channel.is_mpim === true) {
			throw new SlackCallError("refused", words.directMessage);
		}
		if (channel.is_private === true || channel.is_group === true) {
			throw new SlackCallError("refused", words.privateChannel);
		}
		if (
			channel.is_ext_shared === true ||
			channel.is_pending_ext_shared === true
		) {
			throw new SlackCallError("refused", words.externalChannel);
		}
		if (channel.is_channel !== true) {
			throw new SlackCallError("refused", words.notChannel);
		}
		if (channel.is_member === false) {
			throw new SlackCallError("not_member", words.notMember);
		}
		const { requesterId, from, until, authorId } = session.request;
		session.requesterIsGuest ??= this.#isGuest(requesterId, session);
		if (
			(await session.requesterIsGuest) &&
			!(await this.#isMember(channelId, requesterId, session))
		) {
			throw new SlackCallError("refused", words.guestNotMember);
		}

		const history = await this.#history(channelId, from, until, session);
		let truncated = history.truncated;
		const byTs = new Map<string, ChannelPost>();
		const threads: SlackMessage[] = [];
		for (const message of history.messages) {
			const ts = message.ts as string;
			const at = tsMillis(ts);
			if (at >= from) {
				byTs.set(ts, toPost(channelId, message, "during"));
			}
			if (
				isThreadStart(message) &&
				(at >= from ||
					message.latest_reply === undefined ||
					tsMillis(message.latest_reply) >= from)
			) {
				threads.push(message);
			}
		}
		if (threads.length > MAX_CHANNEL_THREADS) {
			truncated = true;
			threads.sort((a, b) =>
				compareTs(b.latest_reply ?? b.ts ?? "", a.latest_reply ?? a.ts ?? ""),
			);
			threads.length = MAX_CHANNEL_THREADS;
		}
		for (const start of threads) {
			const threadTs = start.ts as string;
			const replies = await this.#replies(channelId, threadTs, from, session);
			truncated ||= replies.truncated;
			const shown = replies.messages.flatMap((reply) => {
				const ts = reply.ts as string;
				const at = tsMillis(ts);
				if (ts === threadTs || at < from) {
					return [];
				}
				const period = at < until ? "during" : "after";
				return [toPost(channelId, reply, period, threadTs)];
			});
			const startedBefore = !byTs.has(threadTs);
			if (startedBefore && !shown.some((post) => post.period === "during")) {
				continue;
			}
			if (startedBefore) {
				byTs.set(threadTs, toPost(channelId, start, "before"));
			}
			for (const post of shown) {
				byTs.set(post.id, post);
			}
		}

		let posts = [...byTs.values()].sort((a, b) => compareTs(a.id, b.id));
		if (authorId !== undefined) {
			posts = posts.filter(
				(post) => post.period === "during" && post.authorId === authorId,
			);
		}
		const during = posts.filter((post) => post.period === "during");
		if (during.length > MAX_CHANNEL_POSTS) {
			truncated = true;
			const first = during[during.length - MAX_CHANNEL_POSTS];
			posts = posts.filter(
				(post) =>
					post.period !== "during" || compareTs(post.id, first.id) >= 0,
			);
		}
		return {
			asked,
			id: channelId,
			name: nonEmpty(channel.name),
			link: `https://slack.com/archives/${encodeURIComponent(channelId)}`,
			posts,
			truncated,
		};
	}

	/** Reads the channel's top-level posts from {@link THREAD_LOOKBACK_DAYS} days before `from` up to `until`. */
	async #history(
		channelId: string,
		from: number,
		until: number,
		session: ReadSession,
	): Promise<{ messages: SlackMessage[]; truncated: boolean }> {
		const messages: SlackMessage[] = [];
		let cursor = "";
		let pages = 0;
		do {
			const page = await this.#call<SlackPage & { messages?: SlackMessage[] }>(
				"conversations.history",
				{
					channel: channelId,
					oldest: slackTs(from - THREAD_LOOKBACK_DAYS * DAY_MS),
					latest: slackTs(until),
					limit: String(PAGE_SIZE),
					cursor,
				},
				session,
			);
			messages.push(...(page.messages ?? []).filter(isKept));
			cursor = page.response_metadata?.next_cursor ?? "";
			pages += 1;
		} while (cursor !== "" && pages < MAX_HISTORY_PAGES);
		return { messages, truncated: cursor !== "" };
	}

	/** Reads the replies of the thread `threadTs` from `from` on, past the period too. */
	async #replies(
		channelId: string,
		threadTs: string,
		from: number,
		session: ReadSession,
	): Promise<{ messages: SlackMessage[]; truncated: boolean }> {
		const messages: SlackMessage[] = [];
		let cursor = "";
		let pages = 0;
		do {
			const page = await this.#call<SlackPage & { messages?: SlackMessage[] }>(
				"conversations.replies",
				{
					channel: channelId,
					ts: threadTs,
					oldest: slackTs(from),
					limit: String(PAGE_SIZE),
					cursor,
				},
				session,
			);
			messages.push(...(page.messages ?? []).filter(isKept));
			cursor = page.response_metadata?.next_cursor ?? "";
			pages += 1;
		} while (cursor !== "" && pages < MAX_REPLY_PAGES);
		return { messages, truncated: cursor !== "" };
	}

	async #isGuest(userId: string, session: ReadSession): Promise<boolean> {
		let user: SlackUser | undefined;
		try {
			({ user } = await this.#call<SlackPage & { user?: SlackUser }>(
				"users.info",
				{ user: userId },
				session,
			));
		} catch (error) {
			if (
				!(error instanceof SlackCallError) ||
				error.kind === "rate_limited"
			) {
				throw error;
			}
			console.warn(`Slack users.info failed for the asker: ${error.reason}`);
		}
		// An asker Slack did not describe is checked as a guest, so that a public channel is not read on no answer.
		return (
			user === undefined ||
			user.is_restricted === true ||
			user.is_ultra_restricted === true
		);
	}

	async #isMember(
		channelId: string,
		userId: string,
		session: ReadSession,
	): Promise<boolean> {
		let cursor = "";
		do {
			const page = await this.#call<SlackPage & { members?: string[] }>(
				"conversations.members",
				{ channel: channelId, limit: String(MEMBERS_PAGE_SIZE), cursor },
				session,
			);
			if (page.members?.includes(userId)) {
				return true;
			}
			cursor = page.response_metadata?.next_cursor ?? "";
		} while (cursor !== "");
		return false;
	}

	/** Fills in the names of the posters of `channels`' posts; a name not found is left `null`. */
	async #name(channels: readonly ChannelRead[]): Promise<void> {
		const posts = channels.flatMap((channel) => channel.posts);
		const userIds = [
			...new Set(
				posts.flatMap((post) =>
					post.authorName === null && post.authorId !== null
						? [post.authorId]
						: [],
				),
			),
		].slice(0, MAX_NAME_LOOKUPS);
		const names = new Map<string, string>();
		await Promise.all(
			userIds.map(async (userId) => {
				const name = await this.#userName(userId);
				if (name !== null) {
					names.set(userId, name);
				}
			}),
		);
		for (const post of posts) {
			if (post.authorName === null && post.authorId !== null) {
				post.authorName = names.get(post.authorId) ?? null;
			}
		}
	}

	async #userName(userId: string): Promise<string | null> {
		try {
			const response = await this.#fetch(
				`${SLACK_API}users.info?${new URLSearchParams({ user: userId })}`,
				{ headers: { Authorization: `Bearer ${this.#botToken}` } },
			);
			const body = (await response.json()) as SlackPage & { user?: SlackUser };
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

	/**
	 * Calls a Slack Web API method with the bot token, waiting out a rate limit while the session's wait allows.
	 *
	 * @throws {SlackCallError} When Slack cannot be reached, refuses, or asks to wait longer than is left.
	 */
	async #call<T extends SlackPage>(
		method: string,
		params: Record<string, string>,
		session: ReadSession,
	): Promise<T> {
		const words = this.#words();
		const query = new URLSearchParams(
			Object.entries(params).filter(([, value]) => value !== ""),
		);
		for (;;) {
			let response: Response;
			try {
				response = await this.#fetch(`${SLACK_API}${method}?${query}`, {
					headers: { Authorization: `Bearer ${this.#botToken}` },
				});
			} catch (error) {
				console.error(`Slack ${method} could not be called`, error);
				throw new SlackCallError("failed", words.unreachable);
			}
			let waitMs: number | null = null;
			let body: T | null = null;
			if (response.status === 429) {
				await response.body?.cancel();
				waitMs = retryAfterMs(response.headers.get("Retry-After"));
			} else {
				try {
					body = (await response.json()) as T;
				} catch {
					console.error(
						`Slack ${method} answered ${response.status} without JSON`,
					);
					throw new SlackCallError(
						"failed",
						words.failed(`http_${response.status}`),
					);
				}
				if (body.ok !== true && body.error === "ratelimited") {
					waitMs = retryAfterMs(response.headers.get("Retry-After"));
				}
			}
			if (waitMs !== null) {
				if (session.waitedMs + waitMs > MAX_RATE_LIMIT_WAIT_MS) {
					console.warn(
						`Slack ${method} limited the rate for ${waitMs} ms; giving up the read`,
					);
					session.limited = true;
					throw new SlackCallError("rate_limited", words.rateLimited);
				}
				session.waitedMs += waitMs;
				await this.#sleep(waitMs);
				continue;
			}
			if (body === null) {
				throw new Error(`Slack ${method} gave no body`);
			}
			if (body.ok !== true) {
				const error = body.error ?? "unknown_error";
				console.warn(`Slack ${method} failed: ${error}`);
				throw slackError(error, words);
			}
			return body;
		}
	}
}

/**
 * Builds the {@link SlackChannelHistory} of the deployment from `SLACK_BOT_TOKEN`.
 *
 * @param locale The thread's language, which the reasons are in.
 * @returns The reader, or `null` when the token is not set.
 */
export function slackChannelHistoryFor(
	env: Readonly<Partial<Env>>,
	locale: LocaleSource,
): SlackChannelHistory | null {
	const botToken = env.SLACK_BOT_TOKEN?.trim() ?? "";
	return botToken === ""
		? null
		: new SlackChannelHistory({ botToken, locale });
}

function slackError(
	error: string,
	words: ReturnType<typeof channelHistoryWords>,
): SlackCallError {
	switch (error) {
		case "not_in_channel":
			return new SlackCallError("not_member", words.notMember);
		case "channel_not_found":
			return new SlackCallError("not_found", words.notFound);
		case "missing_scope":
			return new SlackCallError("failed", words.missingScope);
		default:
			return new SlackCallError("failed", words.failed(error));
	}
}

function toPost(
	channelId: string,
	message: SlackMessage,
	period: PostPeriod,
	parentTs?: string,
): ChannelPost {
	const ts = message.ts as string;
	const threadTs =
		parentTs ??
		(isThreadStart(message) ? ts : nonEmpty(message.thread_ts));
	const base = `https://slack.com/archives/${encodeURIComponent(channelId)}/p${ts.replace(".", "")}`;
	const userId = nonEmpty(message.user);
	return {
		id: ts,
		threadId: threadTs,
		authorId: userId ?? nonEmpty(message.bot_id),
		authorName:
			userId !== null
				? null
				: (nonEmpty(message.bot_profile?.name) ?? nonEmpty(message.username)),
		text: typeof message.text === "string" ? message.text : "",
		postedAt: new Date(tsMillis(ts)).toISOString(),
		link:
			threadTs === null || threadTs === ts
				? base
				: `${base}?${new URLSearchParams({ thread_ts: threadTs, cid: channelId })}`,
		reactions: (message.reactions ?? []).flatMap((reaction) =>
			typeof reaction.name === "string"
				? [
						{
							name: reaction.name,
							userIds: (reaction.users ?? []).filter(
								(user): user is string => typeof user === "string",
							),
						},
					]
				: [],
		),
		replyCount: isThreadStart(message) ? (message.reply_count ?? 0) : 0,
		period,
	};
}

function isKept(message: SlackMessage): boolean {
	return (
		typeof message.ts === "string" &&
		SLACK_TS.test(message.ts) &&
		(message.subtype === undefined || KEPT_SUBTYPES.has(message.subtype))
	);
}

function isThreadStart(message: SlackMessage): boolean {
	return (
		(message.reply_count ?? 0) > 0 &&
		(message.thread_ts === undefined || message.thread_ts === message.ts)
	);
}

/** Returns the channel ID of a Slack channel link (`https://<workspace>.slack.com/archives/<channel>`), else `null`. */
function archivesChannel(text: string): string | null {
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (
		url.protocol !== "https:" ||
		!(url.hostname === "slack.com" || url.hostname.endsWith(".slack.com"))
	) {
		return null;
	}
	return ARCHIVES_PATH.exec(url.pathname)?.[1] ?? null;
}

/** Writes Unix epoch milliseconds as Slack's `ts` (seconds with six decimals). */
function slackTs(at: number): string {
	return (Math.max(0, at) / 1000).toFixed(6);
}

function tsMillis(ts: string): number {
	return Number(ts) * 1000;
}

/**
 * Orders two Slack `ts` values. They are compared by their parts, as a `ts` has more digits than a double holds
 * exactly and two posts in the same millisecond would compare equal as numbers.
 */
function compareTs(a: string, b: string): number {
	const [, aSeconds = "", aMicros = ""] = SLACK_TS.exec(a) ?? [];
	const [, bSeconds = "", bMicros = ""] = SLACK_TS.exec(b) ?? [];
	return (
		Number(aSeconds) - Number(bSeconds) ||
		Number(aMicros.padEnd(6, "0")) - Number(bMicros.padEnd(6, "0"))
	);
}

/** Reads `Retry-After` in seconds as milliseconds; {@link DEFAULT_RETRY_AFTER_MS} when absent or unreadable. */
function retryAfterMs(header: string | null): number {
	const seconds = Number(header);
	return header !== null && header.trim() !== "" && Number.isFinite(seconds)
		? Math.max(0, seconds * 1000)
		: DEFAULT_RETRY_AFTER_MS;
}

function nonEmpty(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}
