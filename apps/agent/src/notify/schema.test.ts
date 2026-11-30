import { describe, expect, it } from "vitest";
import { schemaErrors } from "../planner/validate";
import type { NeedsDecision } from "../types";
import notifySchema from "./schemas/agent-notify.schema.json";
import type { AgentNotify } from "./types";

const started: AgentNotify = {
	repo: "omni-stove/agent",
	issue: 4,
	event: "run_started",
	workflow: "issue-worker",
	run_id: "123",
	run_url: "https://github.com/omni-stove/agent/actions/runs/123",
};

const decision: NeedsDecision = {
	reason: "既存の画面をどうするか",
	options: [
		{ id: "replace", label: "置き換える", description: "古い画面は消す" },
		{ id: "keep", label: "並べて残す", description: "設定で切り替える" },
	],
	recommended: "replace",
	resume_label: "implementation",
};

const finished: AgentNotify = {
	...started,
	pr: 7,
	event: "run_finished",
	conclusion: "success",
};

// Checked as sent: JSON drops the properties set to undefined below.
function errorsOf(notification: unknown): string[] {
	return schemaErrors(notifySchema, JSON.parse(JSON.stringify(notification)));
}

describe("agent-notify.schema.json", () => {
	it.each<[string, AgentNotify]>([
		["開始", started],
		["終わり", finished],
		["判断を求める終わり", { ...finished, needs_decision: decision }],
		[
			"推奨の無い判断",
			{
				...finished,
				needs_decision: { ...decision, recommended: undefined },
			},
		],
		["merge", { ...finished, workflow: "ci-gate", conclusion: "merged" }],
		[
			"着手できるようになった Issue",
			{ ...started, workflow: "unblock", event: "issues_unblocked" },
		],
	])("%s の通知を通す", (_, notification) => {
		expect(errorsOf(notification)).toEqual([]);
	});

	it.each<[string, unknown]>([
		["repo が owner/name でない", { ...started, repo: "agent" }],
		["issue が整数でない", { ...started, issue: "4" }],
		["知らない event", { ...started, event: "run_failed" }],
		["知らない workflow", { ...started, workflow: "deploy" }],
		["知らない conclusion", { ...finished, conclusion: "skipped" }],
		["run_url が無い", { ...started, run_url: undefined }],
		["知らない項目がある", { ...started, extra: true }],
		[
			"resume_label の無い判断",
			{
				...finished,
				needs_decision: { ...decision, resume_label: undefined },
			},
		],
		[
			"選択肢 ID の形が違う",
			{
				...finished,
				needs_decision: {
					...decision,
					options: [{ id: "Replace", label: "置き換える", description: "" }],
				},
			},
		],
	])("%s通知は拒む", (_, notification) => {
		expect(errorsOf(notification).length).toBeGreaterThan(0);
	});
});
