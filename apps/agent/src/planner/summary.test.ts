import { describe, expect, it } from "vitest";
import { twoQuestions } from "../questions/thread.test-helper";
import { plannerSummary } from "./summary";
import type { PlannerResult, PlannerWebhook } from "./types";

const result: PlannerResult = {
	title: "通知設定を新しい画面にする",
	goal: "通知の設定を1つの画面にまとめる",
	done_when: "新しい画面で通知を設定できる",
	issues: [
		{
			key: "screen",
			label: "implementation",
			title: "新しい通知設定画面を作る",
			task: "",
			check: "",
			files: [],
			blocked_by: [],
			existing_issue: null,
		},
		{
			key: "check",
			label: "manual",
			title: "本番で確かめる",
			task: "",
			check: "",
			files: [],
			blocked_by: ["screen"],
			existing_issue: null,
		},
	],
	questions: [],
	decisions: [],
	constraints: [],
	investigation: { read_files: [], changed_files: [], notes: "" },
};

function webhook(overrides: Partial<PlannerWebhook>): PlannerWebhook {
	return {
		repo: "omni-stove/agent",
		issue: 42,
		run_id: "7",
		run_url: "https://github.com/omni-stove/agent/actions/runs/7",
		status: "succeeded",
		result,
		filed: null,
		truncated_references: [],
		error: "",
		...overrides,
	};
}

const filed: PlannerWebhook["filed"] = {
	parent: {
		number: 42,
		url: "https://github.com/omni-stove/agent/issues/42",
	},
	issues: [
		{
			key: "screen",
			number: 43,
			url: "https://github.com/omni-stove/agent/issues/43",
		},
		{
			key: "check",
			number: 44,
			url: "https://github.com/omni-stove/agent/issues/44",
		},
	],
};

describe("plannerSummary", () => {
	it("起票されたら計画の要約・親 Issue のリンク・子 Issue の一覧を出す", () => {
		const text = plannerSummary(webhook({ filed }), {}, "ja");
		expect(text).toContain("**通知設定を新しい画面にする**");
		expect(text).toContain("通知の設定を1つの画面にまとめる");
		expect(text).toContain("完了条件: 新しい画面で通知を設定できる");
		expect(text).toContain(
			"親 Issue: [#42](https://github.com/omni-stove/agent/issues/42)",
		);
		expect(text).toContain(
			"• [#43](https://github.com/omni-stove/agent/issues/43) 新しい通知設定画面を作る",
		);
		expect(text).toContain(
			"• [#44](https://github.com/omni-stove/agent/issues/44) 本番で確かめる",
		);
		expect(text).not.toContain("この範囲だけ渡します");
	});

	it("子を作らず親で進めるときはそう伝える", () => {
		const text = plannerSummary(
			webhook({
				filed: {
					parent: { number: 42, url: "https://github.com/o/r/issues/42" },
					issues: [],
				},
			}),
			{},
			"ja",
		);
		expect(text).toContain("子 Issue は作らず、親 Issue で進めます。");
	});

	it("要約があれば、goal と完了条件の代わりに要約を出す", () => {
		const text = plannerSummary(
			webhook({}),
			{ gist: "通知設定の画面を新しく作ります。" },
			"ja",
		);
		expect(text).toContain(
			"**通知設定を新しい画面にする**\n通知設定の画面を新しく作ります。\n親 Issue:",
		);
		expect(text).not.toContain("完了条件");
		expect(text).not.toContain("通知の設定を1つの画面にまとめる");
	});

	it("未決の点があればカードで答えるよう促し、親 Issue のリンクは repo から作る", () => {
		const text = plannerSummary(
			webhook({ result: { ...result, questions: twoQuestions } }),
			{},
			"ja",
		);
		expect(text).toContain("決めてほしい点が 2 件あります");
		expect(text).toContain(
			"親 Issue: [#42](https://github.com/omni-stove/agent/issues/42)",
		);
	});

	it("全部任されていれば、カードで答えるよう促さず推奨案で答えたと伝える", () => {
		const text = plannerSummary(
			webhook({ result: { ...result, questions: twoQuestions } }),
			{ delegated: true },
			"ja",
		);
		expect(text).toContain(
			"未決の点が 2 件ありましたが、全部任されているので推奨案で答えました。",
		);
		expect(text).not.toContain("下のカードで答えてください");
	});

	it("切り詰めた判断材料があれば「この範囲だけ渡します」と伝える", () => {
		const text = plannerSummary(
			webhook({
				truncated_references: [
					{ id: "a", title: "仕様書", action: "truncated", bytes: 900_000 },
					{ id: "b", title: "画面.png", action: "skipped", bytes: 2048 },
				],
			}),
			{},
			"ja",
		);
		expect(text).toContain("この範囲だけ渡します");
		expect(text).toContain(
			"• 仕様書: 途中までを渡しました（元の大きさ 878.9 KB）",
		);
		expect(text).toContain("• 画面.png: 渡していません（元の大きさ 2.0 KB）");
	});

	it("失敗なら理由と run の URL を出す", () => {
		const text = plannerSummary(
			webhook({ status: "failed", result: null, error: "timeout" }),
			{},
			"ja",
		);
		expect(text).toContain("計画を立てられませんでした。");
		expect(text).toContain("理由: timeout");
		expect(text).toContain(
			"[実行の記録](https://github.com/omni-stove/agent/actions/runs/7)",
		);
		expect(text).toContain("親 Issue: [#42]");
	});
});

describe("英語の plannerSummary", () => {
	const english: PlannerResult = {
		...result,
		title: "Move notification settings to a new screen",
		goal: "Gather the notification settings on one screen",
		done_when: "Notifications can be set on the new screen",
		issues: result.issues.map((issue) => ({
			...issue,
			title:
				issue.key === "screen"
					? "Build the notification settings screen"
					: "Check it in production",
		})) as PlannerResult["issues"],
	};

	it("起票された計画を英語の見出しで出す", () => {
		expect(plannerSummary(webhook({ result: english, filed }), {}, "en")).toBe(
			[
				"**Move notification settings to a new screen**",
				"Gather the notification settings on one screen",
				"Done when: Notifications can be set on the new screen",
				"Parent issue: [#42](https://github.com/omni-stove/agent/issues/42)",
				"",
				"Here is how it will go:",
				"• [#43](https://github.com/omni-stove/agent/issues/43) Build the notification settings screen",
				"• [#44](https://github.com/omni-stove/agent/issues/44) Check it in production",
			].join("\n"),
		);
	});

	it("未決の点・任された点・まだ起票していないことを、件数に合わせた英語で出す", () => {
		const asked = (count: number, delegated: boolean) =>
			plannerSummary(
				webhook({
					result: { ...english, questions: twoQuestions.slice(0, count) },
				}),
				{ delegated },
				"en",
			);
		expect(asked(2, false)).toContain(
			"2 points need your decision. Answer on the card below. No issues are filed until every answer is in.",
		);
		expect(asked(1, false)).toContain("1 point needs your decision.");
		expect(asked(2, true)).toContain(
			"2 points were left open. All of them were left to the agent, so they were answered with the recommended options.",
		);
		expect(asked(1, true)).toContain(
			"1 point was left open. It was left to the agent, so it was answered with the recommended option.",
		);
		expect(asked(0, false)).toContain("No issues have been filed yet.");
	});

	it("失敗と切り詰めた判断材料を英語で出す", () => {
		expect(
			plannerSummary(
				webhook({
					status: "failed",
					result: null,
					error: "",
					truncated_references: [
						{ id: "a", title: "Spec", action: "truncated", bytes: 900_000 },
						{ id: "b", title: "screen.png", action: "skipped", bytes: 100 },
					],
				}),
				{},
				"en",
			),
		).toBe(
			[
				"Could not make a plan.",
				"Reason: No reason was given",
				"[Run log](https://github.com/omni-stove/agent/actions/runs/7)",
				"Parent issue: [#42](https://github.com/omni-stove/agent/issues/42)",
				"",
				"The materials were too large, so the planner gets only this much of them:",
				"• Spec: passed up to where it was cut (originally 878.9 KB)",
				"• screen.png: not passed (originally 100 B)",
			].join("\n"),
		);
	});
});
