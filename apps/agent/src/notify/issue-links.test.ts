import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { PlannerResult, PlannerWebhook } from "../planner/types";
import {
	D1IssueThreadLookup,
	D1ManualIssueWatch,
	filedIssueLinks,
} from "./issue-links";

const THREAD = "slack:C1:1.0";
const OTHER_THREAD = "slack:C1:2.0";

let sqlite: DatabaseSync;
let db: D1Database;
let lookup: D1IssueThreadLookup;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	db = d1.db;
	lookup = new D1IssueThreadLookup(d1.db, () => 0);
	const insert = sqlite.prepare(
		"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, 'omni-stove/agent', ?, 0, 0)",
	);
	insert.run(THREAD, 3);
	insert.run(OTHER_THREAD, 8);
});

describe("D1IssueThreadLookup", () => {
	it("親 Issue は threads から、子と manual は issue_links から引く", async () => {
		await lookup.link({
			threadId: THREAD,
			repo: "omni-stove/agent",
			parentIssueNumber: 3,
			issues: [
				{ issueNumber: 5, kind: "manual" },
				{ issueNumber: 4, kind: "child" },
			],
		});
		expect(
			await lookup.find({ repo: "omni-stove/agent", issueNumber: 3 }),
		).toEqual({
			repo: "omni-stove/agent",
			issueNumber: 3,
			threadId: THREAD,
			parentIssueNumber: 3,
			kind: "parent",
		});
		expect(
			await lookup.find({ repo: "Omni-Stove/Agent", issueNumber: 5 }),
		).toEqual({
			repo: "omni-stove/agent",
			issueNumber: 5,
			threadId: THREAD,
			parentIssueNumber: 3,
			kind: "manual",
		});
		const children = await lookup.children({
			repo: "Omni-Stove/Agent",
			parentIssueNumber: 3,
		});
		expect(children.map((child) => [child.issueNumber, child.kind])).toEqual([
			[4, "child"],
			[5, "manual"],
		]);
	});

	it("知らない Issue や別の repo は null", async () => {
		expect(
			await lookup.find({ repo: "omni-stove/agent", issueNumber: 99 }),
		).toBeNull();
		expect(
			await lookup.find({ repo: "omni-stove/.github", issueNumber: 3 }),
		).toBeNull();
	});

	it("計画し直しで既存の Issue を取り込むと、新しいスレッドと親に移す", async () => {
		await lookup.link({
			threadId: THREAD,
			repo: "omni-stove/agent",
			parentIssueNumber: 3,
			issues: [{ issueNumber: 4, kind: "child" }],
		});
		await lookup.link({
			threadId: OTHER_THREAD,
			repo: "Omni-Stove/Agent",
			parentIssueNumber: 8,
			issues: [{ issueNumber: 4, kind: "manual" }],
		});
		expect(
			await lookup.find({ repo: "omni-stove/agent", issueNumber: 4 }),
		).toMatchObject({
			threadId: OTHER_THREAD,
			parentIssueNumber: 8,
			kind: "manual",
		});
		expect(
			await lookup.children({ repo: "omni-stove/agent", parentIssueNumber: 3 }),
		).toEqual([]);
	});

	it("unlink はその親に紐付いた Issue だけを外し、manual の見張りからも外す", async () => {
		await lookup.link({
			threadId: THREAD,
			repo: "omni-stove/agent",
			parentIssueNumber: 3,
			issues: [
				{ issueNumber: 4, kind: "child" },
				{ issueNumber: 5, kind: "manual" },
			],
		});
		await lookup.unlink({
			repo: "Omni-Stove/Agent",
			parentIssueNumber: 3,
			issueNumber: 5,
		});
		await lookup.unlink({
			repo: "omni-stove/agent",
			parentIssueNumber: 8,
			issueNumber: 4,
		});
		expect(
			await lookup.find({ repo: "omni-stove/agent", issueNumber: 5 }),
		).toBeNull();
		const children = await lookup.children({
			repo: "omni-stove/agent",
			parentIssueNumber: 3,
		});
		expect(children.map((child) => child.issueNumber)).toEqual([4]);
		expect(await new D1ManualIssueWatch(db).unsettled()).toEqual([]);
	});

	it("1件でも書けなければ、どれも紐付けない", async () => {
		const link = lookup.link({
			threadId: THREAD,
			repo: "omni-stove/agent",
			parentIssueNumber: 3,
			issues: [
				{ issueNumber: 4, kind: "child" },
				{ issueNumber: 3, kind: "child" },
			],
		});
		await expect(link).rejects.toThrow(/CHECK/);
		expect(sqlite.prepare("SELECT * FROM issue_links").all()).toEqual([]);
	});
});

describe("filedIssueLinks", () => {
	const item = (key: string, label: "implementation" | "manual") => ({
		key,
		label,
		title: key,
		task: "",
		check: "",
		files: [],
		blocked_by: [],
		existing_issue: null,
	});
	const result = {
		issues: [item("api", "implementation"), item("check", "manual")],
	} as unknown as PlannerResult;
	const webhook = (filed: PlannerWebhook["filed"]) =>
		({ repo: "omni-stove/agent", issue: 3, result, filed }) as PlannerWebhook;

	it("計画で manual の Issue を manual、ほかを子にする", () => {
		expect(
			filedIssueLinks(
				webhook({
					parent: { number: 3, url: "" },
					issues: [
						{ key: "api", number: 4, url: "" },
						{ key: "check", number: 5, url: "" },
					],
				}),
			),
		).toEqual([
			{ issueNumber: 4, kind: "child" },
			{ issueNumber: 5, kind: "manual" },
		]);
	});

	it("起票していないか、親にラベルを付けただけなら何も紐付けない", () => {
		expect(filedIssueLinks(webhook(null))).toEqual([]);
		const parentOnly = webhook({ parent: { number: 3, url: "" }, issues: [] });
		expect(filedIssueLinks(parentOnly)).toEqual([]);
	});
});
