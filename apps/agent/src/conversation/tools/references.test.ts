import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import { plannerApi } from "../../planner/api";
import {
	D1ReferenceLedger,
	type SnapshotBucket,
} from "../../references/ledger";
import type { ReferenceSnapshot } from "../../references/types";
import { ToolRegistry } from "../../tools";
import type { ChatUser, Env, ToolContext } from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { D1UserRegistry } from "../../users/registry";
import type { Locale } from "../../i18n/locale";
import { ToolError } from "../errors";
import { fetchReferenceTool } from "./fetch-reference";
import { listReferencesTool } from "./list-references";
import { removeReferenceTool } from "./remove-reference";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };
const issue = { repo: "acme/app" as const, issueNumber: 3 };
const TOKEN = "planner-token";

const snapshot = (url: string, title: string): ReferenceSnapshot => ({
	title,
	url,
	contentType: "text/markdown",
	body: `# ${title}`,
});

function setup() {
	const { db, sqlite } = fakeD1();
	const objects = new Map<string, string>();
	const bucket = {
		put: async (key: string, value: string) => {
			objects.set(key, value);
			return null;
		},
		get: async (key: string) => {
			const body = objects.get(key);
			return body === undefined
				? null
				: { body: new Blob([body]).stream(), size: body.length };
		},
		delete: async (keys: string | string[]) => {
			for (const key of [keys].flat()) {
				objects.delete(key);
			}
		},
	};
	let nextId = 0;
	const ledger = new D1ReferenceLedger({
		db,
		bucket: bucket as unknown as SnapshotBucket,
		newId: () => `ref${++nextId}`,
	});
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
	]);
	const users = new D1UserRegistry({ db });
	const list = listReferencesTool({ ledger, users, issue });
	const remove = removeReferenceTool({ ledger, users, issue });
	const fetch = fetchReferenceTool({
		reader: { read: async (url) => snapshot(url, "Spec") },
		ledger,
		files: {
			download: async () => {
				throw new Error("not used in these tests");
			},
		},
		users,
		issue,
	});
	const context = (user = alice, locale: Locale = "ja") =>
		({
			threadId: "slack:C0DEV:1.0",
			user,
			locale,
			files: [],
		}) as unknown as ToolContext;
	const rows = () =>
		sqlite.prepare("SELECT id, url FROM issue_references").all();
	const planned = async () => {
		const res = await plannerApi().request(
			"https://agent.example.com/api/planner/references?repo=acme/app&issue=3",
			{ headers: { Authorization: `Bearer ${TOKEN}` } },
			{ DB: db, SNAPSHOTS: bucket, AGENT_API_TOKEN: TOKEN } as unknown as Env,
		);
		const body = (await res.json()) as { references: { url: string }[] };
		return body.references.map((reference) => reference.url);
	};
	return { ledger, objects, list, remove, fetch, context, rows, planned };
}

describe("list_references", () => {
	it("入力を取らない tool として登録できる", () => {
		const { list } = setup();
		const [definition] = new ToolRegistry().register(list).definitions();
		expect(definition).toMatchObject({
			name: "list_references",
			input_schema: { type: "object", properties: {} },
		});
	});

	it("親 Issue の判断材料を登録順にタイトルと URL で返す", async () => {
		const { ledger, list, context } = setup();
		await ledger.add(issue, snapshot("https://b.example/2", "仕様"));
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));
		await ledger.add(
			{ ...issue, issueNumber: 4 },
			snapshot("https://c.example", "別の依頼"),
		);

		const output = await list.run({}, context());

		expect(output).toEqual({
			reply: [
				"この依頼の判断材料（planner が読む順）:",
				"1. 仕様 https://b.example/2",
				"2. 議事録 https://a.example/1",
			].join("\n"),
			references: [
				{ title: "仕様", url: "https://b.example/2" },
				{ title: "議事録", url: "https://a.example/1" },
			],
		});
	});

	it("判断材料が無ければそう返す", async () => {
		const { list, context } = setup();
		expect(await list.run({}, context())).toEqual({
			reply: "この依頼の判断材料はまだありません",
			references: [],
		});
	});

	it("未登録のユーザーには判断材料を返さずに断る", async () => {
		const { ledger, list, context } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));

		const listing = list.run({}, context(mallory));

		await expect(listing).rejects.toThrow(ToolError);
		await expect(listing).rejects.toThrow(NOT_REGISTERED_REASON);
	});
});

describe("remove_reference", () => {
	it("URL で指定した資料の行と原文を消し、planner の一覧から外す", async () => {
		const { ledger, objects, remove, context, rows, planned } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));
		await ledger.add(issue, snapshot("https://b.example/2", "仕様"));
		expect(await planned()).toEqual([
			"https://a.example/1",
			"https://b.example/2",
		]);

		const output = await remove.run(
			{ url: " https://a.example/1 " },
			context(),
		);

		expect(output).toEqual({
			reply: [
				"判断材料から外しました: 議事録",
				"次に計画するときからこの資料は使いません",
			].join("\n"),
			title: "議事録",
			url: "https://a.example/1",
		});
		expect(rows()).toEqual([{ id: "ref2", url: "https://b.example/2" }]);
		expect([...objects.keys()]).toEqual(["references/ref2"]);
		expect(await planned()).toEqual(["https://b.example/2"]);
	});

	it("登録の無い URL は理由を付けて断り、何も消さない", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));

		const removing = remove.run({ url: "https://z.example" }, context());

		await expect(removing).rejects.toThrow(ToolError);
		await expect(removing).rejects.toThrow(
			"https://z.example はこの依頼の判断材料に登録されていないため外せません",
		);
		expect(rows()).toHaveLength(1);
	});

	it("別の親 Issue の資料は外せない", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(
			{ ...issue, issueNumber: 4 },
			snapshot("https://a.example/1", "議事録"),
		);

		const removing = remove.run({ url: "https://a.example/1" }, context());

		await expect(removing).rejects.toThrow(/登録されていないため外せません/);
		expect(rows()).toHaveLength(1);
	});

	it("空の URL と未登録のユーザーは断る", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));

		const empty = remove.run({ url: "  " }, context());
		await expect(empty).rejects.toThrow("外す資料のリンクが空です");
		const unregistered = remove.run(
			{ url: "https://a.example/1" },
			context(mallory),
		);
		await expect(unregistered).rejects.toThrow(NOT_REGISTERED_REASON);
		expect(rows()).toHaveLength(1);
	});
});

describe("英語のスレッドの判断材料の tool", () => {
	it("足す・読み直す・一覧・外すの返事を英語で書く", async () => {
		const { fetch, list, remove, context } = setup();
		const english = context(alice, "en");

		expect(
			(await fetch.run({ url: "https://a.example/1" }, english)).reply,
		).toBe(
			"Added to the materials: Spec\nThe planner reads it the next time it plans",
		);
		expect(
			(await fetch.run({ url: "https://a.example/1" }, english)).reply,
		).toBe("Read again: Spec\nThe planner reads it the next time it plans");
		expect((await list.run({}, english)).reply).toBe(
			[
				"This request's materials (in the order the planner reads them):",
				"1. Spec https://a.example/1",
			].join("\n"),
		);
		expect(
			(await remove.run({ url: "https://a.example/1" }, english)).reply,
		).toBe("Removed from the materials: Spec\nThe next plan will not use it");
		expect((await list.run({}, english)).reply).toBe(
			"This request has no materials yet",
		);
	});

	it("断る理由を英語で書く", async () => {
		const { fetch, remove, context } = setup();
		const english = context(alice, "en");
		await expect(fetch.run({ url: " " }, english)).rejects.toThrow(
			"The material's link is empty",
		);
		await expect(remove.run({ url: " " }, english)).rejects.toThrow(
			"The link of the material to remove is empty",
		);
		await expect(
			remove.run({ url: "https://z.example" }, english),
		).rejects.toThrow(
			"https://z.example is not one of this request's materials, so it cannot be removed. Give a link from the list of materials",
		);
	});
});
