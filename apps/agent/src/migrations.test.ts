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

describe("issue_links", () => {
	beforeEach(() => {
		run(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES ('slack:C1:1.0', 'omni-stove/agent', 3, 0, 0)",
		);
	});

	function insert(
		repo: string,
		issue: number,
		kind: string,
		options: { parent?: number; thread?: string } = {},
	) {
		return run(
			"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES (?, ?, ?, ?, ?, 0)",
			repo,
			issue,
			options.thread ?? "slack:C1:1.0",
			options.parent ?? 3,
			kind,
		);
	}

	it("子と manual を親ごとに引ける", () => {
		insert("omni-stove/agent", 4, "child");
		insert("omni-stove/agent", 5, "manual");
		insert("omni-stove/agent", 9, "child", { parent: 8 });
		const rows = all(
			"SELECT issue_number, kind FROM issue_links WHERE repo = 'omni-stove/agent' AND parent_issue_number = 3 ORDER BY issue_number",
		);
		expect(rows).toEqual([
			{ issue_number: 4, kind: "child" },
			{ issue_number: 5, kind: "manual" },
		]);
	});

	it("repo は大文字小文字を区別せずに引き、同じ Issue を重ねない", () => {
		insert("omni-stove/agent", 4, "child");
		const rows = all(
			"SELECT thread_id FROM issue_links WHERE repo = 'Omni-Stove/Agent' AND issue_number = 4",
		);
		expect(rows).toEqual([{ thread_id: "slack:C1:1.0" }]);
		expect(() => insert("Omni-Stove/Agent", 4, "child")).toThrow(/UNIQUE/);
	});

	it("知らない種類と、親を自分自身にしたものは拒む", () => {
		expect(() => insert("omni-stove/agent", 4, "parent")).toThrow(/CHECK/);
		expect(() => insert("omni-stove/agent", 3, "child")).toThrow(/CHECK/);
	});

	it("存在しないスレッドには紐付けず、スレッドを消すと紐付けも消える", () => {
		const unknown = () =>
			insert("omni-stove/agent", 4, "child", { thread: "slack:C1:9.0" });
		expect(unknown).toThrow(/FOREIGN KEY/);
		insert("omni-stove/agent", 4, "child");
		run("DELETE FROM threads");
		expect(all("SELECT * FROM issue_links")).toEqual([]);
	});
});

describe("runs", () => {
	interface Run {
		issue?: number;
		workflow?: string;
		runId?: string | null;
		status: string;
		labeledAt?: number | null;
		startedAt?: number | null;
		finishedAt?: number | null;
	}

	function insert(row: Run) {
		return run(
			"INSERT INTO runs (repo, issue_number, workflow, run_id, status, labeled_at, started_at, finished_at) VALUES ('omni-stove/agent', ?, ?, ?, ?, ?, ?, ?)",
			row.issue ?? 4,
			row.workflow ?? "issue-worker",
			row.runId ?? null,
			row.status,
			row.labeledAt ?? null,
			row.startedAt ?? null,
			row.finishedAt ?? null,
		);
	}

	const expected: Run = { status: "expected", labeledAt: 1 };
	const running: Run = { status: "running", runId: "10", startedAt: 2 };
	const finished: Run = {
		status: "finished",
		runId: "10",
		startedAt: 2,
		finishedAt: 3,
	};

	it.each([
		["ラベルを付けて開始を待つ", expected],
		["開始した", { ...running, labeledAt: 1 }],
		["手で付けたラベルで開始した", running],
		["終わった", finished],
		["開始の通知を取りこぼして終わった", { ...finished, startedAt: null }],
	])("%s run を持てる", (_, row) => {
		insert(row);
		expect(all("SELECT status FROM runs")).toEqual([{ status: row.status }]);
	});

	it.each([
		["run ID のある expected", { ...expected, runId: "10" }],
		["ラベルの時刻の無い expected", { ...expected, labeledAt: null }],
		["run ID の無い running", { ...running, runId: null }],
		["開始時刻の無い running", { ...running, startedAt: null }],
		["終わった running", { ...running, finishedAt: 3 }],
		["終わりの時刻の無い finished", { ...finished, finishedAt: null }],
		["知らない状態", { ...finished, status: "failed" }],
		["run を追わない workflow", { ...running, workflow: "ci-gate" }],
	])("%s は拒む", (_, row) => {
		expect(() => insert(row)).toThrow(/CHECK/);
	});

	it("同じ run ID は重ねない", () => {
		insert(running);
		expect(() => insert({ ...running, issue: 5 })).toThrow(/UNIQUE/);
	});

	it("同じ Issue と workflow で開始を待つのは1件だけで、終わった run とは並べられる", () => {
		insert(expected);
		expect(() => insert(expected)).toThrow(/UNIQUE/);
		insert({ ...expected, workflow: "planner" });
		insert(finished);
		insert({ ...finished, runId: "11" });
	});

	it("終わっていない run だけを引ける", () => {
		insert(expected);
		insert({ ...running, issue: 5 });
		insert({ ...finished, runId: "11", issue: 6 });
		const rows = all(
			"SELECT issue_number FROM runs WHERE status <> 'finished' ORDER BY issue_number",
		);
		expect(rows).toEqual([{ issue_number: 4 }, { issue_number: 5 }]);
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
