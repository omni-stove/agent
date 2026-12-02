import { dictionary } from "../i18n/locale";

/**
 * The words of the message posted to a thread when the planner's result arrives (`plannerSummary`), and of the
 * notice that its questions could not be taken. Issues are passed in as Markdown links and sizes already written
 * out.
 *
 * @example
 *   plannerWords(locale).parent("[#12](https://github.com/acme/app/issues/12)");
 */
export const plannerWords = dictionary({
	ja: {
		parent: (link: string) => `親 Issue: ${link}`,
		noReason: "理由は返ってきませんでした",
		failed: "計画を立てられませんでした。",
		reason: (reason: string) => `理由: ${reason}`,
		runLog: "実行の記録",
		doneWhen: (doneWhen: string) => `完了条件: ${doneWhen}`,
		truncatedHeading:
			"判断材料が大きすぎたため、planner にはこの範囲だけ渡します:",
		truncated: (title: string, partly: boolean, size: string) =>
			`• ${title}: ${partly ? "途中までを渡しました" : "渡していません"}（元の大きさ ${size}）`,
		noChildren: "子 Issue は作らず、親 Issue で進めます。",
		filedHeading: "こう進めます:",
		delegated: (count: number) =>
			`未決の点が ${count} 件ありましたが、全部任されているので推奨案で答えました。`,
		questions: (count: number) =>
			`決めてほしい点が ${count} 件あります。下のカードで答えてください。回答がそろうまで起票しません。`,
		notFiled: "まだ起票していません。",
		questionsUnreadable: (reason: string) =>
			`planner の質問を受け取れませんでした: ${reason}。親 Issue に planning を付け直して計画し直してください`,
	},
	en: {
		parent: (link: string) => `Parent issue: ${link}`,
		noReason: "No reason was given",
		failed: "Could not make a plan.",
		reason: (reason: string) => `Reason: ${reason}`,
		runLog: "Run log",
		doneWhen: (doneWhen: string) => `Done when: ${doneWhen}`,
		truncatedHeading:
			"The materials were too large, so the planner gets only this much of them:",
		truncated: (title: string, partly: boolean, size: string) =>
			`• ${title}: ${partly ? "passed up to where it was cut" : "not passed"} (originally ${size})`,
		noChildren: "No child issues; the work goes on in the parent issue.",
		filedHeading: "Here is how it will go:",
		delegated: (count: number) =>
			count === 1
				? "1 point was left open. It was left to the agent, so it was answered with the recommended option."
				: `${count} points were left open. All of them were left to the agent, so they were answered with the recommended options.`,
		questions: (count: number) =>
			`${count === 1 ? "1 point needs" : `${count} points need`} your decision. Answer on the card below. No issues are filed until every answer is in.`,
		notFiled: "No issues have been filed yet.",
		questionsUnreadable: (reason: string) =>
			`Couldn't take the planner's questions: ${reason}. Put the planning label on the parent issue again to plan again`,
	},
});
