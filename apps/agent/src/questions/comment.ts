import type { ChatUser, QuestionRecord } from "../types";

/** The heading of the answers comment; the planner reads comments under it as the user's answers. */
export const ANSWERS_HEADING = "## 未決の点への回答";

/** The key {@link answersComment} looks a user's GitHub login up by. */
export function userKey(user: ChatUser): string {
	return `${user.platform}:${user.userId}`;
}

/**
 * Builds the comment that hands every answer of a request to the planner on the parent issue: for each
 * question, what was chosen (or the free text), who answered and whether it was left to the agent.
 *
 * @param questions The request's questions, all answered, in the planner's order.
 * @param logins GitHub logins by {@link userKey}. A user without one is written as `platform:userId`.
 *   Logins are written without `@` so that answering does not notify the answerer on GitHub.
 * @throws If a question is unanswered: the planner would take the missing answer as decided.
 */
export function answersComment(
	questions: readonly QuestionRecord[],
	logins: ReadonlyMap<string, string>,
): string {
	const sections = questions.map((question) => {
		const { answer } = question;
		if (answer === null) {
			throw new Error(`question ${question.questionId} is not answered`);
		}
		const heading = `### ${oneLine(question.question)}（質問 ID: \`${question.questionId}\`）`;
		const lines = [heading, ""];
		if (answer.optionId !== null) {
			const option = question.options.find((o) => o.id === answer.optionId);
			const label =
				option === undefined ? answer.optionId : oneLine(option.label);
			lines.push(`- 選んだもの: ${label}（\`${answer.optionId}\`）`);
		} else {
			lines.push(`- 回答（自由入力）: ${indent(answer.text ?? "")}`);
		}
		const key = userKey(answer.answeredBy);
		lines.push(`- 回答者: ${logins.get(key) ?? key}`);
		lines.push(
			answer.delegated
				? "- agent に任せたか: 任せた（推奨案を選んだ扱い）"
				: "- agent に任せたか: 任せていない",
		);
		return lines.join("\n");
	});
	return [
		ANSWERS_HEADING,
		"",
		"スレッドで次のとおり回答がありました。これを前提に計画し直してください。",
		"",
		sections.join("\n\n"),
		"",
	].join("\n");
}

// A heading or list item ends at a newline, so text that goes into one is kept on one line.
function oneLine(text: string): string {
	return text.replace(/\s*\n\s*/g, " ").trim();
}

// Free text may span lines; indenting the continuation keeps it inside its list item.
function indent(text: string): string {
	return text.trim().replace(/\n/g, "\n  ");
}
