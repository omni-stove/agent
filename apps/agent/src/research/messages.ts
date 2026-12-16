import { dictionary } from "../i18n/locale";
import type { ResearchSource } from "./search";

/**
 * The words of background research: what `web_search`'s `research` replies and refuses, and the summary posted to
 * the thread. `topic`, questions and answers are shown as they were given or found.
 *
 * @example
 *   researchWords(locale).accepted(questions, 30);
 */
export const researchWords = dictionary({
	ja: {
		accepted: (
			questions: readonly { question: string; source: ResearchSource }[],
			minutes: number,
		) =>
			[
				`次の ${questions.length} 件を裏で調べます。全部終わるか ${minutes} 分たったら、まとめてこのスレッドに投稿します`,
				...questions.map(
					({ question, source }, index) =>
						`${index + 1}. ${oneLine(question)}${source === "x" ? "（X）" : ""}`,
				),
			].join("\n"),
		busy: "このスレッドでは別の調べものがまだ動いています。そのまとめが投稿されてから、もう一度頼んでください",
		quota: (limit: number) =>
			`調べものを頼めるのは 1 人 24 時間に ${limit} 件までなので、受け付けられませんでした。時間をおいてから頼んでください`,
		topicMissing: "全体で知りたいことを topic に書いてください",
		topicTooLong: (max: number) => `topic は ${max} 文字以内にしてください`,
		questionCount: (max: number) =>
			`questions には調べる質問を 1〜${max} 件入れてください`,
		questionMissing: (number: number) =>
			`questions の ${number} 件目に質問 question がありません`,
		questionTooLong: (number: number, max: number) =>
			`questions の ${number} 件目の質問は ${max} 文字以内にしてください`,
		xUnavailable: (number: number) =>
			`questions の ${number} 件目は X で調べられません。source を web にしてください`,
		summary: (to: string, topic: string, body: string, sources: string) =>
			`${to} 調べもの「${oneLine(topic)}」のまとめです\n\n${body}\n\n${sources}`,
		answersAsFound: (to: string, topic: string, answers: string) =>
			`${to} 調べもの「${oneLine(topic)}」のまとめを書けなかったので、質問ごとの答えをそのまま載せます\n\n${answers}`,
		allFailed: (to: string, topic: string, lines: string) =>
			`${to} 調べもの「${oneLine(topic)}」は、どの質問にも答えが出ませんでした\n${lines}`,
		sourcesHeading: "*出典*",
		answeredLine: (number: number, question: string, urls: readonly string[]) =>
			`[${number}] ${oneLine(question)}\n${urls.length === 0 ? "　出典は返されず、確かめられていません" : urls.map((url) => `　${url}`).join("\n")}`,
		unansweredLine: (number: number, question: string, reason: string) =>
			`[${number}] ${oneLine(question)}\n　答えが出ませんでした（${reason}）`,
		answerBlock: (number: number, question: string, answer: string) =>
			`*[${number}] ${oneLine(question)}*\n${answer}`,
		reasons: {
			failed: "検索に失敗しました",
			refused: "この内容は調べられませんでした",
			no_answer: "答えが見つかりませんでした",
			unavailable: "X の検索が使えません",
			timeout: "時間内に終わりませんでした",
		},
	},
	en: {
		accepted: (questions, minutes) =>
			[
				`Researching these ${questions.length} in the background. Once all are done or ${minutes} minutes have passed, a summary is posted to this thread`,
				...questions.map(
					({ question, source }, index) =>
						`${index + 1}. ${oneLine(question)}${source === "x" ? " (X)" : ""}`,
				),
			].join("\n"),
		busy: "Other research is still running in this thread. Ask again once its summary is posted",
		quota: (limit) =>
			`Each person can ask for up to ${limit} pieces of research in 24 hours, so this was not taken. Ask again later`,
		topicMissing: "Give what to find out overall as topic",
		topicTooLong: (max) => `Keep topic within ${max} characters`,
		questionCount: (max) =>
			`Give 1 to ${max} questions to research in questions`,
		questionMissing: (number) =>
			`Question ${number} in questions has no question`,
		questionTooLong: (number, max) =>
			`Keep question ${number} in questions within ${max} characters`,
		xUnavailable: (number) =>
			`Question ${number} in questions cannot be searched on X. Set its source to web`,
		summary: (to, topic, body, sources) =>
			`${to} Here is the summary of the research "${oneLine(topic)}"\n\n${body}\n\n${sources}`,
		answersAsFound: (to, topic, answers) =>
			`${to} The summary of the research "${oneLine(topic)}" could not be written, so here are the answers to each question as found\n\n${answers}`,
		allFailed: (to, topic, lines) =>
			`${to} The research "${oneLine(topic)}" found no answer to any question\n${lines}`,
		sourcesHeading: "*Sources*",
		answeredLine: (number, question, urls) =>
			`[${number}] ${oneLine(question)}\n${urls.length === 0 ? "  No sources were returned, so this is not confirmed" : urls.map((url) => `  ${url}`).join("\n")}`,
		unansweredLine: (number, question, reason) =>
			`[${number}] ${oneLine(question)}\n  No answer (${reason})`,
		answerBlock: (number, question, answer) =>
			`*[${number}] ${oneLine(question)}*\n${answer}`,
		reasons: {
			failed: "the search failed",
			refused: "this could not be looked up",
			no_answer: "nothing was found",
			unavailable: "X search is not available",
			timeout: "it did not finish in time",
		},
	},
});

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}
