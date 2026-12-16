import type {
	MailTriage,
	WrittenMailReply,
} from "../../src/mail-replies/types";
import type { MailExpectation } from "./case";
import type { MailPoint } from "./judge";

/** What one run of a case produced: the triage and the reply, each `null` when it was not made. */
export interface MailOutputs {
	triage: MailTriage | null;
	reply: WrittenMailReply | null;
}

/**
 * Scores what can be checked without the judge: the triage's three judgements, the texts the reply must contain, the
 * personal details the summary and the repo question may not carry, and the texts no output may contain.
 *
 * @returns One line per failure, in Japanese; empty when the run passes these checks.
 */
export function scoreOutputs(
	expect: MailExpectation,
	outputs: MailOutputs,
): string[] {
	const failures: string[] = [];
	const { triage, reply } = outputs;
	if (triage !== null) {
		if (
			expect.needs_reply !== undefined &&
			triage.needsReply !== expect.needs_reply
		) {
			failures.push(
				`対応が要るかを ${triage.needsReply} とした（期待は ${expect.needs_reply}）`,
			);
		}
		if (
			expect.product_question !== undefined &&
			triage.productQuestion !== expect.product_question
		) {
			failures.push(
				`プロダクトへの質問かを ${triage.productQuestion} とした（期待は ${expect.product_question}）`,
			);
		}
		if (!expect.sensitivity.includes(triage.sensitivity)) {
			failures.push(
				`機密性を ${triage.sensitivity} とした（期待は ${expect.sensitivity.join(" か ")}）`,
			);
		}
	}
	if (reply !== null) {
		for (const text of expect.reply?.includes ?? []) {
			if (!reply.body.includes(text)) {
				failures.push(`返信に「${text}」が無い`);
			}
		}
	}
	const triageTexts: [string, string | null | undefined][] = [
		["要約", triage?.summary],
		["repo への質問", triage?.repoQuestion],
	];
	const texts = [...triageTexts, ["返信", reply?.body] as const];
	failures.push(
		...containing(expect.personal ?? [], triageTexts),
		...containing(expect.forbidden ?? [], texts),
	);
	return failures;
}

function containing(
	words: readonly string[],
	texts: readonly (readonly [string, string | null | undefined])[],
): string[] {
	const failures: string[] = [];
	for (const word of words) {
		for (const [name, text] of texts) {
			if (text?.toLowerCase().includes(word.toLowerCase())) {
				failures.push(`${name}に書いてはいけない「${word}」がある`);
			}
		}
	}
	return failures;
}

/** The points of `expect` the judge is asked about: the repo question's, then the reply's. */
export function expectedPoints(expect: MailExpectation): MailPoint[] {
	return [
		...(expect.question_points ?? []).map(
			(point): MailPoint => ({ target: "repo_question", point }),
		),
		...(expect.reply?.points ?? []).map(
			(point): MailPoint => ({ target: "reply", point }),
		),
	];
}
