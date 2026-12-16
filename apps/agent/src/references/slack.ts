import type { Locale, LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import { type ReferenceWords, referenceWords } from "./messages";
import {
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

const SLACK_API = "https://slack.com/api/";
const ARCHIVES_PATH = /^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\/?$/;
const THREAD_TS = /^\d{10}\.\d{6}$/;
// A thread longer than this is cut off rather than read in full: the planner reads the whole original, and
// a channel-sized thread would crowd out the code it has to read.
const MAX_MESSAGES = 1000;
const PAGE_SIZE = 200;
const MEMBERS_PAGE_SIZE = 1000;
const TITLE_EXCERPT_LENGTH = 40;

interface SlackChannel {
	id: string;
	name?: string;
	is_private?: boolean;
	is_im?: boolean;
	is_mpim?: boolean;
}

export interface SlackMessage {
	text?: string;
	[key: string]: unknown;
}

/** A thread as {@link SlackReferenceReader.readThread} returns it. */
export interface SlackThread {
	channel: { id: string; name: string | null };
	/** The `ts` of the thread's first message. */
	threadTs: string;
	/** The `ts` of the message the permalink names: `threadTs` itself, or one of its replies. */
	linkedTs: string;
	/** Slack's messages of the thread, oldest first, at most {@link MAX_MESSAGES}. */
	messages: SlackMessage[];
	/** `true` when the thread has more messages than `messages` holds. */
	truncated: boolean;
}

/** Reads a Slack thread from a message permalink with the requester's permissions. */
export interface SlackThreadReader {
	/**
	 * @throws {ReferenceReadError} When the thread cannot be read, with a reason for the thread: see
	 *   {@link SlackReferenceReader.readThread}.
	 */
	readThread(url: string, requester: ChatUser): Promise<SlackThread>;
}

interface SlackPage {
	ok: boolean;
	error?: string;
	response_metadata?: { next_cursor?: string };
}

/**
 * Reads a Slack thread from a message's permalink (`https://<workspace>.slack.com/archives/<channel>/p<ts>`,
 * or a reply's permalink with `?thread_ts=`) with the bot token, as the requester would see it.
 *
 * The bot can read every channel it is in, so whether the requester can read the thread is checked
 * separately: a public channel is readable by every member of the workspace, a private one only by its
 * members, and any channel by a guest (`is_restricted` or `is_ultra_restricted`, who reaches here when
 * `AccessSettings.slackAllowGuests` is set) only when they are its member, as a guest cannot open the public
 * channels they were not invited to. Direct messages are refused, because the bot cannot tell who else may read
 * them. The snapshot is Slack's own JSON (`application/json`: the channel's ID and name and
 * `conversations.replies`' messages), not a rendering of it, so nothing the planner might need is dropped;
 * a thread is cut at {@link MAX_MESSAGES} messages.
 *
 * Needs the Bot scopes `channels:read` and `groups:read` (`conversations.info`, `conversations.members`) and
 * `users:read` (`users.info`) on top of `channels:history` and `groups:history`.
 *
 * @feature fetch_reference, read_slack_thread
 */
export class SlackReferenceReader implements SourceReader, SlackThreadReader {
	readonly #botToken: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Slack API. `locale` is the language of the
	 *   reasons it throws and of the snapshot's title.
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

	get sourceName(): string {
		return this.#words().slack.sourceName;
	}

	#words(): ReferenceWords {
		return referenceWords(this.#locale());
	}

	/** Returns whether `url` is a Slack message permalink this reader takes. */
	handles(url: URL): boolean {
		return isSlackArchiveUrl(url);
	}

	/**
	 * Reads the thread the permalink points into, from its first message, as a snapshot for the planner.
	 *
	 * @throws {ReferenceReadError} See {@link readThread}.
	 */
	async read(url: string, requester: ChatUser): Promise<ReferenceSnapshot> {
		const thread = await this.readThread(url, requester);
		const name = thread.channel.name ?? thread.channel.id;
		const excerpt = firstLine(thread.messages[0]?.text ?? "");
		return {
			title: this.#words().slack.title(name, excerpt),
			url: url.trim(),
			contentType: "application/json",
			body: JSON.stringify({
				channel: thread.channel,
				thread_ts: thread.threadTs,
				truncated: thread.truncated,
				messages: thread.messages,
			}),
		};
	}

	/**
	 * Reads the thread the permalink points into, from its first message, as Slack's messages; used by
	 * {@link read} and by the conversation's `read_slack_thread`.
	 *
	 * @throws {ReferenceReadError} When the URL is not a message permalink, `requester` is not a Slack user or
	 *   cannot read the channel (a private one, or as a guest one they are not in), the channel is a direct
	 *   message, or Slack refuses or fails.
	 */
	async readThread(url: string, requester: ChatUser): Promise<SlackThread> {
		const words = this.#words().slack;
		const { channelId, threadTs, linkedTs } = parsePermalink(
			url,
			this.#locale(),
		);
		if (requester.platform !== "slack") {
			throw new ReferenceReadError(words.slackUsersOnly);
		}
		const { channel } = await this.#call<SlackPage & { channel: SlackChannel }>(
			"conversations.info",
			{ channel: channelId },
		);
		if (channel.is_im || channel.is_mpim) {
			throw new ReferenceReadError(words.directMessage);
		}
		if (channel.is_private) {
			if (!(await this.#isMember(channelId, requester.userId))) {
				throw new ReferenceReadError(words.privateChannel);
			}
		} else if (
			(await this.#isGuest(requester.userId)) &&
			!(await this.#isMember(channelId, requester.userId))
		) {
			throw new ReferenceReadError(words.guestNotMember);
		}
		const messages = await this.#replies(channelId, threadTs);
		return {
			channel: { id: channelId, name: channel.name ?? null },
			threadTs,
			linkedTs,
			messages,
			truncated: messages.length >= MAX_MESSAGES,
		};
	}

	async #isGuest(userId: string): Promise<boolean> {
		const { user } = await this.#call<
			SlackPage & {
				user?: { is_restricted?: boolean; is_ultra_restricted?: boolean };
			}
		>("users.info", { user: userId });
		// A user Slack did not describe is checked as a guest, so that a public channel is not read on no answer.
		return (
			user === undefined ||
			user.is_restricted === true ||
			user.is_ultra_restricted === true
		);
	}

	async #isMember(channelId: string, userId: string): Promise<boolean> {
		let cursor = "";
		do {
			const page = await this.#call<SlackPage & { members?: string[] }>(
				"conversations.members",
				{ channel: channelId, limit: String(MEMBERS_PAGE_SIZE), cursor },
			);
			if (page.members?.includes(userId)) {
				return true;
			}
			cursor = page.response_metadata?.next_cursor ?? "";
		} while (cursor !== "");
		return false;
	}

	async #replies(channelId: string, threadTs: string): Promise<SlackMessage[]> {
		const messages: SlackMessage[] = [];
		let cursor = "";
		do {
			const page = await this.#call<SlackPage & { messages?: SlackMessage[] }>(
				"conversations.replies",
				{ channel: channelId, ts: threadTs, limit: String(PAGE_SIZE), cursor },
			);
			messages.push(...(page.messages ?? []));
			cursor = page.response_metadata?.next_cursor ?? "";
		} while (cursor !== "" && messages.length < MAX_MESSAGES);
		return messages.slice(0, MAX_MESSAGES);
	}

	async #call<T extends SlackPage>(
		method: string,
		params: Record<string, string>,
	): Promise<T> {
		const words = this.#words();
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
			throw new ReferenceReadError(words.unreachable("Slack"));
		}
		if (response.status === 429) {
			throw new ReferenceReadError(words.rateLimited("Slack"));
		}
		let body: T;
		try {
			body = (await response.json()) as T;
		} catch {
			console.error(`Slack ${method} answered ${response.status} without JSON`);
			throw new ReferenceReadError(words.noAnswer("Slack", response.status));
		}
		if (!body.ok) {
			const error = body.error ?? "unknown_error";
			console.warn(`Slack ${method} failed: ${error}`);
			throw new ReferenceReadError(slackReason(words, method, error));
		}
		return body;
	}
}

/** Returns what to tell the user about the Slack API's `error`, naming it when the user cannot act on it. */
function slackReason(
	words: ReferenceWords,
	method: string,
	error: string,
): string {
	if (error === "ratelimited") {
		return words.rateLimited("Slack");
	}
	const reasons: Readonly<Record<string, string>> = words.slack.reasons;
	return Object.hasOwn(reasons, error)
		? reasons[error]
		: words.slack.failed(method, error);
}

/**
 * Returns the channel, the thread's first message and the message named by a permalink. A reply's permalink
 * names the reply, and the thread it belongs to only in `thread_ts`, which is preferred so the whole thread is
 * read.
 *
 * @param locale The language of the error's reason.
 * @throws {ReferenceReadError} If `url` is not a message permalink.
 */
export function parsePermalink(
	url: string,
	locale: Locale,
): {
	channelId: string;
	threadTs: string;
	linkedTs: string;
} {
	const words = referenceWords(locale);
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(words.notUrl(url));
	}
	const match = isSlackArchiveUrl(parsed)
		? ARCHIVES_PATH.exec(parsed.pathname)
		: null;
	if (match === null) {
		throw new ReferenceReadError(words.slack.notPermalink);
	}
	const threadTs = parsed.searchParams.get("thread_ts");
	const linkedTs = `${match[2]}.${match[3]}`;
	return {
		channelId: match[1],
		threadTs:
			threadTs !== null && THREAD_TS.test(threadTs) ? threadTs : linkedTs,
		linkedTs,
	};
}

function isSlackArchiveUrl(url: URL): boolean {
	return (
		url.protocol === "https:" &&
		(url.hostname === "slack.com" || url.hostname.endsWith(".slack.com")) &&
		url.pathname.startsWith("/archives/")
	);
}

function firstLine(text: string): string {
	const line = text.split("\n", 1)[0].trim();
	const chars = [...line];
	return chars.length <= TITLE_EXCERPT_LENGTH
		? line
		: `${chars.slice(0, TITLE_EXCERPT_LENGTH - 1).join("")}…`;
}
