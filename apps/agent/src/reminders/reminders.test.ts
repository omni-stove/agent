import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { MAX_SEND_RETRIES } from "../notices/retry";
import { ThreadStore } from "../questions/store";
import {
	alice,
	bob,
	deskWithQuestions,
	insertRequest,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { DecisionRecord } from "../types";
import { messageLink } from "./link";
import {
	planReminders,
	postponedReminder,
	type ReminderCard,
	type ReminderDecisions,
	Reminders,
	type ReminderTarget,
} from "./reminders";

afterEach(() => {
	vi.restoreAllMocks();
});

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

/**
 * `events` holds the request events the reminders recorded, without the desk's `question_asked`. The reminders
 * are written in `locale`.
 */
async function questionSetup(locale: Locale = "ja") {
	const setup = await deskWithQuestions();
	setup.store.rememberCard(setup.requestId, CARD_ID);
	const metrics = fakeMetrics();
	const reminders = new Reminders({
		run: setup.run,
		store: setup.store,
		decisions: fakeDecisions([]),
		threadId: THREAD_ID,
		events: metrics.eventLog,
		locale: () => locale,
	});
	const target: ReminderCard = {
		kind: "questions",
		requestId: setup.requestId,
		cardMessageId: CARD_ID,
	};
	const posted: string[] = [];
	const post = async (markdown: string) => {
		posted.push(markdown);
	};
	return {
		...setup,
		metrics,
		events: metrics.events,
		reminders,
		target,
		posted,
		post,
	};
}

describe("Reminders: 質問カード", () => {
	it("回答待ちなら、依頼者にメンションして未回答の件数とカードのリンクを送り、回数を数える", async () => {
		const { reminders, target, posted, post, run, events } =
			await questionSetup();
		const outcome = await reminders.remind(target, post);
		expect(outcome.kind).toBe("sent");
		expect(posted).toEqual([
			`<@U1> 未回答の質問 2 件: [質問カード](${CARD_URL})`,
		]);
		expect(
			run("SELECT reminders_sent FROM questions ORDER BY position").map(
				(row) => row.reminders_sent,
			),
		).toEqual([1, 1]);
		expect(events).toEqual([
			{
				threadId: THREAD_ID,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "reminder_sent",
				detail: { card: "questions", questions: 2 },
			},
		]);
	});

	it("送らなかった予約は reminder_sent を記録しない", async () => {
		const { reminders, target, post, events } = await questionSetup();
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		expect(events.map((event) => event.kind)).toEqual([
			"reminder_sent",
			"reminder_sent",
		]);
	});

	it("記録に失敗しても送ったリマインダーは数える", async () => {
		const { reminders, target, posted, post, run, metrics } =
			await questionSetup();
		metrics.failing = true;
		expect((await reminders.remind(target, post)).kind).toBe("sent");
		expect(posted).toHaveLength(1);
		expect(
			run("SELECT reminders_sent FROM questions").map(
				(row) => row.reminders_sent,
			),
		).toEqual([1, 1]);
	});

	it("一部だけ答えてあれば、残りの件数を出す", async () => {
		const { desk, requestId, reminders, target, posted, post } =
			await questionSetup();
		await desk.answer({
			requestId,
			choice: {
				questionId: "screen",
				answer: { kind: "option", optionId: "keep" },
			},
			user: alice,
		});
		await reminders.remind(target, post);
		expect(posted[0]).toContain("未回答の質問 1 件");
	});

	it("回答した後に起きた予約は何も送らない", async () => {
		const { desk, requestId, reminders, target, posted, post } =
			await questionSetup();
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
		const { reminders, target, posted, post } = await questionSetup();
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "exhausted",
		});
		expect(posted).toHaveLength(2);
	});

	it("計画し直しで足された質問は、前のカードで2回送った質問があっても送る", async () => {
		const { reminders, target, post, run, requestId, store } =
			await questionSetup();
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
		expect(posted[0]).toContain("未回答の質問 2 件");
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
			await questionSetup();
		store.rememberCard(requestId, "1700000000.000300");
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "stale",
		});
		expect(posted).toEqual([]);
	});

	it("依頼が取り消されていれば何も送らない", async () => {
		const { reminders, target, posted, post, store, requestId } =
			await questionSetup();
		store.transition(requestId, "waiting", "cancelled");
		expect(await reminders.remind(target, post)).toEqual({
			kind: "skipped",
			reason: "answered",
		});
		expect(posted).toEqual([]);
	});

	it("送るのに失敗したら数えず、次の予約で送り直せる", async () => {
		const { reminders, target, run, events } = await questionSetup();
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
		expect(events).toEqual([]);
	});

	it("schedule があれば、送れなかったものを間隔を広げて送り直しに予約し、使い切ったらあきらめる", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const setup = await questionSetup();
		const now = 1_800_000_000_000;
		const scheduled: { at: number; target: ReminderTarget }[] = [];
		const reminders = new Reminders({
			run: setup.run,
			store: setup.store,
			decisions: fakeDecisions([]),
			threadId: THREAD_ID,
			events: setup.metrics.eventLog,
			schedule: async (at, target) => {
				scheduled.push({ at: at.getTime(), target });
			},
			now: () => now,
			locale: () => "ja",
		});
		const failing = async () => {
			throw new Error("slack is down");
		};

		expect(await reminders.remind(setup.target, failing)).toEqual({
			kind: "retrying",
			until: now + 5 * 60 * 1000,
		});
		const [retry] = scheduled;
		if (retry === undefined) {
			throw new Error("no retry was scheduled");
		}
		expect(retry.target).toEqual({ ...setup.target, attempt: 1 });
		expect(await reminders.remind(retry.target, failing)).toEqual({
			kind: "retrying",
			until: now + 10 * 60 * 1000,
		});
		expect(scheduled[1]?.target).toEqual({ ...setup.target, attempt: 2 });

		expect(
			await reminders.remind(
				{ ...setup.target, attempt: MAX_SEND_RETRIES },
				failing,
			),
		).toEqual({ kind: "skipped", reason: "undeliverable" });
		expect(scheduled).toHaveLength(2);

		expect((await reminders.remind(retry.target, setup.post)).kind).toBe(
			"sent",
		);
		expect(setup.posted).toHaveLength(1);
		expect(
			setup
				.run("SELECT reminders_sent FROM questions")
				.map((row) => row.reminders_sent),
		).toEqual([1, 1]);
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

function decisionSetup(records: DecisionRecord[], locale: Locale = "ja") {
	const run = threadDatabase();
	const requestId = insertRequest(run, "filed");
	const decisions = fakeDecisions(
		records.map((record) => ({ ...record, requestId })),
	);
	const metrics = fakeMetrics();
	const reminders = new Reminders({
		run,
		store: new ThreadStore(run, undefined, () => "ja"),
		decisions,
		threadId: THREAD_ID,
		events: metrics.eventLog,
		locale: () => locale,
	});
	const posted: string[] = [];
	const post = async (markdown: string) => {
		posted.push(markdown);
	};
	return { reminders, decisions, posted, post, events: metrics.events };
}

describe("Reminders: needs_decision のカード", () => {
	const target: ReminderTarget = { kind: "decision", decisionId: 7 };

	it("未回答なら、依頼者にメンションして未回答の判断の件数とカードのリンクを送り、回数を数える", async () => {
		const { reminders, decisions, posted, post, events } = decisionSetup([
			decision(),
			decision({ id: 8, runId: "124" }),
		]);
		expect((await reminders.remind(target, post)).kind).toBe("sent");
		expect(posted).toEqual([
			`<@U1> omni-stove/agent#51 が判断待ちで停止（未回答 2 件）: [判断のカード](${CARD_URL})`,
		]);
		expect(decisions.find(7)?.remindersSent).toBe(1);
		expect(decisions.find(8)?.remindersSent).toBe(0);
		expect(events).toEqual([
			{
				threadId: THREAD_ID,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "reminder_sent",
				detail: { card: "decision", issue: 43, pr: 51 },
			},
		]);
	});

	it("PR が無ければ Issue を示す", async () => {
		const { reminders, posted, post } = decisionSetup([
			decision({ prNumber: null }),
		]);
		await reminders.remind(target, post);
		expect(posted[0]).toContain("omni-stove/agent#43 が判断待ち");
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

describe("Reminders: 英語のスレッド", () => {
	it("質問カードのリマインダーを英語で送る", async () => {
		const { reminders, target, posted, post } = await questionSetup("en");
		await reminders.remind(target, post);
		expect(posted).toEqual([
			`<@U1> 2 unanswered questions: [question card](${CARD_URL})`,
		]);
	});

	it("判断のカードのリマインダーを、未回答の判断の数を添えて英語で送る", async () => {
		const one = decisionSetup([decision()], "en");
		await one.reminders.remind({ kind: "decision", decisionId: 7 }, one.post);
		expect(one.posted).toEqual([
			`<@U1> omni-stove/agent#51 is on hold for a decision (1 unanswered): [decision card](${CARD_URL})`,
		]);
		const two = decisionSetup(
			[decision(), decision({ id: 8, runId: "124" })],
			"en",
		);
		await two.reminders.remind({ kind: "decision", decisionId: 7 }, two.post);
		expect(two.posted[0]).toContain("(2 unanswered)");
	});
});

describe("planReminders", () => {
	it("カードを出した時刻から2回分の予約を、同じ対象とその予定時刻で返す", () => {
		const card: ReminderCard = { kind: "decision", decisionId: 7 };
		const plan = planReminders(card, Date.parse("2026-11-27T17:30+09:00"));
		const first = Date.parse("2026-11-30T09:00+09:00");
		const second = Date.parse("2026-11-30T17:30+09:00");
		expect(plan).toEqual([
			{ at: new Date(first), target: { ...card, dueAt: first } },
			{ at: new Date(second), target: { ...card, dueAt: second } },
		]);
	});
});

describe("Reminders: 停止・延期", () => {
	const UNTIL = Date.parse("2026-12-07T09:00+09:00");
	const BEFORE = Date.parse("2026-12-04T10:00+09:00");
	const AFTER = Date.parse("2026-12-08T10:00+09:00");

	/** A request waiting on {@link twoQuestions}'s card and an open decision with a card, with clock `now`. */
	async function pausedSetup() {
		const setup = await questionSetup();
		const decisions = fakeDecisions([decision({ requestId: setup.requestId })]);
		let now = BEFORE;
		const reminders = new Reminders({
			run: setup.run,
			store: setup.store,
			decisions,
			threadId: THREAD_ID,
			events: setup.metrics.eventLog,
			now: () => now,
			locale: () => "ja",
		});
		const card = (dueAt: number): ReminderCard => ({
			...setup.target,
			dueAt,
		});
		const sentCounts = () =>
			setup
				.run("SELECT reminders_sent FROM questions")
				.map((row) => Number(row.reminders_sent));
		return {
			...setup,
			decisions,
			reminders,
			card,
			sentCounts,
			setNow: (at: number) => {
				now = at;
			},
		};
	}

	it("期限なしで止めている間は、質問カードも判断のカードも送らず、回数も数えない", async () => {
		const { store, requestId, reminders, card, posted, post, sentCounts } =
			await pausedSetup();
		store.pauseReminders(requestId, null);
		expect(await reminders.remind(card(AFTER), post)).toEqual({
			kind: "skipped",
			reason: "paused",
		});
		expect(
			await reminders.remind({ kind: "decision", decisionId: 7 }, post),
		).toEqual({ kind: "skipped", reason: "paused" });
		expect(posted).toEqual([]);
		expect(sentCounts()).toEqual([0, 0]);
	});

	it("延期の間に起きた予約は送らず、期限で全部のカードを1回だけまとめて送り、その後の予定は送る", async () => {
		const {
			store,
			requestId,
			reminders,
			decisions,
			card,
			posted,
			post,
			sentCounts,
			setNow,
			events,
		} = await pausedSetup();
		store.pauseReminders(requestId, UNTIL);

		expect(await reminders.remind(card(BEFORE), post)).toEqual({
			kind: "skipped",
			reason: "paused",
		});
		expect(await reminders.remind(card(UNTIL), post)).toEqual({
			kind: "skipped",
			reason: "paused",
		});

		setNow(UNTIL);
		const postponed = postponedReminder(requestId, UNTIL);
		expect(postponed.at).toEqual(new Date(UNTIL));
		const outcome = await reminders.remind(postponed.target, post);
		expect(outcome.kind).toBe("sent");
		expect(posted).toEqual([
			[
				`<@U1> 未回答の質問 2 件: [質問カード](${CARD_URL})`,
				`<@U1> omni-stove/agent#51 が判断待ちで停止（未回答 1 件）: [判断のカード](${CARD_URL})`,
			].join("\n"),
		]);
		expect(sentCounts()).toEqual([1, 1]);
		expect(decisions.find(7)?.remindersSent).toBe(1);
		expect(store.reminderPause(requestId)).toBe(null);
		expect(events).toEqual([
			{
				threadId: THREAD_ID,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "reminder_sent",
				detail: {
					card: "postponed",
					cards: [
						{ card: "questions", questions: 2 },
						{ card: "decision", issue: 43, pr: 51 },
					],
				},
			},
		]);

		expect(await reminders.remind(postponed.target, post)).toEqual({
			kind: "skipped",
			reason: "stale",
		});
		setNow(AFTER);
		expect((await reminders.remind(card(AFTER), post)).kind).toBe("sent");
		expect(posted).toHaveLength(2);
		expect(sentCounts()).toEqual([2, 2]);
	});

	it("延期の期限の送り直しも上限の回数を超えない", async () => {
		const { store, requestId, reminders, run, posted, post, setNow } =
			await pausedSetup();
		run("UPDATE questions SET reminders_sent = 2");
		store.pauseReminders(requestId, UNTIL);
		setNow(UNTIL);
		const outcome = await reminders.remind(
			postponedReminder(requestId, UNTIL).target,
			post,
		);
		expect(outcome.kind).toBe("sent");
		expect(posted).toHaveLength(1);
		expect(posted[0]).not.toContain("未回答の質問");
		expect(posted[0]).toContain("判断待ちで停止");
	});

	it("延期を止め直したり解除したりすると、前の延期の予約は何も送らない", async () => {
		const { store, requestId, reminders, posted, post, setNow } =
			await pausedSetup();
		store.pauseReminders(requestId, UNTIL);
		store.pauseReminders(requestId, AFTER);
		setNow(UNTIL);
		const first = postponedReminder(requestId, UNTIL).target;
		expect(await reminders.remind(first, post)).toEqual({
			kind: "skipped",
			reason: "stale",
		});
		store.liftReminderPause(requestId);
		setNow(AFTER);
		expect(
			await reminders.remind(postponedReminder(requestId, AFTER).target, post),
		).toEqual({ kind: "skipped", reason: "stale" });
		expect(posted).toEqual([]);
	});

	it("延期の期限に送れなかったら止めたままにし、送り直しで送れる", async () => {
		const { store, requestId, reminders, posted, post, sentCounts, setNow } =
			await pausedSetup();
		store.pauseReminders(requestId, UNTIL);
		setNow(UNTIL);
		const target = postponedReminder(requestId, UNTIL).target;
		await expect(
			reminders.remind(target, async () => {
				throw new Error("slack is down");
			}),
		).rejects.toThrow("slack is down");
		expect(store.reminderPause(requestId)?.until).toBe(UNTIL);
		expect(sentCounts()).toEqual([0, 0]);
		expect((await reminders.remind(target, post)).kind).toBe("sent");
		expect(posted).toHaveLength(1);
	});

	it("解除すると次の予定から送る", async () => {
		const { store, requestId, reminders, card, posted, post } =
			await pausedSetup();
		store.pauseReminders(requestId, null);
		expect((await reminders.remind(card(BEFORE), post)).kind).toBe("skipped");
		expect(store.liftReminderPause(requestId)).toMatchObject({ until: null });
		expect((await reminders.remind(card(AFTER), post)).kind).toBe("sent");
		expect(posted).toHaveLength(1);
	});

	it("予定時刻を持たない前からの予約は、起きた時刻で止まっているかを決める", async () => {
		const { store, requestId, reminders, target, posted, post, setNow } =
			await pausedSetup();
		store.pauseReminders(requestId, UNTIL);
		expect((await reminders.remind(target, post)).kind).toBe("skipped");
		setNow(AFTER);
		expect((await reminders.remind(target, post)).kind).toBe("sent");
		expect(posted).toHaveLength(1);
	});
});

describe("Reminders: 依頼の引き継ぎ", () => {
	it("依頼者を替えた後のリマインダーは新しい依頼者をメンションする", async () => {
		const { store, requestId, reminders, target, posted, post } =
			await questionSetup();
		expect(store.changeRequester(requestId, alice, bob)).toMatchObject({
			requestedBy: bob,
		});
		await reminders.remind(target, post);
		expect(posted[0]).toMatch(/^<@U2> 未回答の質問 2 件/);
	});
});

describe("Reminders: 依頼者の不在", () => {
	// Wednesday 2026-12-02 10:00 JST.
	const dueAt = Date.parse("2026-12-02T01:00:00Z");
	const jst = (iso: string) => Date.parse(`${iso}+09:00`);

	/** Reminders over the question card whose requester's calendar holds `busy`, or throws when it is `"error"`. */
	async function absenceSetup(
		busy: { start: number; end: number }[] | null | "error",
		locale: Locale = "ja",
	) {
		const setup = await questionSetup(locale);
		const scheduled: { at: Date; target: ReminderTarget }[] = [];
		const reads: { from: number; to: number }[] = [];
		const reminders = new Reminders({
			run: setup.run,
			store: setup.store,
			decisions: fakeDecisions([]),
			threadId: THREAD_ID,
			events: setup.metrics.eventLog,
			absence: {
				calendar: {
					async busyIntervals(_user, range) {
						reads.push(range);
						if (busy === "error") {
							throw new Error("Google is down");
						}
						return busy;
					},
				},
				async schedule(at, target) {
					scheduled.push({ at, target });
				},
			},
			now: () => dueAt,
			locale: () => locale,
		});
		return {
			...setup,
			reminders,
			target: { ...setup.target, dueAt },
			scheduled,
			reads,
		};
	}

	it("予定の日に終日の予定があれば、翌営業日の朝に予定し直して今回は送らない", async () => {
		const { reminders, target, post, posted, scheduled } = await absenceSetup([
			{ start: jst("2026-12-02T00:00:00"), end: jst("2026-12-03T00:00:00") },
		]);
		expect(await reminders.remind(target, post)).toEqual({
			kind: "deferred",
			until: jst("2026-12-03T09:00:00"),
		});
		expect(posted).toEqual([]);
		expect(scheduled).toEqual([
			{
				at: new Date(jst("2026-12-03T09:00:00")),
				target: { ...target, dueAt: jst("2026-12-03T09:00:00") },
			},
		]);
	});

	it("延ばすのは1枚のカードにつき1回だけで、2日以上の不在なら引き継ぎの提案を末尾に付けて送る", async () => {
		const { reminders, target, post, posted, scheduled } = await absenceSetup([
			{ start: jst("2026-12-02T00:00:00"), end: jst("2026-12-04T00:00:00") },
		]);
		expect((await reminders.remind(target, post)).kind).toBe("deferred");
		const outcome = await reminders.remind(target, post);
		expect(outcome.kind).toBe("sent");
		expect(scheduled).toHaveLength(1);
		expect(posted).toHaveLength(1);
		const [sent] = posted;
		expect(sent).toMatch(/^<@U1> 未回答の質問 2 件: /);
		expect(sent).toMatch(
			/\n.*まで不在らしい。引き継ぐなら『@誰々 に引き継いで』と返信$/,
		);
	});

	it("英語のスレッドには、引き継ぎの提案も英語で付ける", async () => {
		const { reminders, target, post, posted } = await absenceSetup(
			[{ start: jst("2026-12-02T00:00:00"), end: jst("2026-12-04T00:00:00") }],
			"en",
		);
		await reminders.remind(target, post);
		await reminders.remind(target, post);
		expect(posted).toEqual([
			`<@U1> 2 unanswered questions: [question card](${CARD_URL})\nAway until Thu, Dec 3, 2026. To hand this over, reply "hand it over to @name"`,
		]);
	});

	it("会議だけの日、Google の連携が無い人、読めないカレンダーではいつもどおり送る", async () => {
		for (const busy of [
			[{ start: jst("2026-12-02T10:00:00"), end: jst("2026-12-02T12:00:00") }],
			null,
			"error" as const,
		]) {
			const { reminders, target, post, posted, scheduled } =
				await absenceSetup(busy);
			expect((await reminders.remind(target, post)).kind).toBe("sent");
			expect(posted).toHaveLength(1);
			expect(scheduled).toEqual([]);
		}
	});

	it("送らない予約ではカレンダーを読まない", async () => {
		const { reminders, target, post, store, requestId, reads } =
			await absenceSetup([]);
		store.transition(requestId, "waiting", "cancelled");
		expect((await reminders.remind(target, post)).kind).toBe("skipped");
		expect(reads).toEqual([]);
	});
});

describe("messageLink", () => {
	it("Slack のスレッド内のメッセージへのリンクを作る", () => {
		expect(messageLink(THREAD_ID, CARD_ID)).toBe(CARD_URL);
	});

	it("知らないプラットフォームのスレッドには作らない", () => {
		expect(messageLink("unknown:C1:1", CARD_ID)).toBe(null);
	});
});
