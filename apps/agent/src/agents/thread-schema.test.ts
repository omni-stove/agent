import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
	migrateThreadSchema,
	type SqlRun,
	type SqlValue,
	THREAD_SCHEMA_VERSION,
} from "./thread-schema";

function toInput(value: SqlValue): SQLInputValue {
	return value instanceof ArrayBuffer ? new Uint8Array(value) : value;
}

function runner(db: DatabaseSync): SqlRun {
	return (query, ...bindings) => {
		const params = bindings.map(toInput);
		return db.prepare(query).all(...params) as Record<string, SqlValue>[];
	};
}

interface Answer {
	option?: string;
	text?: string;
	by?: [platform: string, userId: string];
	delegated?: 0 | 1;
	at?: number;
}

const options = JSON.stringify([
	{ id: "replace", label: "置き換える", description: "" },
	{ id: "keep", label: "並べて残す", description: "" },
]);

let run: SqlRun;

beforeEach(() => {
	run = runner(new DatabaseSync(":memory:"));
});

// The versions just before a migration a test starts from; see MIGRATIONS in thread-schema.ts.
const BEFORE_REMINDER_PAUSE = 9;
const BEFORE_DECISION_ORIGINS = 10;
const BEFORE_IMAGE_DETAILS = 18;
const BEFORE_THREAD_LOCALE = 19;
const BEFORE_NOTICES = 23;
const BEFORE_NOTICE_RECIPIENTS = 24;
const BEFORE_MEETING_LINKS = 25;
const BEFORE_HELD_REQUESTS = 26;
const BEFORE_DROPPED_HELD = 27;
const BEFORE_CALENDAR_CHANGES = 28;
const BEFORE_RUN_ATTEMPTS = 29;
const BEFORE_PROMPT_NOTICES = 31;
const BEFORE_WEEKLY_REPORTS = 33;

describe("migrateThreadSchema", () => {
	it("空のデータベースを最新の版にし、2回目は何もしない", () => {
		expect(migrateThreadSchema(run)).toBe(0);
		expect(migrateThreadSchema(run)).toBe(THREAD_SCHEMA_VERSION);
		const rows = run("SELECT version FROM thread_schema_version");
		expect(rows).toEqual([{ version: THREAD_SCHEMA_VERSION }]);
	});

	it("リマインダーの停止を足す前の版の依頼と質問は、最新の版にしても止まっていないまま残る", () => {
		migrateThreadSchema(run, BEFORE_REMINDER_PAUSE);
		const [request] = run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at, card_message_id) VALUES ('omni-stove/agent', 42, 'waiting', 'slack', 'U1', 0, 0, '1700000000.000200') RETURNING *",
		);
		run(
			"INSERT INTO questions (request_id, question_id, question, options, recommended, asked_at, reminders_sent) VALUES (?, 'screen', '既存の画面は？', ?, 'replace', 0, 1)",
			request?.id ?? null,
			options,
		);
		const pause =
			"SELECT reminders_paused_at, reminders_paused_until FROM requests";
		expect(() => run(pause)).toThrow();

		expect(migrateThreadSchema(run)).toBe(BEFORE_REMINDER_PAUSE);

		expect(run("SELECT * FROM requests")).toEqual([
			{
				...request,
				reminders_paused_at: null,
				reminders_paused_until: null,
				answers_comment_url: null,
			},
		]);
		const questions = run("SELECT question_id, reminders_sent FROM questions");
		expect(questions).toEqual([{ question_id: "screen", reminders_sent: 1 }]);
		const untilAlone = "UPDATE requests SET reminders_paused_until = 1";
		expect(() => run(untilAlone)).toThrow(/CHECK/);
		run("UPDATE requests SET reminders_paused_at = 1");
		expect(run(pause)).toEqual([
			{ reminders_paused_at: 1, reminders_paused_until: null },
		]);
	});

	it("判断の種類を広げる前の版の判断は、最新の版にしても種類を保ち、新しい種類も入る", () => {
		migrateThreadSchema(run, BEFORE_DECISION_ORIGINS);
		const [request] = run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 42, 'filed', 'slack', 'U1', 0, 0) RETURNING id",
		);
		const insert = (runId: string, origin: string) =>
			run(
				"INSERT INTO decisions (request_id, repo, issue_number, run_id, origin, reason, options, resume_label, asked_at) VALUES (?, 'omni-stove/agent', 43, ?, ?, '理由', '[]', 'implementation', 0)",
				request?.id ?? null,
				runId,
				origin,
			);
		insert("1", "ci-gate");
		expect(() => insert("2", "stuck-pr")).toThrow(/CHECK/);

		migrateThreadSchema(run);

		insert("2", "stuck-pr");
		insert("3", "no-change");
		expect(() => insert("4", "other")).toThrow(/CHECK/);
		expect(run("SELECT run_id, origin FROM decisions ORDER BY run_id")).toEqual(
			[
				{ run_id: "1", origin: "ci-gate" },
				{ run_id: "2", origin: "stuck-pr" },
				{ run_id: "3", origin: "no-change" },
			],
		);
	});

	it("判断を run の attempt ごとにする前の版の判断は、最初の attempt として残り、resuming のものは決めた時から数える", () => {
		migrateThreadSchema(run, BEFORE_RUN_ATTEMPTS);
		const [request] = run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 42, 'filed', 'slack', 'U1', 0, 0) RETURNING id",
		);
		const requestId = request?.id ?? null;
		const insertDecided = (runId: string, state: string) =>
			run(
				"INSERT INTO decisions (request_id, repo, issue_number, run_id, origin, reason, options, resume_label, chosen, decided_by_platform, decided_by_user_id, asked_at, decided_at, resume_state, card_message_id) VALUES (?, 'omni-stove/agent', 43, ?, 'stuck-pr', '理由', '[]', 'implementation', 'keep', 'slack', 'U2', 0, 5, ?, '1.2')",
				requestId,
				runId,
				state,
			);
		insertDecided("1", "resuming");
		insertDecided("2", "failed");

		migrateThreadSchema(run);

		expect(
			run(
				"SELECT run_id, run_attempt, origin, resume_state, resuming_since, card_message_id FROM decisions ORDER BY id",
			),
		).toEqual([
			{
				run_id: "1",
				run_attempt: 1,
				origin: "stuck-pr",
				resume_state: "resuming",
				resuming_since: 5,
				card_message_id: "1.2",
			},
			{
				run_id: "2",
				run_attempt: 1,
				origin: "stuck-pr",
				resume_state: "failed",
				resuming_since: null,
				card_message_id: "1.2",
			},
		]);
		const insertRetry = () =>
			run(
				"INSERT INTO decisions (request_id, repo, issue_number, run_id, run_attempt, reason, options, resume_label, asked_at) VALUES (?, 'omni-stove/agent', 43, '1', 2, '理由', '[]', 'implementation', 0)",
				requestId,
			);
		insertRetry();
		expect(insertRetry).toThrow(/UNIQUE/);
		expect(run("SELECT answers_comment_url FROM requests")).toEqual([
			{ answers_comment_url: null },
		]);
	});

	it("目的を待つ画像の依頼は、内容を待つ依頼として残り、用途と説明を持たなくてもよくなる", () => {
		migrateThreadSchema(run, BEFORE_IMAGE_DETAILS);
		const insert = (
			use: string | null,
			purpose: string | null,
			status: string,
		) =>
			run(
				"INSERT INTO image_requests (image_use, description, purpose, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'slack', 'U1', 0, 0)",
				use,
				use === null ? null : "a knight",
				purpose,
				status,
			);
		insert("character", null, "awaiting_purpose");
		insert("character", "standing", "failed");

		migrateThreadSchema(run);

		insert(null, null, "awaiting_details");
		expect(() => insert(null, null, "drawing")).toThrow(/CHECK/);
		insert("general", null, "drawing");
		expect(
			run("SELECT id, purpose, status FROM image_requests ORDER BY id"),
		).toEqual([
			{ id: 1, purpose: null, status: "awaiting_details" },
			{ id: 2, purpose: "standing", status: "failed" },
			{ id: 3, purpose: null, status: "awaiting_details" },
			{ id: 4, purpose: null, status: "drawing" },
		]);
	});

	it("言語を持つ前の版で依頼かやり取りのあるスレッドは日本語になり、空のスレッドは言語が決まっていないまま", () => {
		const locales = (target: SqlRun) =>
			target("SELECT locale FROM thread_locale");
		const withRequest = run;
		migrateThreadSchema(withRequest, BEFORE_THREAD_LOCALE);
		withRequest(
			"INSERT INTO requests (repo, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 'planning', 'slack', 'U1', 0, 0)",
		);
		const withExchange = runner(new DatabaseSync(":memory:"));
		migrateThreadSchema(withExchange, BEFORE_THREAD_LOCALE);
		withExchange(
			"INSERT INTO exchanges (role, platform, user_id, text, at) VALUES ('user', 'slack', 'U1', 'hello', 0)",
		);
		const empty = runner(new DatabaseSync(":memory:"));
		migrateThreadSchema(empty, BEFORE_THREAD_LOCALE);

		for (const target of [withRequest, withExchange, empty]) {
			expect(migrateThreadSchema(target)).toBe(BEFORE_THREAD_LOCALE);
		}

		expect(locales(withRequest)).toEqual([{ locale: "ja" }]);
		expect(locales(withExchange)).toEqual([{ locale: "ja" }]);
		expect(locales(empty)).toEqual([]);
		expect(() =>
			empty("INSERT INTO thread_locale (id, locale) VALUES (1, 'fr')"),
		).toThrow(/CHECK/);
		empty("INSERT INTO thread_locale (id, locale) VALUES (1, 'en')");
		expect(() =>
			empty("INSERT INTO thread_locale (id, locale) VALUES (2, 'ja')"),
		).toThrow(/CHECK/);
	});

	it("リマインダーと日程調整の表を持つ前の版は、依頼を残したまま2表を足した版に上がる", () => {
		migrateThreadSchema(run, BEFORE_NOTICES);
		run(
			"INSERT INTO requests (repo, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 'planning', 'slack', 'U1', 0, 0)",
		);
		expect(() => run("SELECT * FROM notices")).toThrow();
		expect(() => run("SELECT * FROM meeting_proposals")).toThrow();

		expect(migrateThreadSchema(run)).toBe(BEFORE_NOTICES);

		expect(run("SELECT status FROM requests")).toEqual([
			{ status: "planning" },
		]);
		expect(run("SELECT * FROM notices")).toEqual([]);
		expect(run("SELECT * FROM meeting_proposals")).toEqual([]);
		expect(run("SELECT version FROM thread_schema_version")).toEqual([
			{ version: THREAD_SCHEMA_VERSION },
		]);
	});

	it("議事録と Meet の列を持つ前の版は、日程調整を残したまま議事録を頼んでいない扱いで上がる", () => {
		migrateThreadSchema(run, BEFORE_MEETING_LINKS);
		run(
			"INSERT INTO meeting_proposals (requested_by_platform, requested_by_user_id, title, duration_minutes, attendees, candidates, status, created_at, updated_at) VALUES ('slack', 'U1', '定例', 30, '[]', '[]', 'proposed', 0, 0)",
		);

		expect(migrateThreadSchema(run)).toBe(BEFORE_MEETING_LINKS);

		expect(
			run(
				"SELECT title, minutes_doc, minutes_url, meet_url FROM meeting_proposals",
			),
		).toEqual([
			{ title: "定例", minutes_doc: 0, minutes_url: null, meet_url: null },
		]);
	});

	it("起票だけの状態を持つ前の版の依頼は、状態も質問も判断も保ったまま上がり、held も持てるようになる", () => {
		migrateThreadSchema(run, BEFORE_HELD_REQUESTS);
		const insertRequest = (status: string) =>
			run(
				"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at, card_message_id) VALUES ('omni-stove/agent', 42, ?, 'slack', 'U1', 0, 5, '1700000000.000200') RETURNING *",
				status,
			)[0];
		const before = ["planning", "waiting", "filed", "cancelled"].map(
			insertRequest,
		);
		expect(() => insertRequest("held")).toThrow(/CHECK/);
		const [waiting, filed] = [before[1]?.id ?? null, before[2]?.id ?? null];
		run(
			"INSERT INTO questions (request_id, question_id, question, options, recommended, asked_at) VALUES (?, 'screen', '既存の画面は？', ?, 'replace', 0)",
			waiting,
			options,
		);
		run(
			"INSERT INTO decisions (request_id, repo, issue_number, run_id, reason, options, resume_label, asked_at) VALUES (?, 'omni-stove/agent', 43, '1', '理由', '[]', 'implementation', 0)",
			filed,
		);

		expect(migrateThreadSchema(run, BEFORE_DROPPED_HELD)).toBe(
			BEFORE_HELD_REQUESTS,
		);

		expect(run("SELECT * FROM requests ORDER BY id")).toEqual(before);
		expect(run("SELECT request_id FROM questions")).toEqual([
			{ request_id: waiting },
		]);
		expect(run("SELECT request_id FROM decisions")).toEqual([
			{ request_id: filed },
		]);
		expect(insertRequest("held")).toMatchObject({ status: "held" });
		expect(() => insertRequest("done")).toThrow(/CHECK/);
	});

	it("起票だけの状態を持つ版の held の依頼は取り消しになり、ほかの依頼と質問と判断はそのまま上がり、held はもう持てない", () => {
		migrateThreadSchema(run, BEFORE_DROPPED_HELD);
		const insertRequest = (status: string) =>
			run(
				"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at, card_message_id) VALUES ('omni-stove/agent', 42, ?, 'slack', 'U1', 0, 5, '1700000000.000200') RETURNING *",
				status,
			)[0];
		const before = ["held", "planning", "waiting", "filed", "cancelled"].map(
			insertRequest,
		);
		const [waiting, filed] = [before[2]?.id ?? null, before[3]?.id ?? null];
		run(
			"INSERT INTO questions (request_id, question_id, question, options, recommended, asked_at) VALUES (?, 'screen', '既存の画面は？', ?, 'replace', 0)",
			waiting,
			options,
		);
		run(
			"INSERT INTO decisions (request_id, repo, issue_number, run_id, reason, options, resume_label, asked_at) VALUES (?, 'omni-stove/agent', 43, '1', '理由', '[]', 'implementation', 0)",
			filed,
		);

		expect(migrateThreadSchema(run, BEFORE_CALENDAR_CHANGES)).toBe(
			BEFORE_DROPPED_HELD,
		);

		expect(run("SELECT * FROM requests ORDER BY id")).toEqual([
			{ ...before[0], status: "cancelled" },
			...before.slice(1),
		]);
		expect(run("SELECT request_id FROM questions")).toEqual([
			{ request_id: waiting },
		]);
		expect(run("SELECT request_id FROM decisions")).toEqual([
			{ request_id: filed },
		]);
		expect(() => insertRequest("held")).toThrow(/CHECK/);
		expect(insertRequest("planning")).toMatchObject({ status: "planning" });
	});

	it("相手を持つ前の版のリマインダーは、頼んだ本人を相手として残る", () => {
		migrateThreadSchema(run, BEFORE_NOTICE_RECIPIENTS);
		run(
			"INSERT INTO notices (created_by_platform, created_by_user_id, text, destination, once_at, next_at, created_at) VALUES ('slack', 'U1', '経費を出す', 'thread', 1000, 1000, 0)",
		);

		expect(migrateThreadSchema(run)).toBe(BEFORE_NOTICE_RECIPIENTS);

		const [row] = run("SELECT recipients FROM notices");
		expect(JSON.parse(String(row?.recipients))).toEqual([
			{ platform: "slack", userId: "U1" },
		]);
	});

	it("予定の変更と送る中身を持つ前の版のリマインダーは、文面を送るものとして残り、予定の変更の表が足される", () => {
		migrateThreadSchema(run, BEFORE_CALENDAR_CHANGES);
		run(
			"INSERT INTO notices (created_by_platform, created_by_user_id, text, destination, once_at, next_at, created_at) VALUES ('slack', 'U1', '経費を出す', 'thread', 1000, 1000, 0)",
		);
		expect(() => run("SELECT * FROM calendar_changes")).toThrow();

		expect(migrateThreadSchema(run)).toBe(BEFORE_CALENDAR_CHANGES);

		expect(run("SELECT text, content FROM notices")).toEqual([
			{ text: "経費を出す", content: "text" },
		]);
		expect(run("SELECT * FROM calendar_changes")).toEqual([]);
	});

	it("プロンプトの実行と調べものを持つ前の版のリマインダーは、中身と予定を保ち、祝日も送るものとして残る", () => {
		migrateThreadSchema(run, BEFORE_PROMPT_NOTICES);
		const insert = (content: string) =>
			run(
				"INSERT INTO notices (created_by_platform, created_by_user_id, text, content, destination, rule, next_at, schedule_id, created_at) VALUES ('slack', 'U1', '経費を出す', ?, 'thread', '0 9 * * 1-5', 1000, 's1', 0)",
				content,
			);
		insert("text");
		insert("agenda");
		expect(() => insert("prompt")).toThrow(/CHECK/);
		expect(() => run("SELECT * FROM research_requests")).toThrow();

		expect(migrateThreadSchema(run)).toBe(BEFORE_PROMPT_NOTICES);

		expect(
			run(
				"SELECT id, text, content, rule, next_at, schedule_id, skip_holidays, last_result, last_run_at, unposted_results FROM notices ORDER BY id",
			),
		).toEqual(
			["text", "agenda"].map((content, index) => ({
				id: index + 1,
				text: "経費を出す",
				content,
				rule: "0 9 * * 1-5",
				next_at: 1000,
				schedule_id: "s1",
				skip_holidays: 0,
				last_result: null,
				last_run_at: null,
				unposted_results: "[]",
			})),
		);
		insert("prompt");
		expect(run("SELECT * FROM research_requests")).toEqual([]);
		expect(run("SELECT * FROM research_questions")).toEqual([]);
	});

	it("週報の下書きと準備メモを持つ前の版のリマインダーは、中身と予定を保ち、準備メモなし・読むチャンネルなしで残る", () => {
		migrateThreadSchema(run, BEFORE_WEEKLY_REPORTS);
		const insert = (content: string) =>
			run(
				"INSERT INTO notices (created_by_platform, created_by_user_id, text, content, destination, rule, next_at, schedule_id, created_at) VALUES ('slack', 'U1', '経費を出す', ?, 'thread', '0 9 * * 1-5', 1000, 's1', 0)",
				content,
			);
		for (const content of ["text", "agenda", "prompt"]) {
			insert(content);
		}
		expect(() => insert("weekly_report")).toThrow(/CHECK/);
		expect(() => run("SELECT * FROM meeting_prep_notes")).toThrow();

		expect(migrateThreadSchema(run)).toBe(BEFORE_WEEKLY_REPORTS);

		expect(
			run(
				"SELECT id, content, rule, next_at, schedule_id, time_zone, channels, meeting_prep FROM notices ORDER BY id",
			),
		).toEqual(
			["text", "agenda", "prompt"].map((content, index) => ({
				id: index + 1,
				content,
				rule: "0 9 * * 1-5",
				next_at: 1000,
				schedule_id: "s1",
				time_zone: "Asia/Tokyo",
				channels: "[]",
				meeting_prep: 0,
			})),
		);
		insert("weekly_report");
		expect(run("SELECT * FROM meeting_prep_notes")).toEqual([]);
	});

	it("このコードより新しい版のデータベースは拒む", () => {
		migrateThreadSchema(run);
		const newer = THREAD_SCHEMA_VERSION + 1;
		run("UPDATE thread_schema_version SET version = ?", newer);
		expect(() => migrateThreadSchema(run)).toThrow(/newer/);
	});
});

describe("スレッドのスキーマ", () => {
	function insertRequest(status: string): SqlValue {
		const [row] = run(
			"INSERT INTO requests (repo, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', ?, 'slack', 'U1', 0, 0) RETURNING id",
			status,
		);
		return row?.id ?? null;
	}

	function insertQuestion(requestId: SqlValue, answer: Answer = {}) {
		return run(
			"INSERT INTO questions (request_id, question_id, question, options, recommended, answer_option, answer_text, answered_by_platform, answered_by_user_id, delegated, asked_at, answered_at) VALUES (?, 'screen', '既存の画面は？', ?, 'replace', ?, ?, ?, ?, ?, 0, ?)",
			requestId,
			options,
			answer.option ?? null,
			answer.text ?? null,
			answer.by?.[0] ?? null,
			answer.by?.[1] ?? null,
			answer.delegated ?? 0,
			answer.at ?? null,
		);
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	const statuses = ["planning", "waiting", "filed", "cancelled"];
	it.each(statuses)("依頼の状態 %s を持てる", (status) => {
		expect(insertRequest(status)).toEqual(expect.any(Number));
	});

	it.each(["done", "held"])("知らない状態 %s は拒む", (status) => {
		expect(() => insertRequest(status)).toThrow(/CHECK/);
	});

	it("未回答・選択肢・自由入力・任せたの回答を持てる", () => {
		const answers: Answer[] = [
			{},
			{ option: "keep", by: ["slack", "U2"], at: 1 },
			{ text: "設定から隠す", by: ["slack", "U2"], at: 1 },
			{ option: "replace", by: ["slack", "U2"], delegated: 1, at: 1 },
		];
		for (const answer of answers) {
			insertQuestion(insertRequest("waiting"), answer);
		}
		const unanswered = "SELECT 1 FROM questions WHERE answered_at IS NULL";
		expect(run(unanswered)).toHaveLength(1);
	});

	const u2: Answer["by"] = ["slack", "U2"];
	const invalid: [string, Answer][] = [
		["回答者のない回答", { option: "keep", at: 1 }],
		["回答時刻のない回答", { option: "keep", by: u2 }],
		["選択肢と自由入力の両方", { option: "keep", text: "x", by: u2, at: 1 }],
		["中身のない回答", { by: u2, at: 1 }],
		["推奨案でない「任せる」", { option: "keep", by: u2, delegated: 1, at: 1 }],
		["自由入力への「任せる」", { text: "x", by: u2, delegated: 1, at: 1 }],
		["未回答なのに任せた", { delegated: 1 }],
	];
	it.each(invalid)("%s は拒む", (_, answer) => {
		const requestId = insertRequest("waiting");
		expect(() => insertQuestion(requestId, answer)).toThrow(/CHECK/);
	});

	it("任せた回答を残したまま推奨案を置き換えられる", () => {
		const requestId = insertRequest("waiting");
		insertQuestion(requestId, {
			option: "replace",
			by: u2,
			delegated: 1,
			at: 1,
		});
		run(
			"UPDATE questions SET recommended = 'keep' WHERE request_id = ?",
			requestId,
		);
		expect(run("SELECT recommended FROM questions")).toEqual([
			{ recommended: "keep" },
		]);
	});

	it("同じ依頼に同じ質問 ID を重ねない", () => {
		const requestId = insertRequest("waiting");
		insertQuestion(requestId);
		expect(() => insertQuestion(requestId)).toThrow(/UNIQUE/);
	});

	it("存在しない依頼の質問は拒み、依頼を消すと質問も消える", () => {
		expect(() => insertQuestion(999)).toThrow(/FOREIGN KEY/);
		const requestId = insertRequest("waiting");
		insertQuestion(requestId);
		run("DELETE FROM requests WHERE id = ?", requestId);
		expect(run("SELECT request_id FROM questions")).toEqual([]);
	});

	it("options は JSON の配列に限る", () => {
		const requestId = insertRequest("waiting");
		const objectOptions = () =>
			run(
				"INSERT INTO questions (request_id, question_id, question, options, recommended, asked_at) VALUES (?, 'q', 'q', '{}', 'a', 0)",
				requestId,
			);
		expect(objectOptions).toThrow(/CHECK/);
	});

	it("質問の送ったリマインダーの回数は0から数える", () => {
		insertQuestion(insertRequest("waiting"));
		run("UPDATE questions SET reminders_sent = reminders_sent + 1");
		expect(run("SELECT reminders_sent FROM questions")).toEqual([
			{ reminders_sent: 1 },
		]);
		const negative = () => run("UPDATE questions SET reminders_sent = -1");
		expect(negative).toThrow(/CHECK/);
	});
});

describe("decisions", () => {
	interface Decision {
		runId?: string;
		pr?: number | null;
		recommended?: string | null;
		chosen?: string;
		text?: string;
		by?: [platform: string, userId: string];
		delegated?: 0 | 1;
		at?: number;
		options?: string;
	}

	let requestId: SqlValue;

	beforeEach(() => {
		migrateThreadSchema(run);
		const [row] = run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 3, 'filed', 'slack', 'U1', 0, 0) RETURNING id",
		);
		requestId = row?.id ?? null;
	});

	function insert(decision: Decision = {}, request: SqlValue = requestId) {
		return run(
			"INSERT INTO decisions (request_id, repo, issue_number, pr_number, run_id, reason, options, recommended, resume_label, chosen, custom_text, decided_by_platform, decided_by_user_id, delegated, asked_at, decided_at) VALUES (?, 'omni-stove/agent', 4, ?, ?, '既存の画面をどうするか', ?, ?, 'implementation', ?, ?, ?, ?, ?, 0, ?)",
			request,
			decision.pr === undefined ? 7 : decision.pr,
			decision.runId ?? "10",
			decision.options ?? options,
			decision.recommended === undefined ? "replace" : decision.recommended,
			decision.chosen ?? null,
			decision.text ?? null,
			decision.by?.[0] ?? null,
			decision.by?.[1] ?? null,
			decision.delegated ?? 0,
			decision.at ?? null,
		);
	}

	const u2: Decision["by"] = ["slack", "U2"];

	it.each<[string, Decision]>([
		["未回答", {}],
		["PR の無い Issue への問い", { pr: null }],
		["推奨の無い問い", { recommended: null }],
		["選んだ回答", { chosen: "keep", by: u2, at: 1 }],
		["自由入力の回答", { text: "設定から隠す", by: u2, at: 1 }],
		["任せた回答", { chosen: "replace", by: u2, delegated: 1, at: 1 }],
	])("%s を持てる", (_, decision) => {
		insert(decision);
		const [row] = run("SELECT reminders_sent, card_message_id FROM decisions");
		expect(row).toEqual({ reminders_sent: 0, card_message_id: null });
	});

	it.each<[string, Decision]>([
		["回答者のない回答", { chosen: "keep", at: 1 }],
		["回答時刻のない回答", { chosen: "keep", by: u2 }],
		["選択肢と自由入力の両方", { chosen: "keep", text: "x", by: u2, at: 1 }],
		["中身のない回答", { by: u2, at: 1 }],
		["推奨案でない「任せる」", { chosen: "keep", by: u2, delegated: 1, at: 1 }],
		[
			"推奨の無い問いへの「任せる」",
			{ recommended: null, chosen: "keep", by: u2, delegated: 1, at: 1 },
		],
		["自由入力への「任せる」", { text: "x", by: u2, delegated: 1, at: 1 }],
		["未回答なのに任せた", { delegated: 1 }],
		["配列でない options", { options: "{}" }],
		["空の run ID", { runId: "" }],
	])("%s は拒む", (_, decision) => {
		expect(() => insert(decision)).toThrow(/CHECK/);
	});

	it("同じ run の問いを重ねない", () => {
		insert();
		expect(() => insert({ pr: 8 })).toThrow(/UNIQUE/);
	});

	it("存在しない依頼の問いは拒み、依頼を消すと問いも消える", () => {
		expect(() => insert({}, 999)).toThrow(/FOREIGN KEY/);
		insert();
		run("DELETE FROM requests WHERE id = ?", requestId);
		expect(run("SELECT id FROM decisions")).toEqual([]);
	});

	it("再開の状態は pending から始まり、決まった問いだけが先へ進める", () => {
		insert();
		insert({ runId: "11", chosen: "keep", by: u2, at: 1 });
		expect(run("SELECT resume_state, comment_url FROM decisions")).toEqual([
			{ resume_state: "pending", comment_url: null },
			{ resume_state: "pending", comment_url: null },
		]);
		const resuming = (runId: string) =>
			run(
				"UPDATE decisions SET resume_state = 'resuming', comment_url = 'https://github.com/x/y/pull/7#c' WHERE run_id = ?",
				runId,
			);
		expect(() => resuming("10")).toThrow(/CHECK/);
		resuming("11");
		expect(() =>
			run("UPDATE decisions SET resume_state = 'done' WHERE run_id = '11'"),
		).toThrow(/CHECK/);
		expect(() =>
			run("UPDATE decisions SET comment_url = '' WHERE run_id = '11'"),
		).toThrow(/CHECK/);
	});

	it("未回答の問いだけを引ける", () => {
		insert();
		insert({ runId: "11", chosen: "keep", by: u2, at: 1 });
		const rows = run(
			"SELECT run_id FROM decisions WHERE request_id = ? AND decided_at IS NULL",
			requestId,
		);
		expect(rows).toEqual([{ run_id: "10" }]);
	});

	it("問いの出どころは issue-worker から始まり、issue-worker か ci-gate に限る", () => {
		insert();
		expect(run("SELECT origin FROM decisions")).toEqual([
			{ origin: "issue-worker" },
		]);
		run("UPDATE decisions SET origin = 'ci-gate'");
		const unknown = () => run("UPDATE decisions SET origin = 'planner'");
		expect(unknown).toThrow(/CHECK/);
	});
});

describe("worker_labels", () => {
	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(row: {
		repo?: string;
		issue?: number;
		label?: string;
		runId?: string;
	}) {
		return run(
			"INSERT INTO worker_labels (repo, issue_number, label, run_id, noted_at) VALUES (?, ?, ?, ?, 0)",
			row.repo ?? "omni-stove/agent",
			row.issue ?? 4,
			row.label ?? "implementation",
			row.runId ?? "10",
		);
	}

	it("Issue ごとに1つのラベルを持つ", () => {
		insert({});
		expect(() => insert({ label: "bug", runId: "11" })).toThrow(/UNIQUE/);
		insert({ issue: 5 });
		expect(run("SELECT issue_number FROM worker_labels")).toHaveLength(2);
	});

	it.each([
		["空のラベル", { label: "" }],
		["数字でない run ID", { runId: "10a" }],
		["空の run ID", { runId: "" }],
		["0 以下の Issue", { issue: 0 }],
		["owner/name でない repo", { repo: "agent" }],
	])("%s は拒む", (_, row) => {
		expect(() => insert(row)).toThrow(/CHECK/);
	});
});

describe("handovers", () => {
	interface Handover {
		repo?: string;
		manual?: number | null;
		status?: string;
		by?: [platform: string, userId: string];
		at?: number;
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(handover: Handover = {}) {
		return run(
			"INSERT INTO handovers (repo, parent_issue_number, manual_issue_number, status, offered_at, completed_by_platform, completed_by_user_id, completed_at) VALUES (?, 3, ?, ?, 0, ?, ?, ?)",
			handover.repo ?? "omni-stove/agent",
			handover.manual === undefined ? 12 : handover.manual,
			handover.status ?? "offered",
			handover.by?.[0] ?? null,
			handover.by?.[1] ?? null,
			handover.at ?? null,
		);
	}

	const u2: Handover["by"] = ["slack", "U2"];

	it.each<[string, Handover]>([
		["受け渡し待ち", {}],
		["manual の無い受け渡し", { manual: null }],
		["閉じている途中", { status: "closing", by: u2 }],
		["押されて完了", { status: "completed", by: u2, at: 1 }],
		["親が閉じて完了", { status: "completed", manual: null, at: 1 }],
	])("%s を持てる", (_, handover) => {
		insert(handover);
		expect(run("SELECT card_message_id FROM handovers")).toEqual([
			{ card_message_id: null },
		]);
	});

	it.each<[string, Handover]>([
		["押した人のいる受け渡し待ち", { by: u2 }],
		["押した人のいない途中", { status: "closing" }],
		["完了時刻のない完了", { status: "completed", by: u2 }],
		["完了時刻のある途中", { status: "closing", by: u2, at: 1 }],
		["親と同じ manual", { manual: 3 }],
		["知らない状態", { status: "done", at: 1 }],
	])("%s は拒む", (_, handover) => {
		expect(() => insert(handover)).toThrow(/CHECK/);
	});

	it("同じ親 Issue を repo の大文字小文字を問わず二度受け渡さない", () => {
		insert();
		expect(() => insert({ repo: "Omni-Stove/Agent" })).toThrow(/UNIQUE/);
	});
});

describe("run_reports", () => {
	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(
		outcome: string | null,
		attempt: number | null,
		repo = "omni-stove/agent",
	) {
		return run(
			"INSERT INTO run_reports (repo, run_id, outcome, run_attempt, reported_at) VALUES (?, '777', ?, ?, 0)",
			repo,
			outcome,
			attempt,
		);
	}

	it.each<[string, string | null, number | null]>([
		["attempt の分からない result", "pull_request", null],
		["何も出さなかった completed", null, 1],
		["completed の失敗", "failed", 2],
		["判断を求めた result", "decision", null],
	])("%s を持てる", (_, outcome, attempt) => {
		insert(outcome, attempt);
		expect(run("SELECT outcome, run_attempt FROM run_reports")).toEqual([
			{ outcome, run_attempt: attempt },
		]);
	});

	it.each<[string, string | null, number | null]>([
		["中身の無い行", null, null],
		["知らない outcome", "merged", 1],
		["0 の attempt", "failed", 0],
	])("%s は拒む", (_, outcome, attempt) => {
		expect(() => insert(outcome, attempt)).toThrow(/CHECK/);
	});

	it("同じ run を repo の大文字小文字を問わず重ねない", () => {
		insert("failed", 1);
		expect(() => insert("failed", 1, "Omni-Stove/Agent")).toThrow(/UNIQUE/);
	});
});

describe("merge_reports", () => {
	beforeEach(() => {
		migrateThreadSchema(run);
	});

	it("同じ PR の merge を重ねない", () => {
		const merge = (repo: string) =>
			run(
				"INSERT INTO merge_reports (repo, pr_number, reported_at) VALUES (?, 110, 0)",
				repo,
			);
		merge("omni-stove/agent");
		expect(() => merge("Omni-Stove/Agent")).toThrow(/UNIQUE/);
	});
});

describe("notices", () => {
	interface Notice {
		destination?: string;
		onceAt?: number | null;
		rule?: string | null;
		nextAt?: number | null;
		scheduleId?: string | null;
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(notice: Notice = {}) {
		return run(
			"INSERT INTO notices (created_by_platform, created_by_user_id, text, destination, once_at, rule, next_at, schedule_id, created_at) VALUES ('slack', 'U1', '経費を出す', ?, ?, ?, ?, ?, 0)",
			notice.destination ?? "thread",
			notice.onceAt === undefined ? 1000 : notice.onceAt,
			notice.rule ?? null,
			notice.nextAt === undefined ? 1000 : notice.nextAt,
			notice.scheduleId === undefined ? "s1" : notice.scheduleId,
		);
	}

	it.each<[string, Notice]>([
		["一度きりのスレッド宛て", {}],
		[
			"定期のチャンネル宛て",
			{ destination: "channel", onceAt: null, rule: "0 9 * * 1-5" },
		],
		["送り終えた一度きり", { nextAt: null, scheduleId: null }],
	])("%s を持てる", (_, notice) => {
		insert(notice);
		expect(run("SELECT cancelled_at FROM notices")).toEqual([
			{ cancelled_at: null },
		]);
	});

	it.each<[string, Notice]>([
		["時刻も規則も無い", { onceAt: null }],
		["時刻と規則の両方", { rule: "0 9 * * *" }],
		["知らない送り先", { destination: "dm" }],
		["次の時刻の無い予約", { nextAt: null }],
		["空の規則", { onceAt: null, rule: "" }],
	])("%s は拒む", (_, notice) => {
		expect(() => insert(notice)).toThrow(/CHECK/);
	});

	it.each(["{}", '"U1"'])("相手が JSON の配列でない %s は拒む", (value) => {
		insert();
		expect(() => run("UPDATE notices SET recipients = ?", value)).toThrow(
			/CHECK/,
		);
	});

	it("送る中身は文面か予定表かプロンプトか週報の下書きに限る", () => {
		insert();
		expect(run("SELECT content FROM notices")).toEqual([{ content: "text" }]);
		run("UPDATE notices SET content = 'agenda'");
		run("UPDATE notices SET content = 'prompt'");
		run("UPDATE notices SET content = 'weekly_report'");
		expect(() => run("UPDATE notices SET content = 'tasks'")).toThrow(/CHECK/);
	});

	it("読むチャンネルは無く、準備メモは付けないで始まる", () => {
		insert();
		expect(run("SELECT channels, meeting_prep FROM notices")).toEqual([
			{ channels: "[]", meeting_prep: 0 },
		]);
		run(
			"UPDATE notices SET channels = ?, meeting_prep = 1",
			JSON.stringify(["C0DEV"]),
		);
	});

	it.each<[string, string]>([
		["配列でない読むチャンネル", "UPDATE notices SET channels = '{}'"],
		["JSON でない読むチャンネル", "UPDATE notices SET channels = 'x'"],
		["0/1 でない準備メモ", "UPDATE notices SET meeting_prep = 2"],
	])("%s は拒む", (_, update) => {
		insert();
		expect(() => run(update)).toThrow(/CHECK/);
	});

	it("準備メモは持ち主と中身を持ち、空の中身は拒む", () => {
		insert();
		run(
			"INSERT INTO meeting_prep_notes (notice_id, owner_platform, owner_user_id, title, body, created_at) VALUES (1, 'slack', 'U1', '定例', '決定事項', 0)",
		);
		expect(
			run(
				"SELECT notice_id, owner_user_id, title, body FROM meeting_prep_notes",
			),
		).toEqual([
			{ notice_id: 1, owner_user_id: "U1", title: "定例", body: "決定事項" },
		]);
		expect(() =>
			run(
				"INSERT INTO meeting_prep_notes (notice_id, owner_platform, owner_user_id, title, body, created_at) VALUES (1, 'slack', 'U1', '定例', '', 0)",
			),
		).toThrow(/CHECK/);
	});

	it("祝日は送るものとして始まり、前回の結果も送り直しも持たない", () => {
		insert();
		expect(
			run(
				"SELECT skip_holidays, last_result, last_run_at, unposted_results FROM notices",
			),
		).toEqual([
			{
				skip_holidays: 0,
				last_result: null,
				last_run_at: null,
				unposted_results: "[]",
			},
		]);
		run(
			"UPDATE notices SET skip_holidays = 1, last_result = '新着なし', last_run_at = 5, unposted_results = ?",
			JSON.stringify(["新しい記事が 2 件"]),
		);
	});

	it.each<[string, string]>([
		["0/1 でない祝日の扱い", "UPDATE notices SET skip_holidays = 2"],
		["空の前回の結果", "UPDATE notices SET last_result = ''"],
		["配列でない送り直し", "UPDATE notices SET unposted_results = '{}'"],
		["JSON でない送り直し", "UPDATE notices SET unposted_results = 'x'"],
	])("%s は拒む", (_, update) => {
		insert();
		expect(() => run(update)).toThrow(/CHECK/);
	});
});

describe("research", () => {
	interface Research {
		status?: string;
		finishedAt?: number | null;
		topic?: string;
	}

	interface ResearchQuestion {
		position?: number;
		status?: string;
		answer?: string | null;
		sources?: string;
		error?: string | null;
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insertRequest(research: Research = {}): SqlValue {
		const [row] = run(
			"INSERT INTO research_requests (requested_by_platform, requested_by_user_id, topic, status, created_at, updated_at, finished_at) VALUES ('slack', 'U1', ?, ?, 0, 0, ?) RETURNING id",
			research.topic ?? "競合の料金",
			research.status ?? "running",
			research.finishedAt ?? null,
		);
		return row?.id ?? null;
	}

	function insertQuestion(
		requestId: SqlValue,
		question: ResearchQuestion = {},
	) {
		return run(
			"INSERT INTO research_questions (request_id, position, question, status, answer, sources, error, updated_at) VALUES (?, ?, 'A 社の月額は？', ?, ?, ?, ?, 0)",
			requestId,
			question.position ?? 0,
			question.status ?? "pending",
			question.answer ?? null,
			question.sources ?? "[]",
			question.error ?? null,
		);
	}

	it.each<[string, Research]>([
		["調べている途中", {}],
		["終わった", { status: "done", finishedAt: 5 }],
		["失敗した", { status: "failed", finishedAt: 5 }],
		["取り消した", { status: "cancelled", finishedAt: 5 }],
	])("依頼の %s を持てる", (_, research) => {
		expect(insertRequest(research)).toEqual(expect.any(Number));
	});

	it.each<[string, Research]>([
		["終わった時刻のある途中", { finishedAt: 5 }],
		["終わった時刻の無い完了", { status: "done" }],
		["知らない状態", { status: "queued" }],
		["空の題", { topic: "" }],
	])("依頼の %s は拒む", (_, research) => {
		expect(() => insertRequest(research)).toThrow(/CHECK/);
	});

	it.each<[string, ResearchQuestion]>([
		["まだの質問", {}],
		["調べている質問", { status: "running" }],
		[
			"答えと出典のある質問",
			{
				status: "answered",
				answer: "月 1,000 円",
				sources: JSON.stringify(["https://example.com/pricing"]),
			},
		],
		["失敗した質問", { status: "failed", error: "ページを読めなかった" }],
	])("%s を持てる", (_, question) => {
		insertQuestion(insertRequest(), question);
		expect(run("SELECT count(*) AS n FROM research_questions")).toEqual([
			{ n: 1 },
		]);
	});

	it.each<[string, ResearchQuestion]>([
		["答えの無い回答済み", { status: "answered" }],
		["答えのある途中", { status: "running", answer: "x" }],
		["空の答え", { status: "answered", answer: "" }],
		["配列でない出典", { sources: "{}" }],
		["失敗でないのに理由がある", { error: "x" }],
		["知らない状態", { status: "done" }],
		["負の順番", { position: -1 }],
	])("%s は拒む", (_, question) => {
		const requestId = insertRequest();
		expect(() => insertQuestion(requestId, question)).toThrow(/CHECK/);
	});

	it("同じ依頼の同じ順番を重ねず、依頼を消すと質問も消える", () => {
		const requestId = insertRequest();
		insertQuestion(requestId);
		expect(() => insertQuestion(requestId)).toThrow(/UNIQUE/);
		insertQuestion(requestId, { position: 1 });
		expect(() => insertQuestion(999)).toThrow(/FOREIGN KEY/);
		run("DELETE FROM research_requests WHERE id = ?", requestId);
		expect(run("SELECT * FROM research_questions")).toEqual([]);
	});
});

describe("calendar_changes", () => {
	interface Change {
		operation?: string;
		calendarId?: string;
		eventId?: string | null;
		changes?: string;
		status?: string;
		decidedAt?: number | null;
		cardMessageId?: string | null;
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(change: Change = {}) {
		return run(
			"INSERT INTO calendar_changes (created_by_platform, created_by_user_id, operation, calendar_id, event_id, changes, status, card_message_id, created_at, decided_at) VALUES ('slack', 'U1', ?, ?, ?, ?, ?, ?, 0, ?)",
			change.operation ?? "update",
			change.calendarId ?? "primary",
			change.eventId === undefined ? "evt1" : change.eventId,
			change.changes ?? JSON.stringify({ title: "定例" }),
			change.status ?? "pending",
			change.cardMessageId ?? null,
			change.decidedAt ?? null,
		);
	}

	it.each<[string, Change]>([
		["変更の提案中", {}],
		["まだ作っていない予定の作成", { operation: "create", eventId: null }],
		["作った予定の作成", { operation: "create", status: "done", decidedAt: 5 }],
		[
			"削除の取り消し",
			{ operation: "delete", status: "cancelled", decidedAt: 5 },
		],
		["出欠の失敗", { operation: "respond", status: "failed", decidedAt: 5 }],
		["カードのある提案", { cardMessageId: "1700000000.000100" }],
	])("%s を持てる", (_, change) => {
		insert(change);
		expect(run("SELECT count(*) AS n FROM calendar_changes")).toEqual([
			{ n: 1 },
		]);
	});

	it.each<[string, Change]>([
		["知らない操作", { operation: "move" }],
		["予定の無い変更", { eventId: null }],
		["空の予定 ID", { eventId: "" }],
		["空のカレンダー", { calendarId: "" }],
		["オブジェクトでない変更内容", { changes: "[]" }],
		["知らない状態", { status: "approved", decidedAt: 5 }],
		["決めた時刻のある提案中", { decidedAt: 5 }],
		["決めた時刻の無い完了", { status: "done" }],
		["空のカード", { cardMessageId: "" }],
	])("%s は拒む", (_, change) => {
		expect(() => insert(change)).toThrow(/CHECK/);
	});
});

describe("meeting_proposals", () => {
	interface Proposal {
		status?: string;
		eventId?: string | null;
		url?: string | null;
		duration?: number;
		attendees?: string;
	}

	beforeEach(() => {
		migrateThreadSchema(run);
	});

	function insert(proposal: Proposal = {}) {
		return run(
			"INSERT INTO meeting_proposals (requested_by_platform, requested_by_user_id, title, duration_minutes, attendees, candidates, status, calendar_event_id, calendar_url, created_at, updated_at) VALUES ('slack', 'U1', '定例', ?, ?, ?, ?, ?, ?, 0, 0)",
			proposal.duration ?? 30,
			proposal.attendees ??
				JSON.stringify([{ platform: "slack", userId: "U2" }]),
			JSON.stringify([{ start: 0, end: 1_800_000 }]),
			proposal.status ?? "proposed",
			proposal.eventId ?? null,
			proposal.url ?? null,
		);
	}

	it.each<[string, Proposal]>([
		["提案中", {}],
		[
			"予定を入れた",
			{
				status: "scheduled",
				eventId: "e1",
				url: "https://calendar.google.com/e1",
			},
		],
		["取り消した", { status: "cancelled" }],
	])("%s を持てる", (_, proposal) => {
		insert(proposal);
		expect(run("SELECT card_message_id FROM meeting_proposals")).toEqual([
			{ card_message_id: null },
		]);
	});

	it.each<[string, Proposal]>([
		["予定の無い scheduled", { status: "scheduled" }],
		["予定のある提案中", { eventId: "e1" }],
		["予定の無いリンク", { status: "cancelled", url: "https://example.com" }],
		["0 分", { duration: 0 }],
		["配列でない参加者", { attendees: "{}" }],
		["知らない状態", { status: "done" }],
	])("%s は拒む", (_, proposal) => {
		expect(() => insert(proposal)).toThrow(/CHECK/);
	});

	it.each<[string, string]>([
		["0/1 でない議事録の要否", "UPDATE meeting_proposals SET minutes_doc = 2"],
		["空の議事録のリンク", "UPDATE meeting_proposals SET minutes_url = ''"],
		["空の Meet のリンク", "UPDATE meeting_proposals SET meet_url = ''"],
	])("%s は拒む", (_, update) => {
		insert();
		expect(() => run(update)).toThrow(/CHECK/);
	});
});
