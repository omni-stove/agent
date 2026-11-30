import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { Env } from "../types";
import { plannerApi } from "./api";
import referencesSchema from "./schemas/planner-references.schema.json";
import { schemaErrors } from "./validate";

const TOKEN = "planner-token";
const ORIGIN = "https://agent.example.com";

let env: Env;
let sqlite: DatabaseSync;
let snapshots: Map<string, Uint8Array>;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	snapshots = new Map();
	const bucket = {
		get: async (key: string) => {
			const bytes = snapshots.get(key);
			return bytes === undefined
				? null
				: { body: new Blob([bytes]).stream(), size: bytes.byteLength };
		},
	};
	env = {
		DB: d1.db,
		SNAPSHOTS: bucket,
		AGENT_API_TOKEN: TOKEN,
	} as unknown as Env;
});

function addReference(input: {
	id: string;
	repo?: string;
	issue?: number;
	position: number;
}) {
	sqlite
		.prepare(
			"INSERT INTO issue_references (id, repo, issue_number, position, title, url, content_type, snapshot_key, created_at) VALUES (?, ?, ?, ?, ?, ?, 'text/markdown', ?, 0)",
		)
		.run(
			input.id,
			input.repo ?? "omni-stove/agent",
			input.issue ?? 3,
			input.position,
			`title ${input.id}`,
			`https://slack.example.com/${input.id}`,
			`snapshots/${input.id}`,
		);
}

function get(path: string, authorization?: string) {
	const headers =
		authorization === undefined ? undefined : { Authorization: authorization };
	return plannerApi().request(`${ORIGIN}${path}`, { headers }, env);
}

const listPath = "/api/planner/references?repo=omni-stove/agent&issue=3";

describe("GET /api/planner/references", () => {
	it("正しい token なら、その親 Issue の判断材料を登録順に schema の形で返す", async () => {
		addReference({ id: "second", position: 1 });
		addReference({ id: "first", position: 0 });
		addReference({ id: "other-issue", issue: 4, position: 0 });
		addReference({ id: "other-repo", repo: "omni-stove/.github", position: 0 });

		const res = await get(listPath, `Bearer ${TOKEN}`);

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(schemaErrors(referencesSchema, body)).toEqual([]);
		expect(body).toEqual({
			references: [
				{
					id: "first",
					title: "title first",
					url: "https://slack.example.com/first",
					content_type: "text/markdown",
					download_url: `${ORIGIN}/api/planner/references/first`,
				},
				{
					id: "second",
					title: "title second",
					url: "https://slack.example.com/second",
					content_type: "text/markdown",
					download_url: `${ORIGIN}/api/planner/references/second`,
				},
			],
		});
	});

	it("判断材料が無い親 Issue には空の一覧を返す", async () => {
		const res = await get(listPath, `Bearer ${TOKEN}`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ references: [] });
	});

	it("repo の大文字小文字が違っても同じ repo として引く", async () => {
		addReference({ id: "a", position: 0 });
		const res = await get(
			"/api/planner/references?repo=Omni-Stove/Agent&issue=3",
			`Bearer ${TOKEN}`,
		);
		const body = (await res.json()) as { references: { id: string }[] };
		expect(body.references.map((reference) => reference.id)).toEqual(["a"]);
	});

	it.each([
		["token が無い", undefined],
		["token が違う", "Bearer wrong-token"],
		["token の前方だけ合う", `Bearer ${TOKEN}x`],
		["Bearer でない", `Basic ${TOKEN}`],
		["token が空", "Bearer "],
	])("%s と 401 を返す", async (_, authorization) => {
		addReference({ id: "a", position: 0 });
		const res = await get(listPath, authorization);
		expect(res.status).toBe(401);
		expect(res.headers.get("WWW-Authenticate")).toMatch(/^Bearer/);
		expect(await res.json()).not.toHaveProperty("references");
	});

	it("AGENT_API_TOKEN が未設定なら空の token も通さず 500 を返す", async () => {
		env = { ...env, AGENT_API_TOKEN: "" };
		const res = await get(listPath, "Bearer ");
		expect(res.status).toBe(500);
	});

	it.each([
		["repo が無い", "/api/planner/references?issue=3"],
		["repo が owner/name でない", "/api/planner/references?repo=agent&issue=3"],
		["issue が無い", "/api/planner/references?repo=omni-stove/agent"],
		[
			"issue が数でない",
			"/api/planner/references?repo=omni-stove/agent&issue=x",
		],
		["issue が 0", "/api/planner/references?repo=omni-stove/agent&issue=0"],
		["issue が負", "/api/planner/references?repo=omni-stove/agent&issue=-1"],
	])("%s と 400 を返す", async (_, path) => {
		const res = await get(path, `Bearer ${TOKEN}`);
		expect(res.status).toBe(400);
	});
});

describe("GET /api/planner/references/{id}", () => {
	it("snapshot_key の原文を、登録された content_type でそのまま返す", async () => {
		addReference({ id: "a", position: 0 });
		const original = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
		snapshots.set("snapshots/a", original);

		const res = await get("/api/planner/references/a", `Bearer ${TOKEN}`);

		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/markdown");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(original);
	});

	it("登録済みでも原文が R2 に無ければ 404 を返す", async () => {
		addReference({ id: "a", position: 0 });
		const res = await get("/api/planner/references/a", `Bearer ${TOKEN}`);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			error: "the original of reference a is not stored",
		});
	});

	it("知らない id には 404 を返す", async () => {
		const res = await get("/api/planner/references/nope", `Bearer ${TOKEN}`);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			error: "reference nope does not exist",
		});
	});

	it("一覧と同じ token が要る", async () => {
		addReference({ id: "a", position: 0 });
		const res = await get("/api/planner/references/a", "Bearer wrong-token");
		expect(res.status).toBe(401);
	});

	it("schema の形でない id には 400 を返す", async () => {
		const res = await get("/api/planner/references/a.b", `Bearer ${TOKEN}`);
		expect(res.status).toBe(400);
	});
});
