import { createTeamsAdapter, type TeamsAdapter } from "@chat-adapter/teams";
import {
	type DisplayName,
	displayNames,
	recordDisplayNames,
} from "../../users/display-names";
import { threadFileWords } from "../files-messages";
import type { ChatPlatform, PlatformAdapter } from "./types";

/** Where the Bot Framework takes the bot's posts when no incoming activity has named another service URL. */
export const DEFAULT_TEAMS_SERVICE_URL =
	"https://smba.trafficmanager.net/teams/";

// The Teams adapter base64url-encodes both of its parts, as the conversation ID and the service URL contain colons.
const THREAD_ID = /^teams:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;

// Group chats and meetings have `19:…@thread.v2` conversations too; only team channels have these suffixes.
const CHANNEL_THREAD =
	/^(19:[^\s/?#;]+@thread\.(?:tacv2|skype));messageid=(\d+)$/;

const USER_ID = /^@?(29:[A-Za-z0-9_-]+)$/;

// The lookbehind keeps the `29:` inside a longer ID or word from being read as a user ID.
const USER_IDS_IN_TEXT = /(?<![\w:-])29:[A-Za-z0-9_-]+/g;

// Only text that users read is renamed: IDs and button values must reach Teams and come back as they were.
const TEXT_KEYS = new Set([
	"markdown",
	"raw",
	"content",
	"label",
	"title",
	"subtitle",
	"tooltip",
	"alt",
	"fallbackText",
]);

// `@name` is how the adapter hands over `<at>name</at>`; a display name with spaces leaves its later words behind.
const LEADING_MENTION = /^\s*(?:<at>[^<]*<\/at>|@[^\s]+)\s*/i;

const BEARER = /^Bearer\s+\S+$/i;

const REFUSED_CHANNEL_TYPES = new Set(["private", "shared"]);

/**
 * Microsoft Teams, through the Chat SDK's Teams adapter. Thread IDs are
 * `teams:<base64url conversation ID>:<base64url service URL>`; a channel thread's conversation ID is
 * `19:…@thread.tacv2;messageid=<root message ID>`.
 *
 * The bot is a SingleTenant one: only activities from the tenant `TEAMS_APP_TENANT_ID` are taken.
 *
 * Only threads in a team's standard channels are read: those of personal and group chats have no channel to
 * link to, and a webhook from a private or shared channel is refused when the activity names its type. Files
 * attached in channels cannot be read.
 */
export const teamsPlatform: ChatPlatform = {
	name: "teams",
	secrets: ["TEAMS_APP_ID", "TEAMS_APP_PASSWORD", "TEAMS_APP_TENANT_ID"],

	createAdapter(env) {
		const adapter = createTeamsAdapter({
			appId: env.TEAMS_APP_ID ?? "",
			appPassword: env.TEAMS_APP_PASSWORD ?? "",
			appType: "SingleTenant",
			appTenantId: env.TEAMS_APP_TENANT_ID?.trim() ?? "",
		});
		return withDisplayNames(adapter, env.DB);
	},

	async verifyWebhook(request, env) {
		// The adapter verifies the Bot Framework's JWT; checking its signature here would mean fetching the OpenID
		// keys a second time on every request. A request without a token is refused before it wakes the Agent.
		if (!BEARER.test(request.headers.get("Authorization") ?? "")) {
			return {
				ok: false,
				status: 401,
				error: "missing Authorization: Bearer token",
			};
		}
		// The Bot Framework's JWT is issued for the app, not for a tenant, so it holds for an activity from any tenant
		// the app was ever installed in; their members would get answers built from this tenant's data. An activity
		// naming no tenant is refused too, as it cannot be shown to come from this one.
		const tenantId = activityTenantId(request.body);
		const expectedTenantId = env.TEAMS_APP_TENANT_ID?.trim() ?? "";
		if (
			tenantId === null ||
			tenantId.toLowerCase() !== expectedTenantId.toLowerCase()
		) {
			console.warn(
				`refused a Teams activity from tenant ${tenantId ?? "(none)"}`,
			);
			return {
				ok: false,
				status: 403,
				error: "this tenant is not served",
			};
		}
		const channelType = activityChannelType(request.body);
		if (channelType !== null && REFUSED_CHANNEL_TYPES.has(channelType)) {
			return {
				ok: false,
				status: 403,
				error: `${channelType} channels are not supported`,
			};
		}
		return { ok: true };
	},

	parseThreadId(threadId) {
		const thread = channelThread(threadId);
		if (thread === null) {
			return null;
		}
		return {
			channel: { platform: "teams", channelId: thread.channelId },
			url: teamsMessageUrl(thread.channelId, thread.rootId),
		};
	},

	messageLink(threadId, messageId) {
		const thread = channelThread(threadId);
		if (thread === null || messageId === "") {
			return null;
		}
		const url = teamsMessageUrl(thread.channelId, messageId);
		// Without `parentMessageId`, Teams opens a reply as if it were a post of its own.
		return messageId === thread.rootId
			? url
			: `${url}?${new URLSearchParams({ parentMessageId: thread.rootId })}`;
	},

	mention(userId) {
		// The adapter turns `@name` into `<at>name</at>` without the mention entity Teams needs to notify. The bare
		// ID is replaced with the user's display name when the post is sent (see `withDisplayNames`).
		return userId;
	},
	cardLink(label, url) {
		return `[${label}](${url})`;
	},

	mentionedUserId(text) {
		return USER_ID.exec(text)?.[1] ?? null;
	},

	stripLeadingMention(text) {
		return text.replace(LEADING_MENTION, "");
	},

	channelThreadId(channelId, env) {
		// The service URL of a received activity is not remembered: a scheduled post has no activity to take it from.
		const serviceUrl =
			env.TEAMS_SERVICE_URL?.trim() || DEFAULT_TEAMS_SERVICE_URL;
		return `teams:${encodePart(channelId)}:${encodePart(serviceUrl)}`;
	},

	postThreadId(channelId, messageId, env) {
		const serviceUrl =
			env.TEAMS_SERVICE_URL?.trim() || DEFAULT_TEAMS_SERVICE_URL;
		return `teams:${encodePart(`${channelId};messageid=${messageId}`)}:${encodePart(serviceUrl)}`;
	},

	uploadedFiles() {
		return [];
	},

	fileDownloader() {
		// Teams does not hand the bot the files attached in a channel; reading them from the team's SharePoint would
		// need the tenant-wide Files.ReadWrite.All.
		return null;
	},

	unreadableFileReason(locale) {
		return threadFileWords(locale).teamsUnreadable;
	},
};

/**
 * Makes the Teams adapter `adapter` name users by their display names, which a Teams mention of a bare ID does
 * not show (see `teamsPlatform.mention`), and returns it.
 *
 * - Each webhook activity that the adapter accepted (a 2xx answer, so its token was verified) stores the names of
 *   its sender and of the users it mentions into `user_links` (see {@link recordDisplayNames}).
 * - Each post, ephemeral post and edit has the user IDs (`29:…`) in its text replaced with the stored names
 *   first. An ID whose name is not stored is left as is.
 *
 * @param db The Worker's D1 database, which holds `user_links`.
 */
export function withDisplayNames(
	adapter: TeamsAdapter,
	db: D1Database,
): PlatformAdapter {
	// Replaced when posting, not in `mention`: that is called while a card is built synchronously, where no name
	// can be looked up.
	const handleWebhook = adapter.handleWebhook.bind(adapter);
	adapter.handleWebhook = async (request, options) => {
		const body = await request.clone().text();
		const response = await handleWebhook(request, options);
		if (response.ok) {
			const names = activityDisplayNames(body);
			const recorded = recordDisplayNames(db, "teams", names).catch(
				(error: unknown) => {
					console.warn("storing Teams display names failed", error);
				},
			);
			if (options?.waitUntil === undefined) {
				await recorded;
			} else {
				options.waitUntil(recorded);
			}
		}
		return response;
	};
	const postMessage = adapter.postMessage.bind(adapter);
	adapter.postMessage = async (threadId, input) =>
		postMessage(threadId, await nameUsers(db, input));
	const postEphemeral = adapter.postEphemeral.bind(adapter);
	adapter.postEphemeral = async (threadId, userId, input) =>
		postEphemeral(threadId, userId, await nameUsers(db, input));
	const postChannelMessage = adapter.postChannelMessage.bind(adapter);
	adapter.postChannelMessage = async (channelId, input) =>
		postChannelMessage(channelId, await nameUsers(db, input));
	const editMessage = adapter.editMessage.bind(adapter);
	adapter.editMessage = async (threadId, messageId, input) =>
		editMessage(threadId, messageId, await nameUsers(db, input));
	return adapter;
}

/**
 * Reads the users an activity names with their display names: its sender (`from`) and the users its mention
 * entities point at. The bot itself and anything that is not a user ID (`29:…`) are left out.
 *
 * @returns The names, or none if `body` is not JSON.
 */
function activityDisplayNames(body: string): DisplayName[] {
	let activity: unknown;
	try {
		activity = JSON.parse(body);
	} catch {
		return [];
	}
	const people = [property(activity, "from")];
	const entities = property(activity, "entities");
	if (Array.isArray(entities)) {
		for (const entity of entities) {
			if (property(entity, "type") === "mention") {
				people.push(property(entity, "mentioned"));
			}
		}
	}
	return people.flatMap((person): DisplayName[] => {
		const userId = property(person, "id");
		const name = property(person, "name");
		return typeof userId === "string" &&
			typeof name === "string" &&
			USER_ID.test(userId)
			? [{ userId, name }]
			: [];
	});
}

/**
 * Returns `input`, a message as the Teams adapter takes it, with the user IDs in its text replaced with their
 * stored display names. Text is a string message and the {@link TEXT_KEYS} (and a field's `value`) of plain
 * objects in it, as in a card; other values are kept as they are.
 *
 * @returns `input` itself when its text has no user ID, without reading D1.
 */
async function nameUsers<T>(db: D1Database, input: T): Promise<T> {
	const userIds: string[] = [];
	mapText(input, (text) => {
		userIds.push(...(text.match(USER_IDS_IN_TEXT) ?? []));
		return text;
	});
	if (userIds.length === 0) {
		return input;
	}
	let names: Awaited<ReturnType<typeof displayNames>>;
	try {
		names = await displayNames(db, "teams", userIds);
	} catch (error) {
		console.warn("reading Teams display names failed", error);
		return input;
	}
	if (names.size === 0) {
		return input;
	}
	return mapText(input, (text) =>
		text.replace(USER_IDS_IN_TEXT, (userId) => names.get(userId) ?? userId),
	) as T;
}

function mapText(value: unknown, rename: (text: string) => string): unknown {
	if (typeof value === "string") {
		return rename(value);
	}
	return mapTextIn(value, rename);
}

function mapTextIn(value: unknown, rename: (text: string) => string): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => mapTextIn(item, rename));
	}
	if (!isPlainObject(value)) {
		return value;
	}
	const isField = value.type === "field";
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			typeof item === "string"
				? TEXT_KEYS.has(key) || (isField && key === "value")
					? rename(item)
					: item
				: mapTextIn(item, rename),
		]),
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/** A thread in a team channel: the channel's ID and the ID of the post the thread replies to. */
interface ChannelThread {
	channelId: string;
	rootId: string;
}

/**
 * Splits a Teams thread ID (`teams:<base64url conversation ID>:<base64url service URL>`) into its two parts.
 *
 * @returns The conversation ID and service URL as Teams gave them, or `null` when `threadId` is not a Teams thread
 *   ID the adapter could have written.
 * @example
 *   teamsThreadParts(threadId)?.conversationId; // "19:meeting_…@thread.v2"
 */
export function teamsThreadParts(
	threadId: string,
): { conversationId: string; serviceUrl: string } | null {
	const match = THREAD_ID.exec(threadId);
	if (match === null) {
		return null;
	}
	const conversationId = decodePart(match[1]);
	const serviceUrl = decodePart(match[2]);
	return conversationId === null || serviceUrl === null
		? null
		: { conversationId, serviceUrl };
}

function channelThread(threadId: string): ChannelThread | null {
	const parts = teamsThreadParts(threadId);
	if (parts === null) {
		return null;
	}
	const thread = CHANNEL_THREAD.exec(parts.conversationId);
	if (thread === null) {
		return null;
	}
	const [, channelId, rootId] = thread;
	return { channelId, rootId };
}

function teamsMessageUrl(channelId: string, messageId: string): string {
	return `https://teams.microsoft.com/l/message/${channelId}/${encodeURIComponent(messageId)}`;
}

function encodePart(value: string): string {
	return Buffer.from(value, "utf8").toString("base64url");
}

/** Decodes one base64url part of a thread ID, or returns `null` if it is not one the adapter could have written. */
function decodePart(part: string): string | null {
	const value = Buffer.from(part, "base64url").toString("utf8");
	return value !== "" && encodePart(value) === part ? value : null;
}

/**
 * Reads the channel type Teams puts in an activity's `channelData.channel` (`standard`, `private` or `shared`).
 *
 * @returns The type in lower case, or `null` if the body is not JSON or names none. Teams leaves it out of most
 *   message activities, and a private or shared channel's IDs look like a standard one's, so `null` does not
 *   mean the channel is standard.
 */
function activityChannelType(body: Uint8Array): string | null {
	const channel = property(
		property(parseActivity(body), "channelData"),
		"channel",
	);
	const type = property(channel, "type") ?? property(channel, "membershipType");
	return typeof type === "string" ? type.toLowerCase() : null;
}

/**
 * Reads the tenant an activity comes from: its `conversation.tenantId`, or `channelData.tenant.id` when the
 * conversation names none.
 *
 * @returns The tenant ID, or `null` if the body is not JSON or names no tenant.
 */
function activityTenantId(body: Uint8Array): string | null {
	const activity = parseActivity(body);
	for (const id of [
		property(property(activity, "conversation"), "tenantId"),
		property(property(property(activity, "channelData"), "tenant"), "id"),
	]) {
		if (typeof id === "string" && id.trim() !== "") {
			return id.trim();
		}
	}
	return null;
}

/** Parses a webhook body as JSON, or returns `undefined` if it is not JSON. */
function parseActivity(body: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(body));
	} catch {
		return undefined;
	}
}

function property(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null && key in value
		? (value as Record<string, unknown>)[key]
		: undefined;
}
