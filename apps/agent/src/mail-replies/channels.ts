import type { ChatChannel } from "../channels/resolver";
import type { MembershipCheck } from "../chat/ingress";
import type { Env } from "../types";
import type { MailReplyStore } from "./store";
import type { MailConfidentialChannel } from "./types";

const SLACK_API = "https://slack.com/api";

/**
 * Why a channel cannot take the confidential mail:
 *
 * - `public`: anyone in the workspace can read it.
 * - `direct`: a DM or group DM.
 * - `notFound`: Slack does not show it to the agent, as with a private channel the agent is not in.
 * - `notMember`: the agent is not in it.
 * - `outside`: it is shared with another organization, or is being.
 * - `archived`.
 * - `unknown`: it is not on Slack, or Slack did not answer.
 */
export type ConfidentialChannelRefusal =
	| "public"
	| "direct"
	| "notFound"
	| "notMember"
	| "outside"
	| "archived"
	| "unknown";

/** Whether a channel can take the confidential mail, as {@link ConfidentialChannelCheck} answers. */
export type ConfidentialChannelVerdict =
	| { ok: true }
	| { ok: false; reason: ConfidentialChannelRefusal };

/**
 * Tells whether `channel` is a private channel of the workspace that the agent is in and no one outside the company
 * reads, where the confidential mail may be posted. It does not throw: what it cannot tell is `unknown`.
 */
export type ConfidentialChannelCheck = (
	channel: ChatChannel,
) => Promise<ConfidentialChannelVerdict>;

/**
 * Builds the {@link ConfidentialChannelCheck} over Slack's `conversations.info` with `SLACK_BOT_TOKEN` (scope
 * `groups:read`, and `channels:read` to tell a public channel). Watches are only made on Slack, so a channel of any
 * other platform is `unknown`. Failures are logged and answered `unknown`, so that no channel is set unchecked.
 *
 * @param deps `fetch` defaults to the global one; tests pass a fake.
 */
export function confidentialChannelCheckFor(
	env: Readonly<Partial<Env>>,
	deps: { fetch?: typeof fetch } = {},
): ConfidentialChannelCheck {
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	return async (channel) => {
		if (channel.platform !== "slack") {
			return { ok: false, reason: "unknown" };
		}
		try {
			return await slackVerdict(env, channel.channelId, fetcher);
		} catch (error) {
			console.error(
				`could not check whether Slack channel ${channel.channelId} can take confidential mail; not setting it`,
				error,
			);
			return { ok: false, reason: "unknown" };
		}
	};
}

async function slackVerdict(
	env: Readonly<Partial<Env>>,
	channelId: string,
	fetcher: typeof fetch,
): Promise<ConfidentialChannelVerdict> {
	const token = env.SLACK_BOT_TOKEN?.trim() ?? "";
	if (token === "") {
		throw new Error("SLACK_BOT_TOKEN is not set");
	}
	const response = await fetcher(
		`${SLACK_API}/conversations.info?${new URLSearchParams({ channel: channelId })}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(
			`Slack conversations.info answered HTTP ${response.status}`,
		);
	}
	const body = objectOf(await response.json().catch(() => null));
	if (body?.ok !== true) {
		if (body?.error === "channel_not_found") {
			return { ok: false, reason: "notFound" };
		}
		throw new Error(
			`Slack conversations.info failed: ${String(body?.error ?? "unexpected response")}`,
		);
	}
	const info = objectOf(body.channel);
	if (info === null) {
		throw new Error("Slack conversations.info returned no channel");
	}
	if (info.is_im === true || info.is_mpim === true) {
		return { ok: false, reason: "direct" };
	}
	if (info.is_private !== true && info.is_group !== true) {
		return { ok: false, reason: "public" };
	}
	if (info.is_ext_shared === true || info.is_pending_ext_shared === true) {
		return { ok: false, reason: "outside" };
	}
	if (info.is_archived === true) {
		return { ok: false, reason: "archived" };
	}
	if (info.is_member !== true) {
		return { ok: false, reason: "notMember" };
	}
	return { ok: true };
}

/**
 * Wraps `membership` so that no one may use the agent in the private channel the confidential mail is posted in: the
 * agent only posts there, and a post there, a mention included, is ignored as one by someone who may not use it. Give
 * the result to `ChatIngress` as its `membership`.
 *
 * When the channel set cannot be read, the post is left to `membership`, as it was before the channel was set.
 */
export function outsideConfidentialChannel(
	membership: MembershipCheck,
	store: Pick<MailReplyStore, "confidentialChannel">,
): MembershipCheck {
	return async (user, location) => {
		if (location !== undefined) {
			const { channel } = location;
			let confidential: MailConfidentialChannel | null = null;
			try {
				confidential = await store.confidentialChannel(channel.platform);
			} catch (error) {
				console.error(
					`could not read the confidential mail channel of ${channel.platform}; ${channel.channelId} is checked as any other`,
					error,
				);
			}
			if (confidential?.channel.channelId === channel.channelId) {
				console.info(
					`${channel.platform} channel ${channel.channelId} takes only the confidential mail; posts there are not answered`,
				);
				return false;
			}
		}
		return membership(user, location);
	};
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
