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

describe("plannerSummary", () => {
	it("起票されたら計画の要約・親 Issue のリンク・子 Issue の一覧を出す", () => {
		const text = plannerSummary(
			webhook({
				filed: {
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
				},
			}),
		);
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
		);
		expect(text).toContain("子 Issue は作らず、親 Issue で進めます。");
	});

	it("要約があれば、goal と完了条件の代わりに要約を出す", () => {
		const text = plannerSummary(webhook({}), {
			gist: "通知設定の画面を新しく作ります。",
		});
		expect(text).toContain(
			"**通知設定を新しい画面にする**\n通知設定の画面を新しく作ります。\n親 Issue:",
		);
		expect(text).not.toContain("完了条件");
		expect(text).not.toContain("通知の設定を1つの画面にまとめる");
	});

	it("未決の点があればカードで答えるよう促し、親 Issue のリンクは repo から作る", () => {
		const text = plannerSummary(
			webhook({ result: { ...result, questions: twoQuestions } }),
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
		);
		expect(text).toContain("計画を立てられませんでした。");
		expect(text).toContain("理由: timeout");
		expect(text).toContain(
			"[実行の記録](https://github.com/omni-stove/agent/actions/runs/7)",
		);
		expect(text).toContain("親 Issue: [#42]");
	});
});
