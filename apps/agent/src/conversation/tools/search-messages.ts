import type { MessageSearcher } from "../../chat-search/types";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { searchMessagesWords } from "./lookup-messages";

/** The input of `search_messages`, as the model sends it. */
export interface SearchMessagesInput {
	query: string;
	after?: string;
	before?: string;
	sort?: "relevance" | "newest";
}

/** One post found, as the model sees it. */
export interface ShownHit {
	channel: string;
	author: string | null;
	text: string;
	/** When it was posted, in JST (`YYYY-MM-DD HH:mm`); empty when the platform gave no time. */
	posted_at: string;
	url: string | null;
}

/** What `search_messages` returns to the model. */
export interface SearchMessagesOutput {
	/** Where the search looked, for the model to tell the user what was not searched. */
	scope: string;
	results: ShownHit[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUERY_LENGTH = 500;

/** What each platform's search covers, as the tool tells the model. */
const SCOPES = {
	slack:
		"Slack のワークスペースの公開チャンネル（非公開チャンネルと DM は含まない）",
	discord:
		"Discord のサーバーで全員が読めるチャンネルとその公開スレッド（一部のロールだけのチャンネルは含まない）",
} as const;

/**
 * Builds the conversation tool `search_messages`, which searches the posts of the Slack workspace or Discord server
 * the turn is on with `searcher`, so that the model can find past discussions (「先月のリリースの話どこだっけ」).
 *
 * @param deps `platform` is the turn's, which the description and `scope` name; `actionToken` is Slack's
 *   `action_token` of the turn's post (`ConversationTurn.slackActionToken`), `null` elsewhere.
 * @feature search_messages
 */
export function searchMessagesTool(deps: {
	searcher: MessageSearcher;
	platform: keyof typeof SCOPES;
	actionToken: string | null;
}): ConversationTool<SearchMessagesInput, SearchMessagesOutput> {
	const scope = SCOPES[deps.platform];
	return {
		name: "search_messages",
		description: [
			`Search past posts in ${scope}. Link the posts you rely on with their url. When nothing is found, say`,
			"what the search does not cover.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Short keywords, not a sentence.",
				},
				after: {
					type: "string",
					description: "Only posts on or after this day (JST), as YYYY-MM-DD.",
				},
				before: {
					type: "string",
					description: "Only posts on or before this day (JST), as YYYY-MM-DD.",
				},
				sort: {
					type: "string",
					enum: ["relevance", "newest"],
					description: "relevance when omitted.",
				},
			},
			required: ["query"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = searchMessagesWords(context.locale);
			const text = typeof input.query === "string" ? input.query.trim() : "";
			if (text === "") {
				throw new ToolError(words.emptyQuery);
			}
			if ([...text].length > MAX_QUERY_LENGTH) {
				throw new ToolError(words.tooLong);
			}
			const after = dayOf(input.after, "after", words);
			const before = dayOf(input.before, "before", words);
			if (after !== null && before !== null && after > before) {
				throw new ToolError(words.reversed);
			}
			const hits = await deps.searcher.search(
				{
					text,
					after,
					before,
					sort: input.sort === "newest" ? "newest" : "relevance",
				},
				context.user,
				deps.actionToken,
			);
			return {
				scope,
				results: hits.map((hit) => ({
					channel: hit.channel.name ?? hit.channel.id,
					author: hit.author.name ?? hit.author.id,
					text: hit.text,
					posted_at: jstMinute(hit.postedAt),
					url: hit.url,
				})),
			};
		},
	};
}

function dayOf(
	value: unknown,
	name: string,
	words: ReturnType<typeof searchMessagesWords>,
): string | null {
	if (value === undefined || value === null || value === "") {
		return null;
	}
	if (
		typeof value !== "string" ||
		!DAY.test(value) ||
		Number.isNaN(Date.parse(`${value}T00:00:00Z`))
	) {
		throw new ToolError(words.badDay(name));
	}
	return value;
}

/**
 * Returns the ISO 8601 instant `instant` as a minute in JST (`YYYY-MM-DD HH:mm`), for the times tools show the
 * model; empty when `instant` is not a time.
 */
export function jstMinute(instant: string): string {
	const at = Date.parse(instant);
	if (Number.isNaN(at)) {
		return "";
	}
	return new Date(at + 9 * 60 * 60 * 1000)
		.toISOString()
		.slice(0, 16)
		.replace("T", " ");
}
