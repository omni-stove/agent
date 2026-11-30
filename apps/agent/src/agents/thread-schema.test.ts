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

describe("migrateThreadSchema", () => {
	it("空のデータベースを最新の版にし、2回目は何もしない", () => {
		expect(migrateThreadSchema(run)).toBe(0);
		expect(migrateThreadSchema(run)).toBe(THREAD_SCHEMA_VERSION);
		const rows = run("SELECT version FROM thread_schema_version");
		expect(rows).toEqual([{ version: THREAD_SCHEMA_VERSION }]);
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

	it("知らない状態は拒む", () => {
		expect(() => insertRequest("done")).toThrow(/CHECK/);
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
});
