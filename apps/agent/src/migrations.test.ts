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

it("チャンネルごとの画像のテンプレートを、名前が重なっても失わずワークスペースのものにする", () => {
	const before = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	const at = files.indexOf("0027_workspace_image_templates.sql");
	const apply = (names: string[]) => {
		for (const file of names) {
			before.exec(readFileSync(join(migrationsDir, file), "utf8"));
		}
	};
	apply(files.slice(0, at));
	const insert = before.prepare(
		"INSERT INTO image_templates (platform, channel_id, name, description, updated_by, updated_at) VALUES (?, ?, ?, 'x', 'U1', ?)",
	);
	insert.run("slack", "C1", "Banner", 2);
	insert.run("slack", "C2", "banner", 1);
	insert.run("discord", "C3", "Banner", 3);
	before.exec(
		"UPDATE image_templates SET image_use = 'character', purpose = 'icon' WHERE channel_id = 'C3'",
	);
	apply(files.slice(at));
	expect(
		before
			.prepare(
				"SELECT platform, name, description, aspect FROM image_templates ORDER BY updated_at",
			)
			.all(),
	).toEqual([
		{ platform: "slack", name: "banner", description: "x", aspect: null },
		{ platform: "slack", name: "Banner C1", description: "x", aspect: null },
		{
			platform: "discord",
			name: "Banner",
			description: expect.stringMatching(/^Character icon\.[\s\S]*\n\nx$/),
			aspect: "square",
		},
	]);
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

	describe("workflow_run の列", () => {
		interface AppRun extends Run {
			displayTitle?: string | null;
			runAttempt?: number | null;
			conclusion?: string | null;
		}

		function insertFromApp(row: AppRun) {
			return run(
				"INSERT INTO runs (repo, issue_number, workflow, run_id, status, labeled_at, started_at, finished_at, display_title, run_attempt, conclusion) VALUES ('omni-stove/agent', 4, 'issue-worker', ?, ?, ?, ?, ?, ?, ?, ?)",
				row.runId ?? null,
				row.status,
				row.labeledAt ?? null,
				row.startedAt ?? null,
				row.finishedAt ?? null,
				row.displayTitle ?? null,
				row.runAttempt ?? null,
				row.conclusion ?? null,
			);
		}

		const fromApp = { displayTitle: "issue-worker #4", runAttempt: 1 };

		it.each<[string, AppRun]>([
			["requested で動き始めた", { ...running, ...fromApp }],
			[
				"completed で終わった",
				{ ...finished, ...fromApp, conclusion: "failure" },
			],
			[
				"requested を取りこぼして completed で終わった",
				{ ...finished, ...fromApp, startedAt: null, conclusion: "success" },
			],
			["再実行された", { ...running, ...fromApp, runAttempt: 2 }],
		])("%s run を持てる", (_, row) => {
			insertFromApp(row);
			expect(
				all("SELECT display_title, run_attempt, conclusion FROM runs"),
			).toEqual([
				{
					display_title: row.displayTitle,
					run_attempt: row.runAttempt,
					conclusion: row.conclusion ?? null,
				},
			]);
		});

		it.each<[string, AppRun]>([
			["空の display_title", { ...running, ...fromApp, displayTitle: "" }],
			["0 回目の実行", { ...running, ...fromApp, runAttempt: 0 }],
			[
				"知らない conclusion",
				{ ...finished, ...fromApp, conclusion: "merged" },
			],
		])("%s は拒む", (_, row) => {
			expect(() => insertFromApp(row)).toThrow(/CHECK/);
		});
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

it("runs に workflow_run の列を足しても、通知から書いた行は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	const before = files.filter((file) => file < "0003");
	const after = files.filter((file) => file >= "0003");
	for (const file of before) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO runs (repo, issue_number, workflow, run_id, status, labeled_at, started_at, finished_at) VALUES
			('omni-stove/agent', 4, 'issue-worker', NULL, 'expected', 1, NULL, NULL),
			('omni-stove/agent', 5, 'issue-worker', '10', 'running', 1, 2, NULL),
			('omni-stove/agent', 6, 'planner', '11', 'finished', NULL, 2, 3)`,
	);
	for (const file of after) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	const rows = old
		.prepare(
			"SELECT issue_number, run_id, status, display_title, run_attempt, conclusion FROM runs ORDER BY id",
		)
		.all();
	expect(rows).toEqual([
		{
			issue_number: 4,
			run_id: null,
			status: "expected",
			display_title: null,
			run_attempt: null,
			conclusion: null,
		},
		{
			issue_number: 5,
			run_id: "10",
			status: "running",
			display_title: null,
			run_attempt: null,
			conclusion: null,
		},
		{
			issue_number: 6,
			run_id: "11",
			status: "finished",
			display_title: null,
			run_attempt: null,
			conclusion: null,
		},
	]);
});

describe("照合の印", () => {
	beforeEach(() => {
		run(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES ('slack:C1:1.0', 'omni-stove/agent', 3, 0, 0)",
		);
	});

	it("起動していないと知らせた印は expected の run にだけ付けられる", () => {
		run(
			"INSERT INTO runs (repo, issue_number, workflow, status, labeled_at, stalled_at) VALUES ('omni-stove/agent', 4, 'issue-worker', 'expected', 1, 2)",
		);
		const running = () =>
			run(
				"INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at, stalled_at) VALUES ('omni-stove/agent', 5, 'issue-worker', '10', 'running', 1, 2)",
			);
		expect(running).toThrow(/CHECK/);
		expect(() =>
			run("UPDATE runs SET status = 'running', run_id = '11', started_at = 3"),
		).toThrow(/CHECK/);
	});

	it("親を閉じたと確かめた印は manual Issue にだけ付けられる", () => {
		const insert = (issue: number, kind: string) =>
			run(
				"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at, parent_closed_at) VALUES ('omni-stove/agent', ?, 'slack:C1:1.0', 3, ?, 0, 1)",
				issue,
				kind,
			);
		insert(5, "manual");
		expect(() => insert(4, "child")).toThrow(/CHECK/);
	});
});

describe("result_deliveries", () => {
	function insert(repo: string, runId: string, attempt: number, kind: string) {
		return run(
			"INSERT INTO result_deliveries (repo, run_id, run_attempt, kind, delivered_at) VALUES (?, ?, ?, ?, 0)",
			repo,
			runId,
			attempt,
			kind,
		);
	}

	it("同じ run の同じ kind は repo の綴りが違っても1件だけで、再実行と別の kind は並べられる", () => {
		insert("omni-stove/agent", "123", 1, "issue-worker");
		const duplicate = () =>
			insert("Omni-Stove/Agent", "123", 1, "issue-worker");
		expect(duplicate).toThrow(/UNIQUE/);
		insert("omni-stove/agent", "123", 2, "issue-worker");
		insert("omni-stove/agent", "123", 1, "ci-gate");
		expect(all("SELECT * FROM result_deliveries")).toHaveLength(3);
	});

	it.each<[string, [string, string, number, string]]>([
		["owner/name でない repo", ["agent", "123", 1, "issue-worker"]],
		["数字でない run_id", ["omni-stove/agent", "12a", 1, "issue-worker"]],
		["空の run_id", ["omni-stove/agent", "", 1, "issue-worker"]],
		["0 回目の実行", ["omni-stove/agent", "123", 0, "issue-worker"]],
		["空の kind", ["omni-stove/agent", "123", 1, ""]],
	])("%s は拒む", (_, row) => {
		expect(() => insert(...row)).toThrow(/CHECK/);
	});
});

it("result_deliveries を足しても、既存の表の行は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0005")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES ('slack:C1:1.0', 'omni-stove/agent', 3, 0, 0);
		INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES ('omni-stove/agent', 4, 'slack:C1:1.0', 3, 'child', 0);
		INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at) VALUES ('omni-stove/agent', 4, 'issue-worker', '10', 'running', 1);`,
	);
	for (const file of files.filter((file) => file >= "0005")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT thread_id FROM threads").all()).toEqual([
		{ thread_id: "slack:C1:1.0" },
	]);
	expect(old.prepare("SELECT issue_number FROM issue_links").all()).toEqual([
		{ issue_number: 4 },
	]);
	expect(old.prepare("SELECT run_id, status FROM runs").all()).toEqual([
		{ run_id: "10", status: "running" },
	]);
	expect(old.prepare("SELECT * FROM result_deliveries").all()).toEqual([]);
});

describe("stall_notices", () => {
	function insert(repo: string, pr: number, runId: string) {
		return run(
			"INSERT INTO stall_notices (repo, pr_number, run_id, notified_at) VALUES (?, ?, ?, 0)",
			repo,
			pr,
			runId,
		);
	}

	it("同じ PR の同じ run は repo の綴りが違っても1件だけで、別の run は並べられる", () => {
		insert("omni-stove/agent", 9, "70");
		expect(() => insert("Omni-Stove/Agent", 9, "70")).toThrow(/UNIQUE/);
		insert("omni-stove/agent", 9, "71");
		insert("omni-stove/agent", 9, "comment-5");
		expect(all("SELECT * FROM stall_notices")).toHaveLength(3);
	});

	it.each<[string, [string, number, string]]>([
		["owner/name でない repo", ["agent", 9, "70"]],
		["0 番の PR", ["omni-stove/agent", 0, "70"]],
		["空の run_id", ["omni-stove/agent", 9, ""]],
	])("%s は拒む", (_, row) => {
		expect(() => insert(...row)).toThrow(/CHECK/);
	});
});

describe("google_links", () => {
	beforeEach(() => {
		run(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0), ('slack', 'U2', 'hubot', 0)",
		);
	});

	function insert(
		userId: string,
		options: { email?: string; token?: string } = {},
	) {
		return run(
			"INSERT INTO google_links (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at) VALUES ('slack', ?, ?, ?, 'openid email', 0, 0)",
			userId,
			options.email ?? "a@example.com",
			options.token ?? "v1.iv.ciphertext",
		);
	}

	it("ユーザーごとに1件だけ持てる", () => {
		insert("U1");
		insert("U2", { email: "a@example.com" });
		expect(() => insert("U1", { email: "b@example.com" })).toThrow(/UNIQUE/);
	});

	it("GitHub を登録していないユーザーも連携でき、登録を外しても連携は残る", () => {
		insert("U9");
		insert("U1");
		run("DELETE FROM user_links WHERE user_id = 'U1'");
		expect(all("SELECT user_id FROM google_links ORDER BY user_id")).toEqual([
			{ user_id: "U1" },
			{ user_id: "U9" },
		]);
	});

	it("登録者を変えずにログインを変えても紐付けは残る", () => {
		insert("U1");
		run(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'renamed', 0) ON CONFLICT (platform, user_id) DO UPDATE SET github_login = excluded.github_login",
		);
		expect(all("SELECT user_id FROM google_links")).toEqual([
			{ user_id: "U1" },
		]);
	});

	it.each([
		["空のメール", { email: "" }],
		["空の refresh token", { token: "" }],
	])("%s は拒む", (_, options) => {
		expect(() => insert("U1", options)).toThrow(/CHECK/);
	});
});

it("google_links を足しても、既存の表の行は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0006")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0);
		INSERT INTO result_deliveries (repo, run_id, run_attempt, kind, delivered_at) VALUES ('omni-stove/agent', '10', 1, 'issue-worker', 0);`,
	);
	for (const file of files.filter((file) => file >= "0006")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT user_id FROM user_links").all()).toEqual([
		{ user_id: "U1" },
	]);
	expect(old.prepare("SELECT run_id FROM result_deliveries").all()).toEqual([
		{ run_id: "10" },
	]);
	expect(old.prepare("SELECT * FROM google_links").all()).toEqual([]);
});

describe("freee_links", () => {
	beforeEach(() => {
		run(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0), ('slack', 'U2', 'hubot', 0)",
		);
	});

	function insert(
		userId: string,
		options: { email?: string; refresh?: string; access?: string } = {},
	) {
		return run(
			"INSERT INTO freee_links (platform, user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at) VALUES ('slack', ?, 1, ?, 10, '株式会社テスト', ?, ?, 0, 0, 0, 0)",
			userId,
			options.email ?? "a@example.com",
			options.refresh ?? "v1.iv.refresh",
			options.access ?? "v1.iv.access",
		);
	}

	it("ユーザーごとに1件だけ持てる", () => {
		insert("U1");
		insert("U2");
		expect(() => insert("U1")).toThrow(/UNIQUE/);
	});

	it("GitHub を登録していないユーザーも連携でき、登録を外しても連携は残る", () => {
		insert("U9");
		insert("U1");
		run("DELETE FROM user_links WHERE user_id = 'U1'");
		expect(all("SELECT user_id FROM freee_links ORDER BY user_id")).toEqual([
			{ user_id: "U1" },
			{ user_id: "U9" },
		]);
	});

	it.each([
		["空のメール", { email: "" }],
		["空の refresh token", { refresh: "" }],
		["空の access token", { access: "" }],
	])("%s は拒む", (_, options) => {
		expect(() => insert("U1", options)).toThrow(/CHECK/);
	});
});

it("freee_links を足しても、既存の表の行は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0008")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0);
		INSERT INTO google_links (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at) VALUES ('slack', 'U1', 'a@example.com', 'v1.iv.ciphertext', 'openid email', 0, 0);`,
	);
	for (const file of files.filter((file) => file >= "0008")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT user_id FROM google_links").all()).toEqual([
		{ user_id: "U1" },
	]);
	expect(old.prepare("SELECT * FROM freee_links").all()).toEqual([]);
});

it("google_links と freee_links を作り直しても連携の行は残り、GitHub の登録を外しても消えない", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0011")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0);
		INSERT INTO google_links (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at) VALUES ('slack', 'U1', 'a@example.com', 'v1.iv.google', 'openid email', 1, 2);
		INSERT INTO freee_links (platform, user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at) VALUES ('slack', 'U1', 7, 'a@example.com', 10, '株式会社テスト', 'v1.iv.refresh', 'v1.iv.access', 3, 4, 5, 6);`,
	);
	for (const file of files.filter((file) => file >= "0011")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT * FROM google_links").all()).toEqual([
		{
			platform: "slack",
			user_id: "U1",
			google_email: "a@example.com",
			refresh_token: "v1.iv.google",
			scopes: "openid email",
			created_at: 1,
			updated_at: 2,
		},
	]);
	expect(old.prepare("SELECT * FROM freee_links").all()).toEqual([
		{
			platform: "slack",
			user_id: "U1",
			freee_user_id: 7,
			freee_email: "a@example.com",
			company_id: 10,
			company_name: "株式会社テスト",
			refresh_token: "v1.iv.refresh",
			access_token: "v1.iv.access",
			access_expires_at: 3,
			refresh_issued_at: 4,
			created_at: 5,
			updated_at: 6,
		},
	]);
	expect(
		old
			.prepare("SELECT name FROM sqlite_schema WHERE name GLOB '*_links_new'")
			.all(),
	).toEqual([]);
	old.exec("DELETE FROM user_links");
	expect(old.prepare("SELECT user_id FROM google_links").all()).toEqual([
		{ user_id: "U1" },
	]);
	expect(old.prepare("SELECT user_id FROM freee_links").all()).toEqual([
		{ user_id: "U1" },
	]);
});

it("microsoft_links と imap_accounts を作り直しても連携の行は残り、GitHub の登録を外しても消えない", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0036")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0);
		INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at) VALUES ('slack', 'U1', 'a@example.com', 'tenant', 'v1.iv.refresh', 'v1.iv.access', 1, 'Mail.ReadWrite', 2, 3);
		INSERT INTO imap_accounts (platform, user_id, host, port, username, password, drafts_folder, created_at, updated_at) VALUES ('slack', 'U1', 'imap.example.com', 993, 'a', 'v1.iv.password', 'Drafts', 4, 5);`,
	);
	const rows = () => ({
		microsoft: old.prepare("SELECT * FROM microsoft_links").all(),
		imap: old.prepare("SELECT * FROM imap_accounts").all(),
	});
	const before = rows();
	for (const file of files.filter((file) => file >= "0036")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(before.microsoft).toHaveLength(1);
	expect(before.imap).toHaveLength(1);
	expect(rows()).toEqual(before);
	old.exec("DELETE FROM user_links");
	expect(rows()).toEqual(before);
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

describe("llm_usage", () => {
	function insert(values: {
		source?: string;
		threadId?: string | null;
		repo?: string | null;
		issue?: number | null;
		runId?: string | null;
		input?: number;
		cost?: number | null;
		model?: string;
	}) {
		const row = {
			source: "issue-worker",
			threadId: null,
			repo: "omni-stove/agent",
			issue: 4,
			runId: "501",
			input: 10,
			cost: 0.5,
			model: "claude-sonnet-5-5",
			...values,
		};
		return run(
			"INSERT INTO llm_usage (source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, 1, 2, 3, ?, ?, 0)",
			row.source,
			row.threadId,
			row.repo,
			row.issue,
			row.model,
			row.input,
			row.cost,
			row.runId,
		);
	}

	it("会話とワークフローの使用量を並べられ、費用が不明なら NULL で持てる", () => {
		insert({});
		insert({ source: "planner", threadId: "slack:C1:1.0", cost: null });
		insert({
			source: "conversation",
			threadId: "slack:C1:1.0",
			repo: null,
			issue: null,
			runId: null,
		});
		const rows = all("SELECT source, cost_usd FROM llm_usage ORDER BY id");
		expect(rows).toEqual([
			{ source: "issue-worker", cost_usd: 0.5 },
			{ source: "planner", cost_usd: null },
			{ source: "conversation", cost_usd: 0.5 },
		]);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["知らない発生元", { source: "ci-gate" }],
		["owner/name でない repo", { repo: "agent" }],
		["repo のない Issue", { repo: null }],
		["Issue のないワークフロー", { issue: null }],
		["スレッドのない会話", { source: "conversation", runId: null }],
		["run のある会話", { source: "conversation", threadId: "slack:C1:1.0" }],
		["数字でない run_id", { runId: "abc" }],
		["負のトークン数", { input: -1 }],
		["負の費用", { cost: -1 }],
		["空のモデル名", { model: "" }],
		["Issue のある proposer", { source: "proposer" }],
		[
			"スレッドのある proposer",
			{ source: "proposer", issue: null, threadId: "slack:C1:1.0" },
		],
		["repo のない proposer", { source: "proposer", issue: null, repo: null }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});

	it("proposer の使用量は Issue もスレッドも無しに repo と run で持てる", () => {
		insert({ source: "proposer", issue: null });
		expect(
			all(
				"SELECT source, thread_id, repo, issue_number, run_id FROM llm_usage",
			),
		).toEqual([
			{
				source: "proposer",
				thread_id: null,
				repo: "omni-stove/agent",
				issue_number: null,
				run_id: "501",
			},
		]);
	});
});

it("llm_usage を proposer のために作り直しても、行と ID と run の重複の防止は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0018")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO llm_usage (id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt) VALUES
		(7, 'conversation', 'slack:C1:1.0', NULL, NULL, 'claude-sonnet-5-5', 1, 2, 3, 4, 0.5, NULL, 10, NULL),
		(9, 'issue-worker', NULL, 'omni-stove/agent', 4, 'claude-sonnet-5-5', 5, 6, 7, 8, NULL, '501', 11, 1);`,
	);
	for (const file of files.filter((file) => file >= "0018")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(
		old
			.prepare(
				"SELECT id, source, thread_id, repo, issue_number, cost_usd, run_id, run_attempt FROM llm_usage ORDER BY id",
			)
			.all(),
	).toEqual([
		{
			id: 7,
			source: "conversation",
			thread_id: "slack:C1:1.0",
			repo: null,
			issue_number: null,
			cost_usd: 0.5,
			run_id: null,
			run_attempt: null,
		},
		{
			id: 9,
			source: "issue-worker",
			thread_id: null,
			repo: "omni-stove/agent",
			issue_number: 4,
			cost_usd: null,
			run_id: "501",
			run_attempt: 1,
		},
	]);
	expect(() =>
		old.exec(
			"INSERT INTO llm_usage (source, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at, run_attempt) VALUES ('issue-worker', 'omni-stove/agent', 4, 'm', 0, 0, 0, 0, '501', 12, 1)",
		),
	).toThrow(/UNIQUE/);
	expect(
		old
			.prepare("SELECT name FROM sqlite_schema WHERE name = 'llm_usage_new'")
			.all(),
	).toEqual([]);
});

it("llm_usage を release-demo のために作り直しても行と ID は残り、release-demo の行はスレッドも Issue も持たない", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0023")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO llm_usage (id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt) VALUES
		(5, 'proposer', NULL, 'omni-stove/agent', NULL, 'claude-sonnet-5-5', 1, 2, 3, 4, 0.5, '700', 10, NULL);`,
	);
	for (const file of files.filter((file) => file >= "0023")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT id, source, run_id FROM llm_usage").all()).toEqual(
		[{ id: 5, source: "proposer", run_id: "700" }],
	);
	old.exec(
		"INSERT INTO llm_usage (source, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('release-demo', 'acme/app', 'm', 0, 0, 0, 0, '9001', 12)",
	);
	expect(() =>
		old.exec(
			"INSERT INTO llm_usage (source, thread_id, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('release-demo', 'slack:C1:1.0', 'acme/app', 'm', 0, 0, 0, 0, '9002', 12)",
		),
	).toThrow(/CHECK/);
});

it("llm_usage を investigator のために作り直しても行と ID は残り、investigator の行はスレッドを持てて Issue は持たない", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0026")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO llm_usage (id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt) VALUES
		(7, 'release-demo', NULL, 'acme/app', NULL, 'claude-sonnet-5-5', 1, 2, 3, 4, 0.5, '800', 10, NULL);`,
	);
	for (const file of files.filter((file) => file >= "0026")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT id, source, run_id FROM llm_usage").all()).toEqual(
		[{ id: 7, source: "release-demo", run_id: "800" }],
	);
	old.exec(
		"INSERT INTO llm_usage (source, thread_id, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('investigator', 'slack:C1:1.0', 'acme/app', 'm', 0, 0, 0, 0, '9001', 12)",
	);
	old.exec(
		"INSERT INTO llm_usage (source, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('investigator', 'acme/app', 'm', 0, 0, 0, 0, '9002', 12)",
	);
	expect(() =>
		old.exec(
			"INSERT INTO llm_usage (source, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('investigator', 'acme/app', 3, 'm', 0, 0, 0, 0, '9003', 12)",
		),
	).toThrow(/CHECK/);
});

it("llm_usage を mail のために作り直しても行と ID は残り、mail の行はスレッドを持たなくてもよく、run と Issue は持たない", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0032")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO llm_usage (id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt) VALUES
		(3, 'conversation', 'slack:C1:1.0', NULL, NULL, 'claude-sonnet-5-5', 1, 2, 3, 4, 0.1, NULL, 5, NULL),
		(7, 'investigator', 'slack:C1:1.0', 'acme/app', NULL, 'claude-sonnet-5-5', 1, 2, 3, 4, 0.5, '800', 10, 1);`,
	);
	for (const file of files.filter((file) => file >= "0032")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(
		old.prepare("SELECT id, source, run_id, run_attempt FROM llm_usage").all(),
	).toEqual([
		{ id: 3, source: "conversation", run_id: null, run_attempt: null },
		{ id: 7, source: "investigator", run_id: "800", run_attempt: 1 },
	]);
	old.exec(
		"INSERT INTO llm_usage (source, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, recorded_at) VALUES ('mail', 'acme/app', 'm', 0, 0, 0, 0, 12)",
	);
	old.exec(
		"INSERT INTO llm_usage (source, thread_id, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, recorded_at) VALUES ('mail', 'slack:C1:2.0', 'acme/app', 'm', 0, 0, 0, 0, 12)",
	);
	for (const bad of [
		"INSERT INTO llm_usage (source, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, recorded_at) VALUES ('mail', 'acme/app', 3, 'm', 0, 0, 0, 0, 12)",
		"INSERT INTO llm_usage (source, repo, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, run_id, recorded_at) VALUES ('mail', 'acme/app', 'm', 0, 0, 0, 0, '9001', 12)",
		"INSERT INTO llm_usage (source, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, recorded_at) VALUES ('mail', 'm', 0, 0, 0, 0, 12)",
	]) {
		expect(() => old.exec(bad)).toThrow(/CHECK/);
	}
	expect(
		old
			.prepare(
				"SELECT name FROM sqlite_schema WHERE tbl_name = 'llm_usage' AND type = 'index' AND sql IS NOT NULL ORDER BY name",
			)
			.all(),
	).toEqual([
		{ name: "llm_usage_issue" },
		{ name: "llm_usage_recorded_at" },
		{ name: "llm_usage_run_attempt" },
		{ name: "llm_usage_thread" },
	]);
});

describe("mail_replies", () => {
	function insertUser(userId = "U1") {
		run(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', ?, 'alice-gh', 0)",
			userId,
		);
	}

	function insertWatch() {
		return Number(
			run(
				`INSERT INTO mail_watches (platform, user_id, github_login, provider, criteria, channel_id, repo, locale, created_at)
				VALUES ('slack', 'U1', 'alice-gh', 'gmail', '{"to":["support@example.com"]}', 'C1', 'acme/app', 'ja', 0)`,
			).lastInsertRowid,
		);
	}

	function insertJob(
		values: {
			watchId?: number | null;
			messageId?: string;
			status?: string;
			draftId?: string | null;
			draftUrl?: string | null;
			leaseToken?: string | null;
			leaseUntil?: number | null;
		} = {},
	) {
		return run(
			`INSERT INTO mail_jobs (watch_id, platform, user_id, github_login, provider, message_id, mail_thread_id, repo,
				channel_id, locale, status, draft_id, draft_url, lease_token, lease_until, created_at, updated_at)
			VALUES (?, 'slack', 'U1', 'alice-gh', 'gmail', ?, 't1', 'acme/app', 'C1', 'ja', ?, ?, ?, ?, ?, 0, 0)`,
			values.watchId === undefined ? null : values.watchId,
			values.messageId ?? "m1",
			values.status ?? "received",
			values.draftId ?? null,
			values.draftUrl ?? null,
			values.leaseToken ?? null,
			values.leaseUntil ?? null,
		);
	}

	it("同じ見張りの同じメールは 1 行にしかならず、手で頼んだものは重ねられる", () => {
		insertUser();
		const watch = insertWatch();
		insertJob({ watchId: watch });
		expect(() => insertJob({ watchId: watch })).toThrow(/UNIQUE/);
		insertJob({ watchId: watch, messageId: "m2" });
		insertJob();
		insertJob();
		expect(all("SELECT id FROM mail_jobs")).toHaveLength(4);
	});

	it("下書き済みには下書きが要り、知らない状態や片方だけの印は断る", () => {
		insertUser();
		insertJob({ status: "drafted", draftId: "d1", draftUrl: "https://x" });
		expect(() => insertJob({ status: "drafted" })).toThrow(/CHECK/);
		expect(() => insertJob({ status: "sent" })).toThrow(/CHECK/);
		expect(() => insertJob({ draftId: "d1" })).toThrow(/CHECK/);
		expect(() => insertJob({ leaseToken: "x" })).toThrow(/CHECK/);
		expect(() =>
			insertJob({ status: "failed", leaseToken: "x", leaseUntil: 1 }),
		).toThrow(/CHECK/);
	});

	it("登録を消すと、その人の見張りと仕事も消える", () => {
		insertUser();
		const watch = insertWatch();
		insertJob({ watchId: watch });
		insertJob();
		run("DELETE FROM user_links");
		expect(all("SELECT * FROM mail_watches")).toEqual([]);
		expect(all("SELECT * FROM mail_jobs")).toEqual([]);
	});

	it("機密のメールのチャンネルはワークスペース（platform）に 1 つ", () => {
		run(
			"INSERT INTO mail_confidential_channels (platform, channel_id, updated_by, updated_at) VALUES ('slack', 'C9', 'alice-gh', 0)",
		);
		expect(() =>
			run(
				"INSERT INTO mail_confidential_channels (platform, channel_id, updated_by, updated_at) VALUES ('slack', 'C8', 'alice-gh', 0)",
			),
		).toThrow(/UNIQUE|PRIMARY/);
	});

	it("見張りと仕事は知らない接続先を断り、見張りの条件は JSON のオブジェクトに限る", () => {
		insertUser();
		const watch = (provider: string, criteria: string) =>
			run(
				`INSERT INTO mail_watches (platform, user_id, github_login, provider, criteria, channel_id, repo, locale, created_at)
				VALUES ('slack', 'U1', 'alice-gh', ?, ?, 'C1', 'acme/app', 'ja', 0)`,
				provider,
				criteria,
			);
		watch("imap", '{"folder":"サポート"}');
		watch("outlook", "{}");
		expect(() => watch("yahoo", "{}")).toThrow(/CHECK/);
		expect(() => watch("gmail", "to:support@example.com")).toThrow(/CHECK/);
		expect(() => watch("gmail", "[]")).toThrow(/CHECK/);
		expect(() =>
			run(
				`INSERT INTO mail_jobs (platform, user_id, github_login, provider, message_id, mail_thread_id, repo, channel_id,
					locale, created_at, updated_at)
				VALUES ('slack', 'U1', 'alice-gh', 'pop3', 'm1', 't1', 'acme/app', 'C1', 'ja', 0, 0)`,
			),
		).toThrow(/CHECK/);
	});
});

it("0033_mailboxes は今ある見張りを gmail の空の条件にして止め、仕事は ID と状態を残して gmail にする", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	const at = files.indexOf("0033_mailboxes.sql");
	const apply = (names: string[]) => {
		for (const file of names) {
			old.exec(readFileSync(join(migrationsDir, file), "utf8"));
		}
	};
	apply(files.slice(0, at));
	old.exec(`
		INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'alice-gh', 0);
		INSERT INTO mail_watches (id, platform, user_id, github_login, query, channel_id, repo, locale, created_at, checked_at)
			VALUES (7, 'slack', 'U1', 'alice-gh', 'to:support@example.com', 'C1', 'acme/app', 'ja', 1, 2);
		INSERT INTO mail_watches (id, platform, user_id, github_login, query, channel_id, repo, locale, created_at, stopped_at)
			VALUES (8, 'slack', 'U1', 'alice-gh', 'from:example.com', 'C1', 'acme/app', 'ja', 1, 5);
		INSERT INTO mail_jobs (id, watch_id, platform, user_id, github_login, gmail_message_id, gmail_thread_id, repo,
			channel_id, thread_id, locale, status, draft_id, draft_url, attempts, posts, created_at, updated_at)
			VALUES (3, 7, 'slack', 'U1', 'alice-gh', 'm1', 't1', 'acme/app', 'C1', 'slack:C1:1.0', 'ja', 'drafted', 'd1',
				'https://x', 2, 'summary draft', 10, 11);`);
	const before = Date.now();
	apply(files.slice(at));

	const watches = old
		.prepare(
			"SELECT id, provider, criteria, checked_at, stopped_at FROM mail_watches ORDER BY id",
		)
		.all() as { id: number; stopped_at: number }[];
	expect(watches).toEqual([
		{
			id: 7,
			provider: "gmail",
			criteria: "{}",
			checked_at: 2,
			stopped_at: expect.any(Number),
		},
		{
			id: 8,
			provider: "gmail",
			criteria: "{}",
			checked_at: null,
			stopped_at: 5,
		},
	]);
	expect(watches[0]?.stopped_at).toBeGreaterThanOrEqual(before - 1000);
	expect(old.prepare("SELECT * FROM mail_jobs").all()).toEqual([
		expect.objectContaining({
			id: 3,
			watch_id: 7,
			provider: "gmail",
			message_id: "m1",
			mail_thread_id: "t1",
			thread_id: "slack:C1:1.0",
			status: "drafted",
			draft_id: "d1",
			attempts: 2,
			posts: "summary draft",
		}),
	]);
	expect(
		old
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'mail_jobs' AND name NOT LIKE 'sqlite_%' ORDER BY name",
			)
			.all(),
	).toEqual([
		{ name: "mail_jobs_investigation" },
		{ name: "mail_jobs_mail_thread" },
		{ name: "mail_jobs_open" },
		{ name: "mail_jobs_undigested" },
		{ name: "mail_jobs_watch_message" },
	]);
	old.exec("DELETE FROM mail_watches WHERE id = 7");
	expect(old.prepare("SELECT id FROM mail_jobs").all()).toEqual([]);
});

describe("microsoft_links と imap_accounts", () => {
	function insertMicrosoft(userId = "U1") {
		return run(
			`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token, access_expires_at,
				scopes, created_at, updated_at)
			VALUES ('slack', ?, 'alice@example.com', 'tenant', 'v1.iv.refresh', 'v1.iv.access', 0, 'Mail.ReadWrite', 0, 0)`,
			userId,
		);
	}

	function insertImap(
		values: { port?: number; draftsFolder?: string | null } = {},
	) {
		return run(
			`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, drafts_folder, created_at,
				updated_at)
			VALUES ('slack', 'U1', 'imap.example.com', ?, 'alice', 'v1.iv.password', ?, 0, 0)`,
			values.port ?? 993,
			values.draftsFolder === undefined ? null : values.draftsFolder,
		);
	}

	it("GitHub を登録していない人も連携でき、1 人 1 件だけ持てる", () => {
		insertMicrosoft();
		insertImap();
		expect(() => insertMicrosoft()).toThrow(/UNIQUE|PRIMARY/);
		expect(() => insertImap()).toThrow(/UNIQUE|PRIMARY/);
		insertMicrosoft("U9");
		expect(all("SELECT user_id FROM microsoft_links ORDER BY user_id")).toEqual(
			[{ user_id: "U1" }, { user_id: "U9" }],
		);
	});

	it("IMAP のポートは 1〜65535、下書きフォルダは空にしない", () => {
		expect(() => insertImap({ port: 0 })).toThrow(/CHECK/);
		expect(() => insertImap({ draftsFolder: "" })).toThrow(/CHECK/);
		insertImap({ draftsFolder: "Drafts" });
	});
});

it("connect_links は IMAP のフォームと Outlook のリンクを受け、作り直す前のリンクを残す", () => {
	const before = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	const at = files.indexOf("0035_connect_links_imap.sql");
	const apply = (names: string[]) => {
		for (const file of names) {
			before.exec(readFileSync(join(migrationsDir, file), "utf8"));
		}
	};
	const insert = (id: string, service: string) =>
		before
			.prepare(
				`INSERT INTO connect_links (id, service, platform, user_id, created_at, expires_at)
				VALUES (?, ?, 'slack', 'U1', 0, 600000)`,
			)
			.run(id, service);
	apply(files.slice(0, at));
	insert("g1", "google");
	expect(() => insert("i0", "imap")).toThrow(/CHECK/);
	apply(files.slice(at));
	insert("i1", "imap");
	insert("m1", "microsoft");
	expect(() => insert("x1", "outlook")).toThrow(/CHECK/);
	expect(
		before.prepare("SELECT id, service FROM connect_links ORDER BY id").all(),
	).toEqual([
		{ id: "g1", service: "google" },
		{ id: "i1", service: "imap" },
		{ id: "m1", service: "microsoft" },
	]);
});

it("0034_microsoft_connect_links は今あるリンクを残し、Microsoft のリンクを持てるようにする", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	const at = files.indexOf("0034_microsoft_connect_links.sql");
	const apply = (names: string[]) => {
		for (const file of names) {
			old.exec(readFileSync(join(migrationsDir, file), "utf8"));
		}
	};
	apply(files.slice(0, at));
	const insert = (id: string, service: string) =>
		old
			.prepare(
				`INSERT INTO connect_links (id, service, platform, user_id, user_name, created_at, expires_at, used_at)
				VALUES (?, ?, 'slack', 'U1', 'Alice', 1, 2, 3)`,
			)
			.run(id, service);
	insert("g1", "google");
	expect(() => insert("m0", "microsoft")).toThrow(/CHECK/);
	apply(files.slice(at, at + 1));

	expect(old.prepare("SELECT * FROM connect_links").all()).toEqual([
		{
			id: "g1",
			service: "google",
			platform: "slack",
			user_id: "U1",
			user_name: "Alice",
			created_at: 1,
			expires_at: 2,
			used_at: 3,
		},
	]);
	insert("m1", "microsoft");
	expect(() => insert("x1", "imap")).toThrow(/CHECK/);
	expect(
		old
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'connect_links' AND name NOT LIKE 'sqlite_%'",
			)
			.all(),
	).toEqual([{ name: "connect_links_expires_at" }]);
});

describe("investigations", () => {
	const ID = "0123456789abcdef0123456789abcdef";

	function insert(
		values: {
			id?: string;
			repo?: string;
			locale?: string;
			status?: string;
			runUrl?: string | null;
			settledAt?: number | null;
		} = {},
	) {
		return run(
			`INSERT INTO investigations (id, repo, platform, channel_id, thread_id, locale, requested_by, question, status, run_url, dispatched_at, settled_at)
			VALUES (?, ?, 'slack', 'C1', 'slack:C1:1.0', ?, 'alice-gh', '注文を CSV で書き出せるか', ?, ?, 0, ?)`,
			values.id ?? ID,
			values.repo ?? "acme/app",
			values.locale ?? "ja",
			values.status ?? "dispatched",
			values.runUrl ?? null,
			values.settledAt ?? null,
		);
	}

	it("dispatch した質問と、結果で決まった質問を持てる", () => {
		insert();
		insert({
			id: "f".repeat(32),
			status: "answered",
			runUrl: "https://github.com/acme/app/actions/runs/1",
			settledAt: 5,
		});
		insert({ id: "e".repeat(32), status: "timed_out", settledAt: 5 });
		const rows = all("SELECT id FROM investigations WHERE repo = 'ACME/APP'");
		expect(rows).toHaveLength(3);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["32 桁の 16 進でない id", { id: "../x" }],
		["owner/name でない repo", { repo: "acme" }],
		["知らない言語", { locale: "fr" }],
		["知らない状態", { status: "asked" }],
		["決まった時刻の無い answered", { status: "answered", runUrl: "u" }],
		["決まった時刻のある dispatched", { settledAt: 5 }],
		["timed_out の run", { status: "timed_out", settledAt: 5, runUrl: "u" }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});
});

describe("request_events", () => {
	function insert(values: {
		repo?: string;
		issue?: number | null;
		kind?: string;
		detail?: string;
	}) {
		const row = {
			repo: "omni-stove/agent",
			issue: 3,
			kind: "question_asked",
			detail: '{"questions":2}',
			...values,
		};
		return run(
			"INSERT INTO request_events (thread_id, repo, issue_number, kind, detail, recorded_at) VALUES ('slack:C1:1.0', ?, ?, ?, ?, 0)",
			row.repo,
			row.issue,
			row.kind,
			row.detail,
		);
	}

	it("どの kind も親 Issue の前の出来事も持て、detail を JSON として引ける", () => {
		for (const kind of [
			"question_asked",
			"reminder_sent",
			"decision_asked",
			"replanned",
			"retried",
			"implemented",
			"completed",
			"cancelled",
		]) {
			insert({ kind });
		}
		insert({ kind: "cancelled", issue: null, detail: "{}" });
		expect(all("SELECT * FROM request_events")).toHaveLength(9);
		expect(
			all(
				"SELECT SUM(json_extract(detail, '$.questions')) AS questions FROM request_events WHERE kind = 'question_asked'",
			),
		).toEqual([{ questions: 2 }]);
	});

	it("detail を省くと空のオブジェクトになる", () => {
		run(
			"INSERT INTO request_events (thread_id, repo, kind, recorded_at) VALUES ('slack:C1:1.0', 'omni-stove/agent', 'cancelled', 0)",
		);
		expect(all("SELECT detail FROM request_events")).toEqual([
			{ detail: "{}" },
		]);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["知らない kind", { kind: "asked" }],
		["owner/name でない repo", { repo: "omni-stove/agent/x" }],
		["0 番の Issue", { issue: 0 }],
		["JSON でない detail", { detail: "questions=2" }],
		["オブジェクトでない detail", { detail: "[1]" }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});
});

describe("proposals", () => {
	function insert(values: {
		repo?: string;
		issue?: number;
		status?: string;
		createdAt?: number;
		decidedAt?: number | null;
		decidedBy?: string | null;
	}) {
		const row = {
			repo: "omni-stove/agent",
			issue: 3,
			status: "proposed",
			createdAt: 0,
			decidedAt: null,
			decidedBy: null,
			...values,
		};
		return run(
			"INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at, decided_at, decided_by) VALUES (?, ?, 'slack', 'C1', 'slack:C1:1.0', ?, ?, ?, ?)",
			row.repo,
			row.issue,
			row.status,
			row.createdAt,
			row.decidedAt,
			row.decidedBy,
		);
	}

	it("どの状態も持て、返事のない提案を repo ごとに数えられる", () => {
		insert({ issue: 1 });
		insert({ issue: 2, repo: "Omni-Stove/Agent" });
		let issue = 3;
		for (const status of ["adopted", "rejecting", "rejected"]) {
			insert({ issue, status, decidedAt: 1, decidedBy: "octocat" });
			issue += 1;
		}
		insert({ issue: 6, status: "expired", decidedAt: 1 });
		insert({ issue: 7, repo: "omni-stove/shooter" });
		expect(
			all(
				"SELECT COUNT(*) AS unanswered FROM proposals WHERE repo = ? AND status = 'proposed'",
				"omni-stove/agent",
			),
		).toEqual([{ unanswered: 2 }]);
	});

	it("同じ Issue の提案は repo の綴りが違っても1件だけ", () => {
		insert({});
		expect(() => insert({ repo: "Omni-Stove/Agent" })).toThrow(/UNIQUE/);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["知らない状態", { status: "pending" }],
		["owner/name でない repo", { repo: "omni-stove/agent/x" }],
		["0 番の Issue", { issue: 0 }],
		["決めた時刻のある未判断", { decidedAt: 1 }],
		["決めた時刻の無い採用", { status: "adopted", decidedBy: "octocat" }],
		["決めた人の無い不採用", { status: "rejected", decidedAt: 1 }],
		[
			"決めた人のいる期限切れ",
			{ status: "expired", decidedAt: 1, decidedBy: "octocat" },
		],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});
});

describe("relays", () => {
	function insert(values: {
		threadId?: string;
		locale?: string;
		repliedAt?: number | null;
		replyMessageId?: string | null;
	}) {
		const row = {
			threadId: "slack:C2:2.0",
			locale: "ja",
			repliedAt: null,
			replyMessageId: null,
			...values,
		};
		return run(
			"INSERT INTO relays (platform, channel_id, thread_id, source_thread_id, requested_by, locale, created_at, replied_at, reply_message_id) VALUES ('slack', 'C2', ?, 'slack:C1:1.0', 'U1', ?, 0, ?, ?)",
			row.threadId,
			row.locale,
			row.repliedAt,
			row.replyMessageId,
		);
	}

	it("返信の前と後を持て、届けた投稿のスレッドは1件だけ", () => {
		insert({});
		insert({ threadId: "slack:C2:3.0", repliedAt: 1, replyMessageId: "4.0" });
		expect(() => insert({})).toThrow(/UNIQUE/);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["知らない言語", { locale: "fr" }],
		["返信の無い返信時刻", { repliedAt: 1 }],
		["返信時刻の無い返信", { replyMessageId: "4.0" }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});
});

describe("research_runs", () => {
	function insert(values: {
		user?: string;
		thread?: string;
		request?: number;
		at?: number;
	}) {
		return run(
			"INSERT INTO research_runs (platform, user_id, thread_id, request_id, created_at) VALUES ('slack', ?, ?, ?, ?)",
			values.user ?? "U1",
			values.thread ?? "slack:C1:1.0",
			values.request ?? 1,
			values.at ?? 0,
		);
	}

	it("頼んだ人ごとに、スレッドをまたいで期間内の依頼を数えられ、同じスレッドの同じ依頼は 1 件だけ", () => {
		insert({ request: 1, at: 10 });
		insert({ request: 2, at: 20 });
		insert({ thread: "slack:C2:1.0", request: 1, at: 30 });
		insert({ user: "U2", thread: "slack:C3:1.0", at: 30 });
		expect(
			all(
				"SELECT COUNT(*) AS n FROM research_runs WHERE platform = 'slack' AND user_id = 'U1' AND created_at > 15",
			),
		).toEqual([{ n: 2 }]);
		expect(() => insert({ request: 1, at: 40 })).toThrow(/UNIQUE/);
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["空のユーザー", { user: "" }],
		["空のスレッド", { thread: "" }],
		["0 番の依頼", { request: 0 }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});
});

describe("surveys", () => {
	function insert(values: {
		status?: string;
		answerType?: string;
		options?: string;
		post?: string | null;
		sentAt?: number | null;
		lease?: string | null;
	}) {
		const row = {
			status: "pending",
			answerType: "single",
			options: '["はい","いいえ"]',
			post: null,
			sentAt: null,
			lease: null,
			...values,
		};
		return run(
			"INSERT INTO surveys (platform, requester_id, thread_id, channel_id, question_message_id, question_thread_id, question, answer_type, options, visibility, deadline_at, locale, status, lease_token, lease_until, created_at, updated_at, sent_at) VALUES ('slack', 'U0', 'slack:C1:1.0', 'C9', ?1, ?1, '出社する？', ?2, ?3, 'named', 100, 'ja', ?4, ?5, CASE WHEN ?5 IS NULL THEN NULL ELSE 50 END, 0, 0, ?6)",
			row.post,
			row.answerType,
			row.options,
			row.status,
			row.lease,
			row.sentAt,
		);
	}

	it("送っている途中の質問は印を持て、受付中の質問は質問カードを持つ", () => {
		insert({ status: "sending", lease: "l1" });
		insert({ status: "open", post: "1.0", sentAt: 10 });
		insert({ answerType: "free_text", options: "[]" });
	});

	it.each<[string, Parameters<typeof insert>[0]]>([
		["知らない状態", { status: "asking" }],
		["確認待ちの印", { lease: "l1" }],
		["質問カードの無い受付中", { status: "open" }],
		["選択肢が 1 つ", { options: '["はい"]' }],
		["自由記述の選択肢", { answerType: "free_text" }],
		["配列でない選択肢", { options: '{"a":1}' }],
	])("%s は拒む", (_, values) => {
		expect(() => insert(values)).toThrow(/CHECK/);
	});

	it("対象者は質問ごとに 1 人 1 行、回答は対象者だけが 1 行持てる", () => {
		insert({ status: "open", post: "1.0", sentAt: 10 });
		const target = () =>
			run("INSERT INTO survey_targets (survey_id, user_id) VALUES (1, 'U1')");
		target();
		expect(target).toThrow(/UNIQUE|PRIMARY KEY/);

		const answer = (userId: string) =>
			run(
				"INSERT INTO survey_answers (survey_id, user_id, choices, answered_at) VALUES (1, ?, '[\"はい\"]', 20)",
				userId,
			);
		answer("U1");
		expect(() => answer("U1")).toThrow(/UNIQUE|PRIMARY KEY/);
		expect(() => answer("U2")).toThrow(/FOREIGN KEY/);
	});
});

describe("api_tokens と api_turns", () => {
	const HASH = "a".repeat(64);

	function insertToken(
		values: { name?: string; hash?: string; revokedAt?: number | null } = {},
	) {
		return run(
			"INSERT INTO api_tokens (name, token_sha256, platform, issued_by, channel_id, locale, created_at, revoked_at) VALUES (?, ?, 'slack', 'U1', 'C1', 'ja', 0, ?)",
			values.name ?? "監視 bot",
			values.hash ?? HASH,
			values.revokedAt ?? null,
		);
	}

	function insertTurn(
		values: {
			key?: string;
			status?: string;
			threadId?: string | null;
			postUrl?: string | null;
		} = {},
	) {
		return run(
			"INSERT INTO api_turns (token_id, idempotency_key, body_sha256, status, thread_id, post_url, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, 0, 0)",
			values.key ?? "k1",
			HASH,
			values.status ?? "accepted",
			values.threadId ?? null,
			values.postUrl ?? null,
		);
	}

	it("使えるトークンの名前は大文字小文字を区別せず1つだけで、取り消したものの名前は使い直せる", () => {
		insertToken();
		expect(() =>
			insertToken({ name: "監視 BOT", hash: "b".repeat(64) }),
		).toThrow(/UNIQUE/);
		run("UPDATE api_tokens SET revoked_at = 1");
		insertToken({ name: "監視 BOT", hash: "b".repeat(64) });
		expect(() => insertToken({ name: "x" })).toThrow(/UNIQUE/);
	});

	it.each([
		["SHA-256 の 16 進でない token_sha256", { hash: "secret" }],
		["大文字の token_sha256", { hash: "A".repeat(64) }],
		["空の名前", { name: "" }],
	])("%s は拒む", (_, values) => {
		expect(() => insertToken(values)).toThrow(/CHECK/);
	});

	it("同じトークンの同じ Idempotency-Key は1件だけで、スレッドは投稿した後にだけ持つ", () => {
		insertToken();
		insertTurn();
		expect(() => insertTurn()).toThrow(/UNIQUE/);
		insertTurn({
			key: "k2",
			status: "running",
			threadId: "slack:C1:1.0",
			postUrl: "https://slack.com/archives/C1/p10",
		});
		insertTurn({ key: "k3", status: "answered", threadId: "slack:C1:2.0" });
		expect(() =>
			insertTurn({ key: "k4", status: "accepted", threadId: "slack:C1:3.0" }),
		).toThrow(/CHECK/);
		expect(() => insertTurn({ key: "k5", status: "running" })).toThrow(/CHECK/);
		expect(() => insertTurn({ key: "k6", postUrl: "https://x" })).toThrow(
			/CHECK/,
		);
		expect(() => insertTurn({ key: "", status: "accepted" })).toThrow(/CHECK/);
	});

	it("トークンを消すと、その依頼も消える", () => {
		insertToken();
		insertTurn();
		run("DELETE FROM api_tokens");
		expect(all("SELECT * FROM api_turns")).toEqual([]);
	});
});

it("運用指標の表を足しても、既存の表の行は残る", () => {
	const old = new DatabaseSync(":memory:");
	const files = readdirSync(migrationsDir).sort();
	for (const file of files.filter((file) => file < "0007")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	old.exec(
		`INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES ('slack:C1:1.0', 'omni-stove/agent', 3, 0, 0);
		INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U1', 'octocat', 0);`,
	);
	for (const file of files.filter((file) => file >= "0007")) {
		old.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	expect(old.prepare("SELECT thread_id FROM threads").all()).toEqual([
		{ thread_id: "slack:C1:1.0" },
	]);
	expect(old.prepare("SELECT user_id FROM user_links").all()).toEqual([
		{ user_id: "U1" },
	]);
	expect(old.prepare("SELECT * FROM llm_usage").all()).toEqual([]);
	expect(old.prepare("SELECT * FROM request_events").all()).toEqual([]);
});
