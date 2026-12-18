import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../conversation/conversation";
import type { Locale } from "../i18n/locale";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import type { MergedPullRequest } from "../types";

const LANGUAGES: Record<Locale, string> = { ja: "Japanese", en: "English" };

// More points made the card a list of features that ran past max_tokens and was cut off.
const MAX_POINTS = 3;
const BULLET = "• ";

// The model's thinking counts toward max_tokens and grows with the number of titles: at 1024, a day with many merges
// could spend it all before the first point.
const MAX_TOKENS = 8192;

function instructions(locale: Locale): string {
	return `Summarize, from the titles of merged pull requests, only the biggest changes that people using the product would notice. Do not try to cover everything: leave out small fixes, refactoring, and changes only developers would see. Say what changed for users; do not enumerate features (for example, do not write "search hotels, shops, the web and past posts"). Leave out pull request numbers, authors, and every name the implementation uses: functions, files, environment variables, tool names, internal components such as the planner, and the README. Use only what the titles say.

Write at most ${MAX_POINTS} points in ${LANGUAGES[locale]}, each a terse phrase rather than a sentence (about 25 characters in Japanese, about 8 words in English), one per line, each starting with "${BULLET}". In Japanese, end each with a noun or a plain verb, never with a polite or roundabout ending such as 「〜ようになります」「〜できるようになりました」「〜します」; write 「予約の取り消しに対応」, not 「予約を取り消せるようになります」. In English, write a headline such as "Bookings can be cancelled", not "You will now be able to cancel bookings". Plain text, no Markdown. Reply with the points alone, without a preface.`;
}

/**
 * Asks the conversation model to sum up, in at most three terse lines of 「• 」, the main changes users would notice
 * in the pull requests in `pulls`, from their titles. Used by `postMergedPullRequests` for the card of merged pull
 * requests, in place of listing them.
 *
 * Only the lines starting with 「• 」 are kept, the first three of them. When the reply was cut off at `max_tokens`,
 * its unfinished last line is dropped and logged, so that the card never shows a sentence cut midway.
 *
 * The tokens are logged rather than written to the usage ledger, whose rows each belong to a thread or a workflow
 * run, and this call belongs to neither.
 *
 * @param locale The channel's language, which the summary is written in whatever language the titles are in.
 * @returns The summary, or `null` when the Messages API fails or no whole point is left. Never rejects.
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
			max_tokens: MAX_TOKENS,
			output_config: { effort: "low" },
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
	const lines = response.content
		.filter(
			(block): block is Anthropic.Messages.TextBlock => block.type === "text",
		)
		.map((block) => block.text)
		.join("")
		.trim()
		.split("\n");
	if (response.stop_reason === "max_tokens") {
		console.warn(
			"merged pull requests summary hit max_tokens; dropped its last line:",
			lines.pop(),
		);
	}
	const points = lines
		.map((line) => line.trim())
		.filter((line) => line.startsWith(BULLET))
		.slice(0, MAX_POINTS);
	return points.length === 0 ? null : points.join("\n");
}
