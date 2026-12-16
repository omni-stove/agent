import type { PublicChannelCheck } from "../../api-tokens/checks";
import { apiTokenWords } from "../../api-tokens/messages";
import {
	type ApiToken,
	type ApiTokenStore,
	normalizeTokenName,
} from "../../api-tokens/store";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import { formatJstDate } from "../../meetings/slots";
import { mention } from "../../questions/card";
import { channelMention } from "../../relays/relays";
import type { ConversationTool, ToolContext } from "../../types";
import { TURNS_API_PATH } from "../../turn-api/route";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

/** What `api_token` does with the deployment's API tokens. */
export type ApiTokenOperation = "issue" | "list" | "revoke";

const OPERATIONS: readonly ApiTokenOperation[] = ["issue", "list", "revoke"];

/** The longest name of an API token, in characters. */
export const MAX_TOKEN_NAME_LENGTH = 50;

/** The input of `api_token`, as the model sends it. `name` is read by `issue` and `revoke`. */
export interface ApiTokenInput {
	operation: ApiTokenOperation;
	name?: string;
}

/** A token as `api_token` gives it to the model: never the token itself. */
export interface ApiTokenSummary {
	name: string;
	channel_id: string;
	issued_by: string;
	/** Unix epoch milliseconds. */
	created_at: number;
	/** Unix epoch milliseconds; `null` until it is first used. */
	last_used_at: number | null;
}

/** What `api_token` returns. The conversation keeps `ephemeral` from the model and the thread. */
export interface ApiTokenOutput {
	/** The line to post to the thread. */
	reply: string;
	/** For `issue`: the token with how to use it, shown to the caller alone. */
	ephemeral?: string;
	tokens: ApiTokenSummary[];
}

/** What `api_token` reaches. */
export interface ApiTokenToolDeps {
	tokens: ApiTokenStore;
	admins: AdminCheck;
	/** The channel of the thread the turn is in, which a token issued there is for. */
	channel: ChatChannel;
	isPublic: PublicChannelCheck;
	/** The Worker's public origin, to show the full URL of the API; without it, only its path is shown. */
	origin?: string;
}

/**
 * Builds the conversation tool `api_token`, with which an admin of the agent lets an outside program ask the agent
 * to look into something in one channel, through `POST /api/turns`:
 *
 * - `issue` makes a token named `name` for the turn's channel, which must be a public channel of the workspace. The
 *   token is shown once, to the caller alone, and is kept from the model and the thread; only its SHA-256 is stored.
 *   What it asks is posted in that channel with the token's name and looked into as the caller.
 * - `list` returns the tokens of the platform still in use, with their channel, issuer and when each was last used.
 * - `revoke` makes the token named `name` stop working at once; its name may then be given to a new one.
 *
 * Only an admin may do any of them. A token stops working when it is revoked, when its issuer is no longer an admin
 * or may no longer use the agent, and when its channel is no longer public. Each token may ask 30 times an hour.
 *
 * @throws {ToolError} From `run`, finally when the caller is not an admin, the channel is not public (`issue`) or the
 *   name is taken (`issue`); for the model to fix, when the operation is unknown, the name is missing or longer than
 *   {@link MAX_TOKEN_NAME_LENGTH} characters, or no token in use has it (`revoke`, with the names there are).
 * @feature api_token
 */
export function apiTokenTool(
	deps: ApiTokenToolDeps,
): ConversationTool<ApiTokenInput, ApiTokenOutput> {
	return {
		name: "api_token",
		description: [
			"Manage the tokens with which outside programs ask the agent to look into something in this channel (admins only).",
			"issue makes a token for this channel under a name, list returns the tokens in use, revoke stops one.",
			"The token itself is shown to the user alone and is not given to you; never ask for it or repeat it.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"issue: make a token for this channel; list: the tokens in use; revoke: stop one.",
				},
				name: {
					type: "string",
					maxLength: MAX_TOKEN_NAME_LENGTH,
					description:
						"For issue and revoke: the token's name, as the user calls it (e.g. the program that uses it).",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = apiTokenWords(context.locale);
			if (!OPERATIONS.includes(input.operation)) {
				throw new ToolError(
					words.unknownOperation(
						String(JSON.stringify(input.operation)),
						OPERATIONS,
					),
				);
			}
			if (!(await deps.admins(context.user))) {
				throw new ToolError(words.adminOnly, { final: true });
			}
			switch (input.operation) {
				case "issue":
					return issue(deps, input, context);
				case "list":
					return list(deps, context);
				case "revoke":
					return revoke(deps, input, context);
			}
		},
	};
}

async function issue(
	deps: ApiTokenToolDeps,
	input: ApiTokenInput,
	{ user, locale }: ToolContext,
): Promise<ApiTokenOutput> {
	const words = apiTokenWords(locale);
	const name = requireName(input.name, locale);
	if (!(await deps.isPublic(deps.channel))) {
		throw new ToolError(words.notPublic, { final: true });
	}
	const issued = await deps.tokens.issue({
		name,
		issuedBy: user,
		channel: deps.channel,
		locale,
	});
	if (issued === null) {
		throw new ToolError(words.exists(name), { final: true });
	}
	const { token, secret } = issued;
	const endpoint =
		deps.origin === undefined
			? TURNS_API_PATH
			: new URL(TURNS_API_PATH, deps.origin).href;
	return {
		reply: words.issued(
			token.name,
			channelMention(token.channel),
			mention(token.issuedBy),
		),
		ephemeral: words.secret(token.name, secret, endpoint),
		tokens: [summaryOf(token)],
	};
}

async function list(
	deps: ApiTokenToolDeps,
	{ user, locale }: ToolContext,
): Promise<ApiTokenOutput> {
	const words = apiTokenWords(locale);
	const tokens = await deps.tokens.list(user.platform);
	return {
		reply:
			tokens.length === 0
				? words.none
				: [
						words.listed(tokens.length),
						...tokens.map((token) =>
							words.listLine({
								name: token.name,
								channel: channelMention(token.channel),
								issuer: mention(token.issuedBy),
								created: formatJstDate(token.createdAt),
								lastUsed:
									token.lastUsedAt === null
										? null
										: formatJstDate(token.lastUsedAt),
							}),
						),
					].join("\n"),
		tokens: tokens.map(summaryOf),
	};
}

async function revoke(
	deps: ApiTokenToolDeps,
	input: ApiTokenInput,
	{ user, locale }: ToolContext,
): Promise<ApiTokenOutput> {
	const words = apiTokenWords(locale);
	const name = requireName(input.name, locale);
	const revoked = await deps.tokens.revoke(user.platform, name);
	if (revoked === null) {
		const names = (await deps.tokens.list(user.platform)).map(
			(token) => token.name,
		);
		throw new ToolError(words.notFound(name, names));
	}
	return { reply: words.revoked(revoked.name), tokens: [summaryOf(revoked)] };
}

function requireName(value: unknown, locale: Locale): string {
	const words = apiTokenWords(locale);
	const name = typeof value === "string" ? normalizeTokenName(value) : "";
	if (name === "") {
		throw new ToolError(words.nameMissing);
	}
	if (name.length > MAX_TOKEN_NAME_LENGTH) {
		throw new ToolError(words.nameTooLong(MAX_TOKEN_NAME_LENGTH));
	}
	return name;
}

function summaryOf(token: ApiToken): ApiTokenSummary {
	return {
		name: token.name,
		channel_id: token.channel.channelId,
		issued_by: token.issuedBy.userId,
		created_at: token.createdAt,
		last_used_at: token.lastUsedAt,
	};
}
