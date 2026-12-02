import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../conversation/conversation";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import type { Locale } from "../i18n/locale";
import type { MergedPullRequest } from "../types";

const LANGUAGES: Record<Locale, string> = { ja: "Japanese", en: "English" };

function instructions(locale: Locale): string {
	return `Summarize what changed from the titles of merged pull requests. Group related pull requests into one point and say what each group changed for users of the product. Leave out pull request numbers, authors, and names the implementation uses (functions, files, environment variables) unless a point is about that very thing. Use only what the titles say.

Write at most 5 points in ${LANGUAGES[locale]}, one per line, each starting with "• ". Plain text, no Markdown. Reply with the points alone, without a preface.`;
}

/**
 * Asks the conversation model to sum up, in at most five lines of 「• 」, what the pull requests in `pulls`
 * changed, from their titles. Used by `postMergedPullRequests` for the card of merged pull requests, in place of
 * listing them.
 *
 * The tokens are logged rather than written to the usage ledger, whose rows each belong to a thread or a workflow
 * run, and this call belongs to neither.
 *
 * @param locale The channel's language, which the summary is written in whatever language the titles are in.
 * @returns The summary, or `null` when the Messages API fails or returns no text. Never rejects.
 */
export async function mergedGist(
	messages: MessagesClient,
	pulls: readonly MergedPullRequest[],
	locale: Locale,
): Promise<string | null> {
	let response: Anthropic.Messages.Message;
	try {
		response = await messages.create({
			model: DEFAULT_CONVERSATION_MODEL,
			max_tokens: 1024,
			system: instructions(locale),
			messages: [
				{
					role: "user",
					content: pulls.map((pull) => `- ${pull.title}`).join("\n"),
				},
			],
		});
	} catch (error) {
		console.error("failed to summarize the merged pull requests", error);
		return null;
	}
	const { usage } = response;
	console.log(
		`merged pull requests summary: ${response.model} (in ${usage.input_tokens}, out ${usage.output_tokens})`,
	);
	const text = response.content
		.filter(
			(block): block is Anthropic.Messages.TextBlock => block.type === "text",
		)
		.map((block) => block.text)
		.join("")
		.trim();
	return text === "" ? null : text;
}
