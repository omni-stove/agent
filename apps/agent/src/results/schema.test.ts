import { describe, expect, it } from "vitest";
import { schemaErrors } from "../planner/validate";
import ciGateSchema from "./schemas/ci-gate-result.schema.json";
import issueWorkerSchema from "./schemas/issue-worker-result.schema.json";
import envelopeSchema from "./schemas/post-json.schema.json";
import type {
	CiGateResult,
	IssueWorkerResult,
	PostJsonEnvelope,
} from "./types";

// Checked as sent: JSON drops the properties set to undefined below.
function errorsOf(schema: Record<string, unknown>, value: unknown): string[] {
	return schemaErrors(schema, JSON.parse(JSON.stringify(value)));
}

const worked: IssueWorkerResult = {
	mode: "implementation",
	issue: 12,
	label: "implementation",
	pr: 34,
};

const decision: NonNullable<IssueWorkerResult["needs_decision"]> = {
	reason: "既存の画面をどうするか",
	options: [
		{ id: "replace", label: "置き換える", description: "古い画面は消す" },
		{ id: "keep", label: "並べて残す", description: "設定で切り替える" },
	],
	recommended: "replace",
};

describe("issue-worker-result.schema.json", () => {
	it.each<[string, IssueWorkerResult]>([
		["PR を開いた", worked],
		["PR を開かずに終わった", { ...worked, pr: undefined }],
		["判断を求める", { ...worked, needs_decision: decision }],
		[
			"推奨の無い判断を求める",
			{
				...worked,
				needs_decision: { ...decision, recommended: undefined },
			},
		],
		[
			"preview で撮る画面を挙げた",
			{ ...worked, preview_paths: ["/settings", "/orders?status=open"] },
		],
	])("%s結果を通す", (_, result) => {
		expect(errorsOf(issueWorkerSchema, result)).toEqual([]);
	});

	it.each<[string, unknown]>([
		["知らない mode の", { ...worked, mode: "deploy" }],
		["起動したラベルの無い", { ...worked, label: undefined }],
		["issue が整数でない", { ...worked, issue: "12" }],
		["知らない項目のある", { ...worked, extra: true }],
		[
			"選択肢の無い判断の",
			{ ...worked, needs_decision: { ...decision, options: [] } },
		],
		[
			"選択肢 ID の形が違う",
			{
				...worked,
				needs_decision: {
					...decision,
					options: [{ id: "Replace", label: "置き換える", description: "" }],
				},
			},
		],
		[
			"古い通知の resume_label を持つ",
			{
				...worked,
				needs_decision: { ...decision, resume_label: "implementation" },
			},
		],
		[
			"/ で始まらない画面の path を持つ",
			{ ...worked, preview_paths: ["settings"] },
		],
		[
			"撮る画面を6つ以上挙げた",
			{ ...worked, preview_paths: ["/1", "/2", "/3", "/4", "/5", "/6"] },
		],
	])("%s結果は拒む", (_, result) => {
		expect(errorsOf(issueWorkerSchema, result).length).toBeGreaterThan(0);
	});
});

describe("ci-gate-result.schema.json", () => {
	const outcomes: CiGateResult["outcome"][] = [
		"merged",
		"failed",
		"autofix_given_up",
	];
	it.each(outcomes)("%s を通す", (outcome) => {
		expect(errorsOf(ciGateSchema, { pr: 34, outcome })).toEqual([]);
	});

	it.each<[string, unknown]>([
		["知らない outcome の", { pr: 34, outcome: "cancelled" }],
		["PR の無い", { outcome: "merged" }],
		["Issue を持つ", { pr: 34, outcome: "merged", issue: 12 }],
	])("%s結果は拒む", (_, result) => {
		expect(errorsOf(ciGateSchema, result).length).toBeGreaterThan(0);
	});
});

describe("post-json.schema.json", () => {
	const envelope: PostJsonEnvelope = {
		kind: "issue-worker",
		repo: "omni-stove/agent",
		run_id: "123",
		run_url: "https://github.com/omni-stove/agent/actions/runs/123",
		job_result: "success",
		result: { ...worked },
	};

	it.each<[string, PostJsonEnvelope]>([
		["結果を運ぶ", envelope],
		[
			"結果を返す前に失敗した job の",
			{ ...envelope, job_result: "failure", result: null },
		],
		[
			"知らない種類の",
			{ ...envelope, kind: "deploy", result: { anything: [1, 2] } },
		],
	])("%s封筒を通す", (_, value) => {
		expect(errorsOf(envelopeSchema, value)).toEqual([]);
	});

	it.each<[string, unknown]>([
		["result の無い", { ...envelope, result: undefined }],
		["result が配列の", { ...envelope, result: [] }],
		["result が文字列のままの", { ...envelope, result: "{}" }],
		["run_id が数字でない", { ...envelope, run_id: "abc" }],
		["repo が owner/name でない", { ...envelope, repo: "agent" }],
		["知らない job_result の", { ...envelope, job_result: "merged" }],
		["kind の形が違う", { ...envelope, kind: "Issue Worker" }],
		["知らない項目のある", { ...envelope, signature: "sha256=00" }],
	])("%s封筒は拒む", (_, value) => {
		expect(errorsOf(envelopeSchema, value).length).toBeGreaterThan(0);
	});
});
