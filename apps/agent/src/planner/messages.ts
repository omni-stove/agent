import { dictionary } from "../i18n/locale";

/**
 * The words of the message posted to a thread when the planner's result arrives (`plannerSummary`), and of the
 * notice that its questions could not be taken. Issues are passed in as Markdown links and sizes already written
 * out.
 *
 * @example
 *   plannerWords(locale).title("[#12](https://github.com/acme/app/issues/12)", "通知をまとめる");
 */
export const plannerWords = dictionary({
	ja: {
		title: (parent: string, title: string) => `${parent} **${title}**`,
		noReason: "理由不明",
		failed: (parent: string, reason: string) =>
			`${parent} の計画を立てられず（${reason}）`,
		runLog: "実行の記録",
		doneWhen: (doneWhen: string) => `完了条件: ${doneWhen}`,
		truncatedHeading: "判断材料が大きすぎるため、planner に渡した範囲:",
		truncated: (title: string, partly: boolean, size: string) =>
			`• ${title}: ${partly ? "途中まで" : "渡さず"}（元 ${size}）`,
		noChildren: "子 Issue は作らず親 Issue で進める",
		filedHeading: "こう進める:",
		delegated: (count: number) =>
			`未決の点 ${count} 件は任されたので推奨案で回答`,
		notFiled: "まだ起票していない",
		questionsUnreadable: (reason: string) =>
			`planner の質問を受け取れず: ${reason}。親 Issue に planning を付け直すと計画し直す`,
	},
	en: {
		title: (parent: string, title: string) => `${parent} **${title}**`,
		noReason: "no reason given",
		failed: (parent: string, reason: string) =>
			`Could not plan ${parent} (${reason})`,
		runLog: "Run log",
		doneWhen: (doneWhen: string) => `Done when: ${doneWhen}`,
		truncatedHeading: "The materials were too large; the planner got only:",
		truncated: (title: string, partly: boolean, size: string) =>
			`• ${title}: ${partly ? "up to a cut" : "nothing"} (originally ${size})`,
		noChildren: "No child issues; the work goes on in the parent issue",
		filedHeading: "The plan:",
		delegated: (count: number) =>
			`${count === 1 ? "1 open point was" : `${count} open points were`} left to the agent and answered with the recommended ${count === 1 ? "option" : "options"}`,
		notFiled: "Nothing filed yet",
		questionsUnreadable: (reason: string) =>
			`Couldn't take the planner's questions: ${reason}. Put the planning label on the parent issue again to plan again`,
	},
});
