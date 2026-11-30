import { describe, expect, it } from "vitest";
import { ThreadStore } from "../questions/store";
import {
	alice,
	deskWithQuestions,
	insertRequest,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { DecisionRecord } from "../types";
import { messageLink } from "./link";
import {
	planReminders,
	type ReminderDecisions,
	Reminders,
	type ReminderTarget,
} from "./reminders";

const THREAD_ID = "slack:C0DEV:1700000000.000100";
const CARD_ID = "1700000000.000200";
const CARD_URL =
	"https://slack.com/archives/C0DEV/p1700000000000200?thread_ts=1700000000.000100&cid=C0DEV";

/** Decisions held in memory, with only what {@link Reminders} reads and writes. */
function fakeDecisions(records: DecisionRecord[]): ReminderDecisions {
	const byId = new Map(records.map((record) => [record.id, record]));
	return {
		find: (id) => byId.get(id) ?? null,
		open: () => [...byId.values()].filter((record) => record.answer === null),
		noteReminder(id) {
			const record = byId.get(id);
			if (record === undefined) {
				throw new Error(`no decision ${id}`);
			}
			const noted = { ...record, remindersSent: record.remindersSent + 1 };
			byId.set(id, noted);
			return noted;
		},
	};
}

function questionSetup() {
	const setup = deskWithQuestions();
	setup.store.rememberCard(setup.requestId, CARD_ID);
	const reminders = new Reminders({
		run: setup.run,
		store: setup.store,
		decisions: fakeDecisions([]),
		threadId: THREAD_ID,
	});
	const target: ReminderTarget = {
		kind: "questions",
		requestId: setup.requestId,
		cardMessageId: CARD_ID,
	};
	const posted: string[] = [];
	const post = async (markdown: string) => {
		posted.push(markdown);
	};
	return { ...setup, reminders, target, posted, post };
}

describe("Reminders: 質問カード", () => {
	it("回答待ちなら、依頼者にメンションして未回答の件数とカードのリンクを送り、回数を数える", async () => {
		const { reminders, target, posted, post, run } = questionSetup();
		const outcome = await reminders.remind(target, post);
		expect(outcome.kind).toBe("sent");
		expect(posted).toEqual([
			`<@U1> 未回答の質問が 2 件あります。[質問カード](${CARD_URL})のボタンか、このスレッドへの返信で答えてください`,
		]);
		expect(
			run("SELECT reminders_sent FROM questions ORDER BY position").map(
				(row) => row.reminders_sent,
			),
		).toEqual([1, 1]);
	});

	it("一部だけ答えてあれば、残りの件数を出す", async () => {
		const { desk, requestId, reminders, target, posted, post } =
			questionSetup();
		await desk.answer({
			requestId,
			choice: {
				questionId: "screen",
				answer: { kind: "option", optionId: "keep" },
			},
			user: alice,
		});
		await reminders.remind(target, post);
		expect(posted[0]).toContain("未回答の質問が 1 件あります");
	});

	it("回答した後に起きた予約は何も送らない", async () => {
		const { desk, requestId, reminders, target, posted, post } =
			questionSetup();
		const outcome = await desk.answer({
			requestId,
			choice: { rest: "delegated" },
			user: alice,
		});
		expect(outcome.kind).toBe("replanned");
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "answered",
		});
		expect(posted).toEqual([]);
	});

	it("2回送った後に起きた予約は何も送らない", async () => {
		const { reminders, target, posted, post } = questionSetup();
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "exhausted",
		});
		expect(posted).toHaveLength(2);
	});

	it("計画し直しで足された質問は、前のカードで2回送った質問があっても送る", async () => {
		const { reminders, target, post, run, requestId, store } = questionSetup();
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		store.record(requestId, [
			{
				id: "screen",
				question: "既存の通知設定画面はどうしますか？",
				options: [{ id: "keep", label: "並べて残す", description: "" }],
				recommended: "keep",
			},
			{
				id: "digest",
				question: "まとめて送りますか？",
				options: [{ id: "daily", label: "日に1回", description: "" }],
				recommended: "daily",
			},
		]);
		store.rememberCard(requestId, "1700000000.000300");
		const next: ReminderTarget = {
			...target,
			cardMessageId: "1700000000.000300",
		};
		const posted: string[] = [];
		await reminders.remind(next, async (markdown) => {
			posted.push(markdown);
		});
		expect(posted[0]).toContain("未回答の質問が 2 件あります");
		expect(
			run(
				"SELECT question_id, reminders_sent FROM questions ORDER BY position",
			),
		).toEqual([
			{ question_id: "screen", reminders_sent: 2 },
			{ question_id: "digest", reminders_sent: 1 },
		]);
	});

	it("カードが新しいものに置き換わっていれば、前のカードの予約は何も送らない", async () => {
		const { reminders, target, posted, post, store, requestId } =
			questionSetup();
		store.rememberCard(requestId, "1700000000.000300");
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "stale",
		});
		expect(posted).toEqual([]);
	});

	it("依頼が取り消されていれば何も送らない", async () => {
		const { reminders, target, posted, post, store, requestId } =
			questionSetup();
		store.transition(requestId, "waiting", "cancelled");
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "answered",
		});
		expect(posted).toEqual([]);
	});

	it("送るのに失敗したら数えず、次の予約で送り直せる", async () => {
		const { reminders, target, run } = questionSetup();
		await expect(
			reminders.remind(target, async () => {
				throw new Error("slack is down");
			}),
		).rejects.toThrow("slack is down");
		expect(
			run("SELECT reminders_sent FROM questions").map(
				(row) => row.reminders_sent,
			),
		).toEqual([0, 0]);
	});
});

function decision(overrides: Partial<DecisionRecord> = {}): DecisionRecord {
	return {
		id: 7,
		requestId: 1,
		repo: "omni-stove/agent",
		issueNumber: 43,
		prNumber: 51,
		runId: "123",
		origin: "issue-worker",
		reason: "既存の API を壊すかどうか",
		options: [{ id: "keep", label: "残す", description: "" }],
		recommended: "keep",
		resumeLabel: "agent-implement",
		askedAt: 0,
		cardMessageId: CARD_ID,
		remindersSent: 0,
		answer: null,
		resume: "pending",
		commentUrl: null,
		...overrides,
	};
}

function decisionSetup(records: DecisionRecord[]) {
	const run = threadDatabase();
	const requestId = insertRequest(run, "filed");
	const decisions = fakeDecisions(
		records.map((record) => ({ ...record, requestId })),
	);
	const reminders = new Reminders({
		run,
		store: new ThreadStore(run),
		decisions,
		threadId: THREAD_ID,
	});
	const posted: string[] = [];
	const post = async (markdown: string) => {
		posted.push(markdown);
	};
	return { reminders, decisions, posted, post };
}

describe("Reminders: needs_decision のカード", () => {
	const target: ReminderTarget = { kind: "decision", decisionId: 7 };

	it("未回答なら、依頼者にメンションして未回答の判断の件数とカードのリンクを送り、回数を数える", async () => {
		const { reminders, decisions, posted, post } = decisionSetup([
			decision(),
			decision({ id: 8, runId: "124" }),
		]);
		expect((await reminders.remind(target, post)).kind).toBe("sent");
		expect(posted).toEqual([
			`<@U1> omni-stove/agent#51 の作業が判断を待って止まっています（未回答の判断 2 件）。[判断のカード](${CARD_URL})で選んでください`,
		]);
		expect(decisions.find(7)?.remindersSent).toBe(1);
		expect(decisions.find(8)?.remindersSent).toBe(0);
	});

	it("PR が無ければ Issue を示す", async () => {
		const { reminders, posted, post } = decisionSetup([
			decision({ prNumber: null }),
		]);
		await reminders.remind(target, post);
		expect(posted[0]).toContain("omni-stove/agent#43 の作業");
	});

	it("回答済みなら何も送らない", async () => {
		const { reminders, posted, post } = decisionSetup([
			decision({
				answer: {
					optionId: "keep",
					text: null,
					decidedBy: alice,
					delegated: false,
					decidedAt: 1,
				},
			}),
		]);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "answered",
		});
		expect(posted).toEqual([]);
	});

	it("2回送り済みなら何も送らない", async () => {
		const { reminders, posted, post } = decisionSetup([
			decision({ remindersSent: 2 }),
		]);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "exhausted",
		});
		expect(posted).toEqual([]);
	});

	it("カードがまだ出ていなければ、リンクが作れないので送らない", async () => {
		const { reminders, posted, post } = decisionSetup([
			decision({ cardMessageId: null }),
		]);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "unlinkable",
		});
		expect(posted).toEqual([]);
	});

	it("無い判断の予約は何も送らない", async () => {
		const { reminders, posted, post } = decisionSetup([]);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "stale",
		});
		expect(posted).toEqual([]);
	});
});

describe("planReminders", () => {
	it("カードを出した時刻から2回分の予約を、同じ対象で返す", () => {
		const target: ReminderTarget = { kind: "decision", decisionId: 7 };
		const plan = planReminders(target, Date.parse("2026-11-27T17:30+09:00"));
		expect(plan).toEqual([
			{ at: new Date("2026-11-30T09:00+09:00"), target },
			{ at: new Date("2026-11-30T17:30+09:00"), target },
		]);
	});
});

describe("messageLink", () => {
	it("Slack のスレッド内のメッセージへのリンクを作る", () => {
		expect(messageLink(THREAD_ID, CARD_ID)).toBe(CARD_URL);
	});

	it("知らないプラットフォームのスレッドには作らない", () => {
		expect(messageLink("teams:C1:1", CARD_ID)).toBe(null);
	});
});
