import {
	discordEveryonePermissions,
	everyoneCanView,
} from "../relays/channels";
import type { ChatUser, Env } from "../types";

const SLACK_API = "https://slack.com/api";
const DISCORD_API = "https://discord.com/api/v10";
const TIMEOUT_MS = 10_000;
const SLACK_LIST_PAGE_SIZE = 1000;
// A workspace with more public channels than this is not searched to the end; a public channel past it is then
// answered as a name that is taken, which asks for another name rather than making a second channel.
const MAX_SLACK_LIST_PAGES = 50;
const SLACK_CREATE_SCOPE = "channels:manage";
const SLACK_LIST_SCOPE = "channels:read";

/**
 * The longest name a public channel may have, in characters, on each platform the agent creates channels on.
 *
 * @feature create_channel
 */
export const CHANNEL_NAME_MAX = { slack: 80, discord: 100 } as const;

// https://discord.com/developers/docs/resources/channel#channel-object-channel-types
const DISCORD_GUILD_TEXT = 0;
const DISCORD_GUILD_ANNOUNCEMENT = 5;

/** Why a channel name is refused: see {@link channelNameProblem}. */
export type NameProblem =
	| "empty"
	| "too_long"
	| "spaces"
	| "uppercase"
	| "characters";

/** A channel `create_channel` made or found. */
export interface ChannelLink {
	id: string;
	/** The name the platform gave the channel. */
	name: string;
	url: string;
}

/**
 * How inviting the requester to the channel they asked for ended: `not_needed` on Discord, where every member of
 * the server sees a public channel; `unknown` when the platform did not answer, so they may be in it or not.
 */
export type InviteOutcome =
	| { status: "invited" }
	| { status: "not_needed" }
	| { status: "missing_scope"; scope: string }
	| { status: "failed" }
	| { status: "unknown" };

/**
 * How a request to create a channel ended, as {@link ChannelCreator} answers:
 *
 * - `created`: the channel was made; `invite` tells whether the requester was added to it.
 * - `exists`: a public channel of the name is there already (archived, on Slack, when `archived`), so none was made.
 * - `taken`: the name is used by a channel the requester may not see (a private one), so none was made. It does not
 *   tell which channel, so as not to give away that it exists.
 * - `invalid_name`: the name breaks the platform's rules ({@link channelNameProblem}); `max` is its longest name.
 * - `unsupported`: the platform's channels cannot be made (Teams).
 * - `missing_scope`: the Slack app lacks `scope`; `missing_permission`: the Discord bot lacks Manage Channels;
 *   `restricted`: the Slack workspace's settings keep the app from creating channels.
 * - `failed`: nothing was made. `unknown`: the platform did not answer the request to make it (a timeout, a server
 *   error), so it may or may not have been made, and it is not asked again.
 */
export type ChannelCreation =
	| { status: "created"; channel: ChannelLink; invite: InviteOutcome }
	| { status: "exists"; channel: ChannelLink; archived: boolean }
	| { status: "taken" }
	| { status: "invalid_name"; problem: NameProblem; max: number }
	| { status: "unsupported" }
	| { status: "missing_scope"; scope: string }
	| { status: "missing_permission" }
	| { status: "restricted" }
	| { status: "failed" }
	| { status: "unknown" };

/**
 * Creates the public channel `name` on `requester`'s platform for them. It does not throw for what the platform
 * answers; see {@link ChannelCreation}.
 *
 * @throws {Error} If the platform's bot token (or Discord's server) is not set.
 */
export type ChannelCreator = (input: {
	name: string;
	requester: ChatUser;
}) => Promise<ChannelCreation>;

/**
 * Tells whether `name` can be a channel's name as it is, under the rules Slack and Discord share: not empty, at most
 * `max` characters, no whitespace, no uppercase letter, and only letters, digits, `-` and `_` otherwise. Discord
 * would turn uppercase letters and spaces into others itself, and so is refused them too, so that the channel gets
 * the name that was asked for.
 *
 * @returns The first rule `name` breaks, or `null` when it breaks none.
 * @feature create_channel
 */
export function channelNameProblem(
	name: string,
	max: number,
): NameProblem | null {
	if (name === "") {
		return "empty";
	}
	if ([...name].length > max) {
		return "too_long";
	}
	if (/\s/u.test(name)) {
		return "spaces";
	}
	if (/[\p{Lu}\p{Lt}]/u.test(name)) {
		return "uppercase";
	}
	if (!/^[\p{Ll}\p{Lm}\p{Lo}\p{M}\p{N}_-]+$/u.test(name)) {
		return "characters";
	}
	return null;
}

/**
 * Builds the {@link ChannelCreator} over the platforms' APIs with the Worker's secrets. Each looks for a channel of
 * the name first and makes none when there is one.
 *
 * - Slack: `conversations.list` (scope `channels:read`) for a public channel of the name, archived ones included,
 *   then `conversations.create` and `conversations.invite` of the requester (scope `channels:manage`) with
 *   `SLACK_BOT_TOKEN`. A name Slack says is taken that is not among the public channels is `taken`.
 * - Discord: `GET /guilds/{DISCORD_GUILD_ID}/channels` for a text or announcement channel of the name, which is
 *   `exists` when `@everyone` can see it and `taken` otherwise, then `POST /guilds/{DISCORD_GUILD_ID}/channels` of a
 *   text channel with `DISCORD_BOT_TOKEN` (permission Manage Channels). Nobody is invited, as every member of the
 *   server sees it.
 * - Teams: `unsupported`.
 *
 * A failure before the channel is asked for is `failed`; one of the request to make it that may have come after it
 * was made (no answer in {@link TIMEOUT_MS} ms, a server error, an unreadable answer) is `unknown`. Failures are
 * logged.
 *
 * @param deps `fetch` defaults to the global one; tests pass a fake.
 * @feature create_channel
 */
export function channelCreatorFor(
	env: Readonly<Partial<Env>>,
	deps: { fetch?: typeof fetch } = {},
): ChannelCreator {
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	return async ({ name, requester }) => {
		switch (requester.platform) {
			case "slack":
				return createSlackChannel(env, name, requester.userId, fetcher);
			case "discord":
				return createDiscordChannel(env, name, requester.userId, fetcher);
			case "teams":
				return { status: "unsupported" };
		}
	};
}

async function createSlackChannel(
	env: Readonly<Partial<Env>>,
	name: string,
	userId: string,
	fetcher: typeof fetch,
): Promise<ChannelCreation> {
	const problem = channelNameProblem(name, CHANNEL_NAME_MAX.slack);
	if (problem !== null) {
		return { status: "invalid_name", problem, max: CHANNEL_NAME_MAX.slack };
	}
	const token = env.SLACK_BOT_TOKEN?.trim() ?? "";
	if (token === "") {
		throw new Error("SLACK_BOT_TOKEN is not set");
	}

	let found: Awaited<ReturnType<typeof findSlackChannel>>;
	try {
		found = await findSlackChannel(name, token, fetcher);
	} catch (error) {
		console.error(`could not look for Slack channel #${name}`, error);
		return { status: "failed" };
	}
	if (found.status === "missing_scope") {
		return found;
	}
	if (found.status === "found") {
		return {
			status: "exists",
			channel: found.channel,
			archived: found.archived,
		};
	}

	const created = await slackPost(
		"conversations.create",
		{ name, is_private: false },
		token,
		fetcher,
	);
	if (created.kind === "unknown") {
		console.error(
			`Slack conversations.create of #${name} gave no answer`,
			created.error,
		);
		return { status: "unknown" };
	}
	if (created.kind === "refused") {
		console.error(
			`Slack conversations.create of #${name} answered HTTP ${created.httpStatus}`,
		);
		return { status: "failed" };
	}
	if (created.body.ok !== true) {
		return slackCreateRefusal(name, created.body);
	}
	const info = objectOf(created.body.channel);
	if (typeof info?.id !== "string") {
		console.error(
			`Slack conversations.create of #${name} answered no channel ID`,
		);
		return { status: "unknown" };
	}
	const channel = slackChannelLink(
		info.id,
		typeof info.name === "string" ? info.name : name,
	);
	return {
		status: "created",
		channel,
		invite: await inviteToSlackChannel(channel.id, userId, token, fetcher),
	};
}

function slackCreateRefusal(
	name: string,
	body: Record<string, unknown>,
): ChannelCreation {
	switch (body.error) {
		case "name_taken":
			return { status: "taken" };
		case "missing_scope":
			return {
				status: "missing_scope",
				scope: neededScope(body, SLACK_CREATE_SCOPE),
			};
		case "restricted_action":
			return { status: "restricted" };
		case "invalid_name_required":
			return {
				status: "invalid_name",
				problem: "empty",
				max: CHANNEL_NAME_MAX.slack,
			};
		case "invalid_name_maxlength":
			return {
				status: "invalid_name",
				problem: "too_long",
				max: CHANNEL_NAME_MAX.slack,
			};
		case "invalid_name":
		case "invalid_name_punctuation":
		case "invalid_name_specials":
			return {
				status: "invalid_name",
				problem: "characters",
				max: CHANNEL_NAME_MAX.slack,
			};
		default:
			console.error(
				`Slack conversations.create of #${name} failed: ${String(body.error ?? "unexpected response")}`,
			);
			return { status: "failed" };
	}
}

/**
 * Adds the Slack user `userId` to the channel `channelId` with `conversations.invite` (scope `channels:manage` for a
 * public channel), as `create_channel` does for its requester and the checklists for the person who joined. Someone
 * already in it counts as invited. Failures are logged.
 *
 * @param token The bot's token. `fetcher` is the global `fetch` or a test's fake.
 * @returns How it ended; `unknown` when Slack did not answer, so they may be in it or not.
 */
export async function inviteToSlackChannel(
	channelId: string,
	userId: string,
	token: string,
	fetcher: typeof fetch,
): Promise<InviteOutcome> {
	const answer = await slackPost(
		"conversations.invite",
		{ channel: channelId, users: userId },
		token,
		fetcher,
	);
	if (answer.kind === "unknown") {
		console.error(
			`Slack conversations.invite of ${userId} to ${channelId} gave no answer`,
			answer.error,
		);
		return { status: "unknown" };
	}
	if (answer.kind === "refused") {
		console.error(
			`Slack conversations.invite of ${userId} to ${channelId} answered HTTP ${answer.httpStatus}`,
		);
		return { status: "failed" };
	}
	if (answer.body.ok === true || answer.body.error === "already_in_channel") {
		return { status: "invited" };
	}
	if (answer.body.error === "missing_scope") {
		return {
			status: "missing_scope",
			scope: neededScope(answer.body, SLACK_CREATE_SCOPE),
		};
	}
	console.error(
		`Slack conversations.invite of ${userId} to ${channelId} failed: ${String(answer.body.error ?? "unexpected response")}`,
	);
	return { status: "failed" };
}

/**
 * Looks for the public channel `name` among the workspace's, archived ones included.
 *
 * @throws {Error} If Slack does not answer with the channels.
 */
async function findSlackChannel(
	name: string,
	token: string,
	fetcher: typeof fetch,
): Promise<
	| { status: "found"; channel: ChannelLink; archived: boolean }
	| { status: "absent" }
	| { status: "missing_scope"; scope: string }
> {
	let cursor = "";
	for (let page = 0; page < MAX_SLACK_LIST_PAGES; page++) {
		const query = new URLSearchParams({
			types: "public_channel",
			exclude_archived: "false",
			limit: String(SLACK_LIST_PAGE_SIZE),
		});
		if (cursor !== "") {
			query.set("cursor", cursor);
		}
		const response = await fetcher(`${SLACK_API}/conversations.list?${query}`, {
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) {
			// Not awaited: cancelling one branch of a cloned body never settles until the other is read.
			void response.body?.cancel();
			throw new Error(
				`Slack conversations.list answered HTTP ${response.status}`,
			);
		}
		const body = objectOf(await response.json().catch(() => null));
		if (body?.ok !== true) {
			if (body?.error === "missing_scope") {
				return {
					status: "missing_scope",
					scope: neededScope(body, SLACK_LIST_SCOPE),
				};
			}
			throw new Error(
				`Slack conversations.list failed: ${String(body?.error ?? "unexpected response")}`,
			);
		}
		const channels = Array.isArray(body.channels) ? body.channels : [];
		for (const each of channels) {
			const channel = objectOf(each);
			if (channel?.name === name && typeof channel.id === "string") {
				return {
					status: "found",
					channel: slackChannelLink(channel.id, name),
					archived: channel.is_archived === true,
				};
			}
		}
		const next = objectOf(body.response_metadata)?.next_cursor;
		if (typeof next !== "string" || next === "") {
			return { status: "absent" };
		}
		cursor = next;
	}
	console.warn(
		`stopped looking for Slack channel #${name} after ${MAX_SLACK_LIST_PAGES} pages of channels`,
	);
	return { status: "absent" };
}

/**
 * How a Slack call that changes something was answered: `refused` when Slack answered an HTTP error before doing
 * anything (a 4xx, such as being rate limited); `unknown` when it may have done it without telling (no answer, a
 * server error, an unreadable body).
 */
type SlackAnswer =
	| { kind: "answered"; body: Record<string, unknown> }
	| { kind: "refused"; httpStatus: number }
	| { kind: "unknown"; error: unknown };

async function slackPost(
	method: string,
	payload: Record<string, unknown>,
	token: string,
	fetcher: typeof fetch,
): Promise<SlackAnswer> {
	let response: Response;
	try {
		response = await fetcher(`${SLACK_API}/${method}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json; charset=utf-8",
			},
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		return { kind: "unknown", error };
	}
	if (!response.ok) {
		// Not awaited: cancelling one branch of a cloned body never settles until the other is read.
		void response.body?.cancel();
		return response.status >= 500
			? {
					kind: "unknown",
					error: new Error(`HTTP ${response.status}`),
				}
			: { kind: "refused", httpStatus: response.status };
	}
	const body = objectOf(await response.json().catch(() => null));
	return body === null
		? { kind: "unknown", error: new Error("unreadable response") }
		: { kind: "answered", body };
}

/** Returns the scope Slack's `missing_scope` error names in `needed`, or `fallback` when it names none. */
function neededScope(body: Record<string, unknown>, fallback: string): string {
	return typeof body.needed === "string" && body.needed !== ""
		? body.needed
		: fallback;
}

function slackChannelLink(id: string, name: string): ChannelLink {
	// slack.com/archives opens in the viewer's own workspace, without knowing the workspace's domain.
	return {
		id,
		name,
		url: `https://slack.com/archives/${encodeURIComponent(id)}`,
	};
}

async function createDiscordChannel(
	env: Readonly<Partial<Env>>,
	name: string,
	userId: string,
	fetcher: typeof fetch,
): Promise<ChannelCreation> {
	const problem = channelNameProblem(name, CHANNEL_NAME_MAX.discord);
	if (problem !== null) {
		return { status: "invalid_name", problem, max: CHANNEL_NAME_MAX.discord };
	}
	const token = env.DISCORD_BOT_TOKEN?.trim() ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (token === "" || guildId === "") {
		throw new Error("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set");
	}
	const headers = { Authorization: `Bot ${token}` };

	let found: Awaited<ReturnType<typeof findDiscordChannel>>;
	try {
		found = await findDiscordChannel(name, guildId, headers, fetcher);
	} catch (error) {
		console.error(`could not look for Discord channel #${name}`, error);
		return { status: "failed" };
	}
	if (found.status === "visible") {
		return { status: "exists", channel: found.channel, archived: false };
	}
	if (found.status === "hidden") {
		return { status: "taken" };
	}

	let response: Response;
	try {
		response = await fetcher(
			`${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/channels`,
			{
				method: "POST",
				headers: {
					...headers,
					"Content-Type": "application/json",
					"X-Audit-Log-Reason": encodeURIComponent(
						`create_channel requested by ${userId}`,
					),
				},
				body: JSON.stringify({ name, type: DISCORD_GUILD_TEXT }),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			},
		);
	} catch (error) {
		console.error(`Discord channel creation of #${name} gave no answer`, error);
		return { status: "unknown" };
	}
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		console.error(
			`Discord channel creation of #${name} answered HTTP ${response.status}: ${detail}`,
		);
		if (response.status >= 500) {
			return { status: "unknown" };
		}
		if (response.status === 403) {
			return { status: "missing_permission" };
		}
		// Only the name and the type are sent, so a body Discord refuses is one whose name it does not take.
		if (response.status === 400) {
			return {
				status: "invalid_name",
				problem: "characters",
				max: CHANNEL_NAME_MAX.discord,
			};
		}
		return { status: "failed" };
	}
	const info = objectOf(await response.json().catch(() => null));
	if (typeof info?.id !== "string") {
		console.error(`Discord channel creation of #${name} answered no channel`);
		return { status: "unknown" };
	}
	return {
		status: "created",
		channel: discordChannelLink(
			guildId,
			info.id,
			typeof info.name === "string" ? info.name : name,
		),
		invite: { status: "not_needed" },
	};
}

/**
 * Looks for a text or announcement channel named `name` in the guild: `visible` when `@everyone` can see one,
 * `hidden` when every one of the name is out of its sight. Discord lets channels share a name, so a hidden one is
 * still answered `hidden`, lest a second channel of the name be made beside it.
 *
 * @throws {Error} If Discord does not answer with the channels or the `@everyone` role.
 */
async function findDiscordChannel(
	name: string,
	guildId: string,
	headers: Record<string, string>,
	fetcher: typeof fetch,
): Promise<
	| { status: "visible"; channel: ChannelLink }
	| { status: "hidden" }
	| { status: "absent" }
> {
	const response = await fetcher(
		`${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/channels`,
		{ headers, signal: AbortSignal.timeout(TIMEOUT_MS) },
	);
	if (!response.ok) {
		void response.body?.cancel();
		throw new Error(
			`Discord guild channels lookup answered HTTP ${response.status}`,
		);
	}
	const list: unknown = await response.json().catch(() => null);
	if (!Array.isArray(list)) {
		throw new Error("Discord guild channels lookup returned no list");
	}
	const named = list.flatMap((each) => {
		const channel = objectOf(each);
		return channel !== null &&
			channel.name === name &&
			typeof channel.id === "string" &&
			(channel.type === DISCORD_GUILD_TEXT ||
				channel.type === DISCORD_GUILD_ANNOUNCEMENT)
			? [channel as Record<string, unknown> & { id: string }]
			: [];
	});
	if (named.length === 0) {
		return { status: "absent" };
	}
	const everyone = await discordEveryonePermissions(guildId, headers, fetcher);
	const visible = named.find((channel) =>
		everyoneCanView(everyone, channel, guildId),
	);
	return visible === undefined
		? { status: "hidden" }
		: {
				status: "visible",
				channel: discordChannelLink(guildId, visible.id, name),
			};
}

function discordChannelLink(
	guildId: string,
	id: string,
	name: string,
): ChannelLink {
	return {
		id,
		name,
		url: `https://discord.com/channels/${guildId}/${id}`,
	};
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
