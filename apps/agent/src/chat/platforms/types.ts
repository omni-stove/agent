import type { Adapter } from "chat";
import type { Locale, LocaleSource } from "../../i18n/locale";
import type { Env, Platform, ThreadFile } from "../../types";
import type { ThreadFileDownloader } from "../files";
import type { SentMessage, ThreadPoster } from "../ingress";

/** The Chat SDK adapter a platform registers, which also posts outside of a webhook. */
export type PlatformAdapter = Adapter & ThreadPoster;

/** Where a Chat SDK thread is: its channel and a link to it. */
export interface ThreadLocation {
	channel: { platform: Platform; channelId: string };
	/** A permalink to the thread's first post. */
	url: string;
}

/** A webhook request as the Worker received it, its body already read. */
export interface WebhookRequest {
	headers: Headers;
	body: Uint8Array;
}

/**
 * Whether a webhook request may go on to the ingress Agent. A refused one is answered with `status` and `error`
 * without waking the Agent.
 */
export type WebhookVerdict =
	| { ok: true }
	| { ok: false; status: 401 | 403; error: string };

/** Where a slash command was used. */
export interface CommandPlace {
	channel: ThreadLocation["channel"];
	/** The thread it was used in, or `null` at the top level of the channel. */
	threadId: string | null;
}

/** How a platform's slash commands are placed and answered. */
export interface CommandSupport {
	/**
	 * Reads the Chat SDK's ID of the channel a command was used in.
	 *
	 * @returns `null` where the agent cannot hold a conversation, such as a Slack DM.
	 */
	place(channelId: string): CommandPlace | null;
	/**
	 * Shows `text` to the user of the command alone, or, when `text` is `null`, ends the command with nothing shown.
	 * Call it once per command.
	 *
	 * @param raw The platform's payload of the command.
	 * @throws If the platform fails.
	 */
	answer(
		raw: unknown,
		text: string | null,
		env: Readonly<Partial<Env>>,
	): Promise<void>;
	/**
	 * Returns the part of `raw` that {@link answer} reads, for a modal the command opened to carry in its private metadata.
	 * Left out where a command cannot open a modal.
	 */
	receipt?(raw: unknown): object;
}

/**
 * What the agent needs to know of one chat platform, so that the rest of the code does not branch on it.
 * Register an implementation in the table of src/chat/platforms/index.ts.
 */
export interface ChatPlatform {
	/** The Chat SDK adapter name, which is also the thread ID's prefix (`<name>:…`). */
	readonly name: Platform;
	/**
	 * The secrets the platform needs, all of them. The platform is on when every one is set, and a misconfiguration
	 * when only some are.
	 */
	readonly secrets: readonly (keyof Env)[];
	/** Builds the Chat SDK adapter from the secrets. Called only when every one of {@link secrets} is set. */
	createAdapter(env: Env): PlatformAdapter;
	/**
	 * Checks that a webhook request comes from the platform before it reaches the ingress Agent, which every
	 * request of every platform wakes. Called only when every one of {@link secrets} is set.
	 */
	verifyWebhook(request: WebhookRequest, env: Env): Promise<WebhookVerdict>;
	/**
	 * Reads one of the platform's Chat SDK thread IDs, prefix included.
	 *
	 * @returns The thread's channel and link, or `null` if the ID is not one of this platform's threads.
	 */
	parseThreadId(threadId: string): ThreadLocation | null;
	/**
	 * Builds a link to `messageId`, a message the Chat SDK posted in the thread `threadId`.
	 *
	 * @returns The link, or `null` if the IDs are not this platform's.
	 */
	messageLink(threadId: string, messageId: string): string | null;
	/** Returns how a chat message mentions the user `userId`. */
	mention(userId: string): string;
	/**
	 * Writes a link labelled `label` to `url` inside a card's text.
	 *
	 * The Chat SDK passes a card's text to the platform as it is, so the link must be in the platform's own markup.
	 */
	cardLink(label: string, url: string): string;
	/**
	 * Reads the user ID out of a mention as the platform writes it in a message's text.
	 *
	 * @returns The ID, or `null` if `text` (already trimmed) is not one of the platform's mentions.
	 */
	mentionedUserId(text: string): string | null;
	/**
	 * Removes the mention a post starts with, which addresses the agent. Mentions later in the post are kept: they
	 * name other users, e.g. one to register.
	 */
	stripLeadingMention(text: string): string;
	/**
	 * Returns the thread ID that posts at the top level of the channel `channelId`, outside of any thread.
	 *
	 * @param env The settings the platform addresses its channels with (Teams: `TEAMS_SERVICE_URL`, Discord:
	 *   `DISCORD_GUILD_ID`); one left out takes its default.
	 * @throws If `env` lacks a setting the platform has no default for (Discord: `DISCORD_GUILD_ID`).
	 */
	channelThreadId(channelId: string, env: Readonly<Partial<Env>>): string;
	/**
	 * Returns the thread ID of the replies to `messageId`, a message posted at the top level of the channel
	 * `channelId` (to {@link channelThreadId}), so that the thread can be linked to something before anyone replies.
	 *
	 * @param env As {@link channelThreadId} takes it.
	 * @throws As {@link channelThreadId}.
	 */
	postThreadId(
		channelId: string,
		messageId: string,
		env: Readonly<Partial<Env>>,
	): string;
	/** The platform's slash commands; left out where `commandsOn` gives none. */
	readonly commands?: CommandSupport;
	/**
	 * Returns the downloader of the files users attach to the platform's posts, or `null` if the agent cannot
	 * download them on this platform.
	 *
	 * @param locale The thread's language, which the downloader's reasons are in.
	 */
	fileDownloader(env: Env, locale: LocaleSource): ThreadFileDownloader | null;
	/**
	 * Returns where the files uploaded with `sent` are, in the order they were given; empty when the platform's answer
	 * does not tell, or {@link fileDownloader} is `null`.
	 */
	uploadedFiles(
		sent: SentMessage,
	): Pick<ThreadFile, "url" | "fileId" | "messageId">[];
	/**
	 * Returns the files picked in the file input `fieldId` of a submitted modal, whose raw payload is `raw`. Left out
	 * where modals take no files (`referenceFields`).
	 */
	modalFiles?(raw: unknown, fieldId: string): ThreadFile[];
	/**
	 * Returns what is entered in the modal a button was pressed in, whose raw payload is `raw`, by field ID as a submit
	 * gives it. Left out where a modal has no buttons.
	 */
	modalValues?(raw: unknown): Record<string, string>;
	/**
	 * Returns why the files of the platform's posts cannot be read, in `locale`, for the user, when
	 * {@link fileDownloader} returns `null`. Without it, the user is told only that the file cannot be read from
	 * this chat.
	 */
	unreadableFileReason?(locale: Locale): string;
}

/** Returns the names of `platform`'s secrets that are unset or blank in `env`, in the order it lists them. */
export function missingSecrets(platform: ChatPlatform, env: Env): string[] {
	return platform.secrets.filter((name) => {
		const value: unknown = env[name];
		return typeof value !== "string" || value.trim() === "";
	});
}
