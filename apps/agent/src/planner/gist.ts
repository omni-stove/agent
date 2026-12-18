import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../conversation/conversation";
import type { Locale } from "../i18n/locale";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import type { ModelTokens } from "../types";
import type { PlannerResult } from "./types";

const LANGUAGES: Record<Locale, string> = { ja: "Japanese", en: "English" };

// The model's thinking counts toward max_tokens and grows with the plan: at 1024, a large plan could leave the
// summary cut off or empty.
const MAX_TOKENS = 8192;

function instructions(locale: Locale): string {
	return `Summarize the plan for the requester. Say what will be built or changed and how. Keep every point that changes what gets built, said by what it does rather than by the names the implementation uses (functions, tables, files, environment variables, API methods); name one only when the request is about that very thing. Leave out why the request was made and what only the person implementing or checking the work needs. Use only what the plan says. Make it as long as the plan needs.

Leave out the plan's title and the list of its issues. Write in plain ${LANGUAGES[locale]} Markdown without headings, and reply with the summary alone, without a preface.`;
}

/** What {@link planGist} returns. */
export interface PlanGist {
	/** The summary to post in place of the plan's goal and done_when; `null` when it could not be made. */
	text: string | null;
	/** The tokens the call spent, for the usage ledger; empty when the call failed. */
	usage: ModelTokens[];
}

/**
 * Asks the conversation model to summarize `result` for the requester: what will be built and how, without the
 * request's background or what only the implementer needs. Used for the thread's post of the planner's result
 * (`plannerSummary`'s `gist`).
 *
 * The goal and done_when stay as the planner wrote them, because they also open the parent issue's body, where
 * the detail is wanted.
 *
 * @param locale The thread's language, which the summary is written in whatever language the plan is in.
 * @returns `text: null` when the Messages API fails or returns no text; the caller then posts the goal and
 *   done_when as they are. Never rejects.
 */
export async function planGist(
	messages: MessagesClient,
	result: PlannerResult,
	locale: Locale,
): Promise<PlanGist> {
	const plan = {
		title: result.title,
		goal: result.goal,
		done_when: result.done_when,
		issues: result.issues.map((issue) => ({
			title: issue.title,
			task: issue.task,
		})),
	};
	let response: Anthropic.Messages.Message;
	try {
		response = await messages.create({
			model: DEFAULT_CONVERSATION_MODEL,
			max_tokens: MAX_TOKENS,
			output_config: { effort: "low" },
			system: instructions(locale),
			messages: [{ role: "user", content: JSON.stringify(plan, null, 2) }],
		});
	} catch (error) {
		console.error("failed to summarize the planner's result", error);
		return { text: null, usage: [] };
	}
	const text = response.content
		.filter(
			(block): block is Anthropic.Messages.TextBlock => block.type === "text",
		)
		.map((block) => block.text)
		.join("")
		.trim();
	const { usage } = response;
	return {
		text: text === "" ? null : text,
		usage: [
			{
				model: response.model,
				inputTokens: usage.input_tokens,
				outputTokens: usage.output_tokens,
				cacheReadTokens: usage.cache_read_input_tokens ?? 0,
				cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
			},
		],
	};
}
