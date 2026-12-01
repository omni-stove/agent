import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../conversation/conversation";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import type { ModelTokens } from "../types";
import type { PlannerResult } from "./types";

const INSTRUCTIONS = `Summarize the plan in the user message for the requester, who reads it in the chat thread to confirm the work will do what they asked. Say what will be built or changed and how. Keep every point that changes what gets built, and every command, file or name the request itself is about; leave out why the request was made and what only the person implementing or checking the work needs. Use only what the plan says. Make it as long as the plan needs.

The summary is posted between the plan's title and a link to its parent issue, followed by the list of its issues, so do not repeat the title or list the issues one by one. Write it in Markdown without headings (it is converted for the chat), in plain Japanese, and reply with the summary alone: no preface such as 「以下が要約です」.`;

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
 * @returns `text: null` when the Messages API fails or returns no text; the caller then posts the goal and
 *   done_when as they are. Never rejects.
 */
export async function planGist(
	messages: MessagesClient,
	result: PlannerResult,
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
			max_tokens: 1024,
			system: INSTRUCTIONS,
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
