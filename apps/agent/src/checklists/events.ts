import type { SlackBotIdentity } from "../chat/slack-team";
import { slackProfileIsOfWorkspace } from "../users/membership";
import type { ChecklistEvent } from "./types";

const SLACK_API = "https://slack.com/api";
const TIMEOUT_MS = 10_000;
// Slackbot is a user, not a bot, in what Slack gives of it.
const SLACKBOT = "USLACKBOT";
const USER_ID = /^[UW][A-Z0-9]+$/;
const CHANNEL_ID = /^[CG][A-Z0-9]+$/;

/** Why a Slack event starts no checklist. */
export type IgnoredJoinReason =
	/** It is not a `team_join` or `member_joined_channel` callback. */
	| "not_a_join"
	/** It is one, but not of the shape Slack sends; logged. */
	| "malformed"
	/** The agent itself joined. */
	| "self"
	| "bot"
	/** A multi-channel (`is_restricted`) or single-channel (`is_ultra_restricted`) guest. */
	| "guest"
	/** Someone of another workspace or organization, such as one in a Slack Connect channel. */
	| "other_workspace"
	| "deleted"
	/** Slack does not know the user. */
	| "not_found";

/** What a Slack event is to the checklists: the event that starts them, or why it starts none. */
export type SlackJoinReading =
	| { kind: "event"; event: ChecklistEvent }
	| { kind: "ignored"; reason: IgnoredJoinReason };

/** What {@link readSlackJoin} asks Slack. */
export interface SlackJoinDeps {
	/** Who the bot is and which workspace it is installed in (`botIdentity`). */
	identity: () => Promise<Pick<SlackBotIdentity, "teamId" | "userId">>;
	/**
	 * Returns the user `userId` as `users.info` gives them, or `null` when Slack does not know them
	 * ({@link slackUserReader}).
	 *
	 * @throws When Slack cannot be read.
	 */
	user: (userId: string) => Promise<Record<string, unknown> | null>;
}

/**
 * Turns a payload of Slack's Events API (the whole `event_callback`, as the Events URL receives it) into the event that
 * starts checklists: someone joining the workspace (`team_join`) or a channel (`member_joined_channel`). The agent
 * itself, bots, guests, the deleted and people of another workspace (`slackProfileIsOfWorkspace`) start none.
 *
 * `team_join` carries the user, so Slack is asked only who the bot is; `member_joined_channel` carries only their ID, so
 * they are read with `deps.user` unless it is the agent. A payload of either type that is not of the shape Slack sends
 * is logged and ignored.
 *
 * @returns The event, or why there is none.
 * @throws When Slack cannot be read to tell who joined, so that the caller can log it and Slack's retry can try again.
 */
export async function readSlackJoin(
	payload: unknown,
	deps: SlackJoinDeps,
): Promise<SlackJoinReading> {
	const envelope = objectOf(payload);
	const event = objectOf(envelope?.event);
	if (
		envelope?.type !== "event_callback" ||
		event === null ||
		(event.type !== "team_join" && event.type !== "member_joined_channel")
	) {
		return ignored("not_a_join");
	}
	if (event.type === "team_join") {
		const user = objectOf(event.user);
		const userId = user?.id;
		if (user === null || typeof userId !== "string" || !USER_ID.test(userId)) {
			return malformed("team_join", "it carries no user");
		}
		const identity = await deps.identity();
		if (!sameTeam(envelope.team_id, identity.teamId)) {
			return ignored("other_workspace");
		}
		if (userId === identity.userId) {
			return ignored("self");
		}
		const reason = refusal(user, identity.teamId);
		return reason === null
			? { kind: "event", event: { kind: "team_join", userId } }
			: ignored(reason);
	}
	const userId = event.user;
	const channelId = event.channel;
	if (typeof userId !== "string" || !USER_ID.test(userId)) {
		return malformed("member_joined_channel", "it carries no user");
	}
	if (typeof channelId !== "string" || !CHANNEL_ID.test(channelId)) {
		return malformed("member_joined_channel", "it carries no channel");
	}
	const identity = await deps.identity();
	if (!sameTeam(envelope.team_id, identity.teamId)) {
		return ignored("other_workspace");
	}
	if (userId === identity.userId) {
		return ignored("self");
	}
	if (typeof event.team === "string" && event.team !== identity.teamId) {
		return ignored("other_workspace");
	}
	const user = await deps.user(userId);
	if (user === null) {
		return ignored("not_found");
	}
	const reason = refusal(user, identity.teamId);
	return reason === null
		? {
				kind: "event",
				event: { kind: "member_joined_channel", userId, channelId },
			}
		: ignored(reason);
}

/**
 * Reads, out of the raw body of a request to the Slack webhook, an Events API callback of someone joining the
 * workspace (`team_join`) or a channel (`member_joined_channel`), which the Chat SDK does not hand to the agent.
 *
 * @param body The raw bytes as sent, already signature-checked.
 * @param contentType The request's `Content-Type`; `undefined` if absent.
 * @returns The callback's `type`, `team_id` and `event`, as {@link readSlackJoin} takes them, or `null` for anything
 *   else.
 */
export function slackJoinCallback(
	body: Uint8Array,
	contentType: string | undefined,
): Record<string, unknown> | null {
	const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
	if (type !== "application/json") {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return null;
	}
	const envelope = objectOf(parsed);
	const event = objectOf(envelope?.event);
	if (
		envelope?.type !== "event_callback" ||
		event === null ||
		(event.type !== "team_join" && event.type !== "member_joined_channel")
	) {
		return null;
	}
	return {
		type: "event_callback",
		...(envelope.team_id === undefined ? {} : { team_id: envelope.team_id }),
		event,
	};
}

/**
 * Builds the reader of {@link SlackJoinDeps.user} over Slack's `users.info` (scope `users:read`) with the bot's token.
 *
 * @param fetcher Defaults to the global `fetch`; tests pass a fake.
 * @returns A reader that gives `null` for a user Slack does not know and throws when Slack cannot be read.
 */
export function slackUserReader(
	token: string,
	fetcher: typeof fetch = (input, init) => fetch(input, init),
): SlackJoinDeps["user"] {
	return async (userId) => {
		if (token === "") {
			throw new Error("SLACK_BOT_TOKEN is not set");
		}
		const response = await fetcher(
			`${SLACK_API}/users.info?${new URLSearchParams({ user: userId })}`,
			{
				headers: { Authorization: `Bearer ${token}` },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			},
		);
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`Slack users.info answered HTTP ${response.status}`);
		}
		const body = objectOf(await response.json().catch(() => null));
		if (body?.ok !== true) {
			if (body?.error === "user_not_found") {
				return null;
			}
			throw new Error(
				`Slack users.info failed: ${String(body?.error ?? "unexpected response")}`,
			);
		}
		const user = objectOf(body.user);
		if (user === null) {
			throw new Error("Slack users.info returned no user");
		}
		return user;
	};
}

/** Why `user`, as Slack gives them, starts no checklist; `null` when they start one. */
function refusal(
	user: Record<string, unknown>,
	teamId: string,
): IgnoredJoinReason | null {
	if (user.is_bot === true || user.id === SLACKBOT) {
		return "bot";
	}
	if (user.deleted === true) {
		return "deleted";
	}
	if (user.is_restricted === true || user.is_ultra_restricted === true) {
		return "guest";
	}
	if (!slackProfileIsOfWorkspace(user, teamId)) {
		return "other_workspace";
	}
	return null;
}

/** An event without `team_id` is taken as the bot's workspace's, as Slack sends one only to the app's workspaces. */
function sameTeam(value: unknown, teamId: string): boolean {
	return value === undefined || value === teamId;
}

function ignored(reason: IgnoredJoinReason): SlackJoinReading {
	return { kind: "ignored", reason };
}

function malformed(type: string, why: string): SlackJoinReading {
	console.warn(`a Slack ${type} event was ignored, as ${why}`);
	return ignored("malformed");
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
