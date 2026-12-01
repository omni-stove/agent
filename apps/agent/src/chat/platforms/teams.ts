import { createTeamsAdapter } from "@chat-adapter/teams";
import type { ChatPlatform } from "./types";

/** Where the Bot Framework takes the bot's posts when no incoming activity has named another service URL. */
export const DEFAULT_TEAMS_SERVICE_URL =
	"https://smba.trafficmanager.net/teams/";

// The Teams adapter base64url-encodes both of its parts, as the conversation ID and the service URL contain colons.
const THREAD_ID = /^teams:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;

// Group chats and meetings have `19:…@thread.v2` conversations too; only team channels have these suffixes.
const CHANNEL_THREAD =
	/^(19:[^\s/?#;]+@thread\.(?:tacv2|skype));messageid=(\d+)$/;

const USER_ID = /^@?(29:[A-Za-z0-9_-]+)$/;

// `@name` is how the adapter hands over `<at>name</at>`; a display name with spaces leaves its later words behind.
const LEADING_MENTION = /^\s*(?:<at>[^<]*<\/at>|@[^\s]+)\s*/i;

const BEARER = /^Bearer\s+\S+$/i;

const REFUSED_CHANNEL_TYPES = new Set(["private", "shared"]);

/**
 * Microsoft Teams, through the Chat SDK's Teams adapter. Thread IDs are
 * `teams:<base64url conversation ID>:<base64url service URL>`; a channel thread's conversation ID is
 * `19:…@thread.tacv2;messageid=<root message ID>`.
 *
 * Only threads in a team's standard channels are read: those of personal and group chats have no channel to
 * link to, and a webhook from a private or shared channel is refused when the activity names its type. Files
 * attached in channels cannot be read.
 */
export const teamsPlatform: ChatPlatform = {
	name: "teams",
	secrets: ["TEAMS_APP_ID", "TEAMS_APP_PASSWORD"],

	createAdapter(env) {
		const tenantId = env.TEAMS_APP_TENANT_ID?.trim() ?? "";
		return createTeamsAdapter({
			appId: env.TEAMS_APP_ID ?? "",
			appPassword: env.TEAMS_APP_PASSWORD ?? "",
			...(tenantId === ""
				? { appType: "MultiTenant" as const }
				: { appType: "SingleTenant" as const, appTenantId: tenantId }),
		});
	},

	async verifyWebhook(request) {
		// The adapter verifies the Bot Framework's JWT; checking its signature here would mean fetching the OpenID
		// keys a second time on every request. A request without a token is refused before it wakes the Agent.
		if (!BEARER.test(request.headers.get("Authorization") ?? "")) {
			return {
				ok: false,
				status: 401,
				error: "missing Authorization: Bearer token",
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
		// The adapter turns `@name` into `<at>name</at>` without the mention entity Teams needs to notify, and the
		// user's display name is not known from their ID; the bare ID names them without notifying anyone.
		return userId;
	},

	mentionedUserId(text) {
		return USER_ID.exec(text)?.[1] ?? null;
	},

	stripLeadingMention(text) {
		return text.replace(LEADING_MENTION, "");
	},

	channelThreadId(channelId, env) {
		const serviceUrl =
			env.TEAMS_SERVICE_URL?.trim() || DEFAULT_TEAMS_SERVICE_URL;
		return `teams:${encodePart(channelId)}:${encodePart(serviceUrl)}`;
	},

	fileDownloader() {
		// Teams does not hand the bot the files attached in a channel; reading them from the team's SharePoint would
		// need the tenant-wide Files.ReadWrite.All.
		return null;
	},

	unreadableFileReason: "Teams のチャンネルに添付されたファイルは読めません",
};

/** A thread in a team channel: the channel's ID and the ID of the post the thread replies to. */
interface ChannelThread {
	channelId: string;
	rootId: string;
}

function channelThread(threadId: string): ChannelThread | null {
	const match = THREAD_ID.exec(threadId);
	if (match === null || decodePart(match[2]) === null) {
		return null;
	}
	const thread = CHANNEL_THREAD.exec(decodePart(match[1]) ?? "");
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
	let activity: unknown;
	try {
		activity = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return null;
	}
	const channel = property(property(activity, "channelData"), "channel");
	const type =
		property(channel, "type") ?? property(channel, "membershipType");
	return typeof type === "string" ? type.toLowerCase() : null;
}

function property(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null && key in value
		? (value as Record<string, unknown>)[key]
		: undefined;
}
