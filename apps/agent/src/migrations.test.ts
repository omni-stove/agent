import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

const migrationsDir = join(import.meta.dirname, "../migrations");

let db: DatabaseSync;

beforeEach(() => {
	db = new DatabaseSync(":memory:");
	for (const file of readdirSync(migrationsDir).sort()) {
		db.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
});

function run(query: string, ...params: SQLInputValue[]) {
	return db.prepare(query).run(...params);
}

function all(query: string, ...params: SQLInputValue[]) {
	return db.prepare(query).all(...params);
}

it("migration のファイル名が wrangler の連番の形になっている", () => {
	for (const file of readdirSync(migrationsDir)) {
		expect(file).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
	}
});

describe("threads", () => {
	function insert(threadId: string, repo: string, issue: number | null) {
		return run(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, ?, ?, 0, 0)",
			threadId,
			repo,
			issue,
		);
	}

	it("親 Issue が決まる前のスレッドを持てる", () => {
		insert("slack:C1:1.0", "omni-stove/agent", null);
		insert("slack:C1:2.0", "omni-stove/agent", null);
		const rows = all("SELECT thread_id FROM threads");
		expect(rows).toHaveLength(2);
	});

	it("同じ repo の同じ親 Issue を2つのスレッドに紐付けない", () => {
		insert("slack:C1:1.0", "omni-stove/agent", 3);
		const duplicate = () => insert("slack:C1:2.0", "omni-stove/agent", 3);
		expect(duplicate).toThrow(/UNIQUE/);
		insert("slack:C1:3.0", "omni-stove/.github", 3);
	});

	const repos = ["agent", "omni-stove/", "/agent", "a/b/c"];
	it.each(repos)("owner/name でない repo %s は拒む", (repo) => {
		const invalid = () => insert("slack:C1:1.0", repo, null);
		expect(invalid).toThrow(/CHECK/);
	});
});

describe("user_links", () => {
	function insert(userId: string, login: string, by: string | null) {
		return run(
			"INSERT INTO user_links (platform, user_id, github_login, registered_by_platform, registered_by_user_id, created_at) VALUES ('slack', ?, ?, ?, ?, 0)",
			userId,
			login,
			by === null ? null : "slack",
			by,
		);
	}

	it("初期ユーザーは登録者なし、以降は登録者つきで持てる", () => {
		insert("U1", "octocat", null);
		insert("U2", "hubot", "U1");
		const rows = all(
			"SELECT user_id FROM user_links WHERE github_login = ? COLLATE NOCASE",
			"OctoCat",
		);
		expect(rows).toEqual([{ user_id: "U1" }]);
	});

	it("同じプラットフォームの同じユーザーは1件だけ", () => {
		insert("U1", "octocat", null);
		expect(() => insert("U1", "hubot", null)).toThrow(/UNIQUE/);
	});

	it("登録者のプラットフォームとユーザー ID は片方だけにしない", () => {
		const halfRegistrar = () =>
			run(
				"INSERT INTO user_links (platform, user_id, github_login, registered_by_platform, created_at) VALUES ('slack', 'U1', 'octocat', 'slack', 0)",
			);
		expect(halfRegistrar).toThrow(/CHECK/);
	});
});

describe("issue_references", () => {
	function insert(id: string, issue: number, position: number) {
		return run(
			"INSERT INTO issue_references (id, repo, issue_number, position, title, url, content_type, snapshot_key, created_at) VALUES (?, 'omni-stove/agent', ?, ?, 't', 'https://example.com', 'text/markdown', 'k', 0)",
			id,
			issue,
			position,
		);
	}

	it("親 Issue ごとに順序どおりに引ける", () => {
		insert("b", 3, 1);
		insert("a", 3, 0);
		insert("c", 4, 0);
		const rows = all(
			"SELECT id FROM issue_references WHERE repo = 'omni-stove/agent' AND issue_number = 3 ORDER BY position",
		);
		expect(rows).toEqual([{ id: "a" }, { id: "b" }]);
	});

	it("同じ親 Issue で順番を重ねない", () => {
		insert("a", 3, 0);
		expect(() => insert("b", 3, 0)).toThrow(/UNIQUE/);
	});

	it("id は schema の形 (^[A-Za-z0-9_-]+$) に従う", () => {
		insert("Ab9_-", 3, 0);
		const invalid = ["", "a/b", "a.b", "あ", "a b"];
		for (const [index, id] of invalid.entries()) {
			expect(() => insert(id, 3, index + 1)).toThrow(/CHECK/);
		}
	});
});
