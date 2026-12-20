import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { D1SurveyStore } from "./store";
import type {
	NewSurvey,
	NewSurveyTarget,
	Survey,
	SurveyAnswerInput,
	SurveyStatus,
} from "./types";

const NOW = Date.UTC(2026, 11, 16, 1, 0);
const HOUR = 60 * 60 * 1000;
const LEASE_MS = 60_000;
const POST = {
	messageId: "1700000000.000100",
	threadId: "slack:C9:1700000000.000100",
};
const THREAD = "slack:C1:1700000000.000001";
const ANSWER_ROWS = "SELECT user_id, choices, text FROM survey_answers";

let sqlite: DatabaseSync;
let clock: number;
let leases: number;
let store: D1SurveyStore;

beforeEach(() => {
	let db: D1Database;
	({ db, sqlite } = fakeD1());
	clock = NOW;
	leases = 0;
	store = new D1SurveyStore(
		db,
		() => clock,
		() => `lease-${++leases}`,
	);
});

function survey(values: Partial<NewSurvey> = {}): NewSurvey {
	return {
		requester: { platform: "slack", userId: "U0" },
		threadId: THREAD,
		channelId: "C9",
		question: "来週の出社日は？",
		answerType: "multiple",
		options: ["月", "水", "木"],
		visibility: "named",
		deadlineAt: NOW + 48 * HOUR,
		remindAt: NOW + 24 * HOUR,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		recipients: [
			{ kind: "usergroup", id: "S1" },
			{ kind: "user", id: "U3" },
		],
		targets: [
			{ userId: "U1", via: { kind: "usergroup", id: "S1" } },
			{ userId: "U2", via: { kind: "usergroup", id: "S1" } },
			{ userId: "U3", via: { kind: "user", id: "U3" } },
		],
		...values,
	};
}

/** Moves the question `id` from `from` to `to`, taking a lease, as sending or closing it does. */
function hold(id: number, from: SurveyStatus, to: SurveyStatus) {
	return store.advance({ id, from, to, holdMs: LEASE_MS });
}

/** Creates a question and brings it to `open`, as sending it does. */
async function opened(values: Partial<NewSurvey> = {}): Promise<Survey> {
	const created = await store.create(survey(values));
	const sending = await hold(created.id, "pending", "sending");
	const lease = sending?.lease?.token;
	const open = await store.advance({
		id: created.id,
		from: "sending",
		to: "open",
		lease,
		questionPost: POST,
	});
	if (open === null) {
		throw new Error("the question was not opened");
	}
	return open;
}

function answerRows() {
	return sqlite.prepare(ANSWER_ROWS).all();
}

async function targetsOf(id: number) {
	const targets = await store.targets(id);
	return targets.map((each) => [each.userId, each.removedAt]);
}

function answerOf(id: number, userId: string, answer: SurveyAnswerInput) {
	return store.answer({ id, userId, answer });
}

describe("create", () => {
	it("確認待ちで作り、頼まれた宛先と対象者を、同じ人を 1 人に数えて残す", async () => {
		const targets: NewSurveyTarget[] = [
			{ userId: "U1", via: { kind: "usergroup", id: "S1" } },
			{ userId: "U3", via: { kind: "user", id: "U3" } },
			{ userId: "U1", via: { kind: "channel", id: "C5" } },
		];
		const created = await store.create(survey({ targets }));

		expect(created).toMatchObject({
			status: "pending",
			requester: { platform: "slack", userId: "U0" },
			options: ["月", "水", "木"],
			questionPost: null,
			confirmationMessageId: null,
			lease: null,
			sentAt: null,
		});
		expect(await store.find(created.id)).toEqual(created);
		expect(await store.recipients(created.id)).toEqual([
			{ kind: "usergroup", id: "S1" },
			{ kind: "user", id: "U3" },
		]);
		const stored = await store.targets(created.id);
		expect(stored.map((each) => [each.userId, each.via])).toEqual([
			["U1", { kind: "usergroup", id: "S1" }],
			["U3", { kind: "user", id: "U3" }],
		]);
	});

	it.each<[string, Partial<NewSurvey>]>([
		["空の質問", { question: "  " }],
		["選択肢が 1 つ", { options: ["月"] }],
		["重なる選択肢", { options: ["月", " 月"] }],
		["自由記述に選択肢", { answerType: "free_text" }],
		["締め切り以降の催促", { remindAt: NOW + 48 * HOUR }],
		["対象者なし", { targets: [] }],
		["Slack 以外", { requester: { platform: "discord", userId: "U0" } }],
	])("%s は作らない", async (_, values) => {
		await expect(store.create(survey(values))).rejects.toThrow();
		expect(sqlite.prepare("SELECT id FROM surveys").all()).toEqual([]);
	});

	it("対象者を書けなかったら、質問も残さない", async () => {
		const targets = [{ userId: "", via: null }];
		await expect(store.create(survey({ targets }))).rejects.toThrow();
		expect(sqlite.prepare("SELECT id FROM surveys").all()).toEqual([]);
	});

	it("スレッドで確認待ちの一番新しいものを返し、差し替えたものは返さない", async () => {
		const first = await store.create(survey());
		const second = await store.create(survey());
		await store.create(survey({ threadId: "slack:C1:other" }));
		expect((await store.pendingInThread(THREAD))?.id).toBe(second.id);

		await store.advance({ id: second.id, from: "pending", to: "superseded" });
		expect((await store.pendingInThread(THREAD))?.id).toBe(first.id);
	});

	it("スレッドの質問を、差し替え済みを除いて新しい順に返す", async () => {
		const first = await store.create(survey());
		const replaced = await store.create(survey());
		await store.advance({ id: replaced.id, from: "pending", to: "superseded" });
		const discarded = await store.create(survey());
		await store.advance({ id: discarded.id, from: "pending", to: "discarded" });
		const latest = await store.create(survey());
		await store.create(survey({ threadId: "slack:C1:other" }));

		const listed = await store.inThread({ threadId: THREAD, limit: 10 });
		expect(listed.map((each) => each.id)).toEqual([
			latest.id,
			discarded.id,
			first.id,
		]);
		const limited = await store.inThread({ threadId: THREAD, limit: 1 });
		expect(limited.map((each) => each.id)).toEqual([latest.id]);
	});

	it("確認カードの投稿 ID は確認待ちの間だけ書く", async () => {
		const { id } = await store.create(survey());
		const first = await store.setConfirmationMessage({ id, messageId: "m1" });
		expect(first?.confirmationMessageId).toBe("m1");

		await store.advance({ id, from: "pending", to: "discarded" });
		const second = await store.setConfirmationMessage({ id, messageId: "m2" });
		expect(second).toBeNull();
	});
});

describe("送る", () => {
	it("同時に送ろうとした 2 つのうち、片方だけが送っている途中にできる", async () => {
		const { id } = await store.create(survey());

		const results = await Promise.all([
			hold(id, "pending", "sending"),
			hold(id, "pending", "sending"),
		]);

		expect(results.filter((result) => result !== null)).toHaveLength(1);
		expect(await store.find(id)).toMatchObject({
			status: "sending",
			lease: { token: "lease-1", until: NOW + LEASE_MS },
		});
	});

	it("やめた後には送れず、送った後にはやめられない", async () => {
		const discarded = await store.create(survey());
		await store.advance({
			id: discarded.id,
			from: "pending",
			to: "discarded",
		});
		expect(await hold(discarded.id, "pending", "sending")).toBeNull();

		const open = await opened();
		const discard = { id: open.id, from: "pending", to: "discarded" } as const;
		expect(await store.advance(discard)).toBeNull();
	});

	it("受付中にするとき、質問カードと送った日時を残して印を外す", async () => {
		const open = await opened();
		expect(open).toMatchObject({
			status: "open",
			questionPost: POST,
			sentAt: NOW,
			lease: null,
		});
	});

	it("印を持たない処理は、送っている途中の質問を進められない", async () => {
		const { id } = await store.create(survey());
		await hold(id, "pending", "sending");
		const fail = { id, from: "sending", to: "failed" } as const;

		expect(await store.advance({ ...fail, lease: "lease-other" })).toBeNull();
		expect(await store.advance(fail)).toBeNull();
		expect(await store.advance({ ...fail, lease: "lease-1" })).toMatchObject({
			status: "failed",
			lease: null,
		});
	});

	it("印は期限が過ぎるまで取り直せず、過ぎたら別の処理が取り直せる", async () => {
		const { id } = await store.create(survey());
		await hold(id, "pending", "sending");
		expect(await store.claim({ id, leaseMs: LEASE_MS })).toBeNull();
		expect(await store.stalled({ now: clock, limit: 10 })).toEqual([]);

		clock = NOW + LEASE_MS;
		const stalled = await store.stalled({ now: clock, limit: 10 });
		expect(stalled.map((each) => each.id)).toEqual([id]);
		const claimed = await store.claim({ id, leaseMs: LEASE_MS });
		expect(claimed?.lease).toEqual({
			token: expect.stringMatching(/^lease-[2-9]$/),
			until: clock + LEASE_MS,
		});

		const step = {
			id,
			from: "sending",
			to: "open",
			questionPost: POST,
		} as const;
		const late = await store.advance({ ...step, lease: "lease-1" });
		expect(late).toBeNull();
		const taken = await store.advance({
			...step,
			lease: claimed?.lease?.token,
		});
		expect(taken?.status).toBe("open");
	});

	it("確認待ちや受付中の質問は取り直せない", async () => {
		const pending = await store.create(survey());
		const open = await opened();
		clock = NOW + LEASE_MS;
		for (const id of [pending.id, open.id]) {
			expect(await store.claim({ id, leaseMs: LEASE_MS })).toBeNull();
		}
	});

	it("印を外すと、期限の前でも取り直せる", async () => {
		const { id } = await store.create(survey());
		await hold(id, "pending", "sending");

		expect(await store.release({ id, lease: "lease-other" })).toBeNull();
		const released = await store.release({ id, lease: "lease-1" });
		expect(released).toMatchObject({ status: "sending", lease: null });
		const claimed = await store.claim({ id, leaseMs: LEASE_MS });
		expect(claimed?.lease?.token).toMatch(/^lease-[2-9]$/);
	});

	it("印を持てない状態へ移るときに印を取ろうとすると、何も変えずに投げる", async () => {
		const { id } = await store.create(survey());
		const discard = store.advance({
			id,
			from: "pending",
			to: "discarded",
			holdMs: LEASE_MS,
		});
		await expect(discard).rejects.toThrow();
		expect((await store.find(id))?.status).toBe("pending");
	});
});

describe("締め切る", () => {
	it("同時に締めようとした 2 つのうち、片方だけが締めている途中にできる", async () => {
		const { id } = await opened();

		const results = await Promise.all([
			hold(id, "open", "closing"),
			hold(id, "open", "closing"),
		]);

		expect(results.filter((result) => result !== null)).toHaveLength(1);
		const closing = await store.find(id);
		expect(closing?.status).toBe("closing");

		clock += 1000;
		const closed = await store.advance({
			id,
			from: "closing",
			to: "closed",
			lease: closing?.lease?.token,
		});
		expect(closed).toMatchObject({
			status: "closed",
			endedAt: clock,
			lease: null,
		});
		expect(await hold(id, "open", "closing")).toBeNull();
	});

	it("締めている途中の質問は取り消せない", async () => {
		const { id } = await opened();
		await hold(id, "open", "closing");
		const cancel = { id, from: "open", to: "cancelled" } as const;
		expect(await store.advance(cancel)).toBeNull();
	});

	it("締め切りを過ぎた受付中の質問を、締め切りの早い順に返す", async () => {
		const later = await opened({ deadlineAt: NOW + 2 * HOUR, remindAt: null });
		const earlier = await opened({ deadlineAt: NOW + HOUR, remindAt: null });
		await opened({ deadlineAt: NOW + 3 * HOUR, remindAt: null });

		clock = NOW + 2 * HOUR;
		const due = await store.pastDeadline({ now: clock, limit: 10 });
		expect(due.map((each) => each.id)).toEqual([earlier.id, later.id]);
	});
});

describe("催促", () => {
	it("催促の時刻を過ぎ、締め切りの前の受付中の質問を返し、1 度だけ送る", async () => {
		const { id } = await opened();
		expect(await store.remindersDue({ now: clock, limit: 10 })).toEqual([]);

		clock = NOW + 24 * HOUR;
		const due = await store.remindersDue({ now: clock, limit: 10 });
		expect(due.map((each) => each.id)).toEqual([id]);
		const marks = await Promise.all([
			store.markReminded(id),
			store.markReminded(id),
		]);
		expect(marks.filter(Boolean)).toHaveLength(1);
		expect(await store.remindersDue({ now: clock, limit: 10 })).toEqual([]);
	});

	it("催促の時刻を直すと、もう一度送れる", async () => {
		const { id } = await opened();
		clock = NOW + 24 * HOUR;
		await store.markReminded(id);

		const remindAt = NOW + 30 * HOUR;
		const revised = await store.revise({ id, revision: { remindAt } });
		expect(revised).toMatchObject({ remindAt, remindedAt: null });
	});
});

interface InvalidAnswer {
	name: string;
	values: Partial<NewSurvey>;
	answer: SurveyAnswerInput;
}

const INVALID_ANSWERS: InvalidAnswer[] = [
	{
		name: "ない選択肢",
		values: {},
		answer: { choices: ["金"] },
	},
	{
		name: "同じ選択肢を 2 度",
		values: {},
		answer: { choices: ["月", "月"] },
	},
	{
		name: "何も選ばない回答",
		values: {},
		answer: { choices: [] },
	},
	{
		name: "1 つ選ぶ質問に 2 つ",
		values: { answerType: "single" },
		answer: { choices: ["月", "水"] },
	},
	{
		name: "選ぶ質問に自由記述",
		values: {},
		answer: { text: "月曜" },
	},
	{
		name: "自由記述の質問に選択",
		values: { answerType: "free_text", options: [] },
		answer: { choices: ["月"] },
	},
	{
		name: "空の自由記述",
		values: { answerType: "free_text", options: [] },
		answer: { text: " " },
	},
];

describe("答える", () => {
	it("答え直すと 1 行のまま上書きする", async () => {
		const { id } = await opened();
		const first = await answerOf(id, "U1", { choices: ["月"] });
		expect(first).toMatchObject({
			kind: "recorded",
			answer: { choices: ["月"], answeredAt: NOW },
		});

		clock += 1000;
		const second = await answerOf(id, "U1", { choices: ["水", "木"] });
		expect(second).toEqual({
			kind: "recorded",
			answer: {
				surveyId: id,
				userId: "U1",
				choices: ["水", "木"],
				text: null,
				answeredAt: NOW + 1000,
			},
		});
		expect(answerRows()).toEqual([
			{ user_id: "U1", choices: '["水","木"]', text: null },
		]);
	});

	it("締め切った後の回答は書かない", async () => {
		const { id } = await opened();
		await hold(id, "open", "closing");
		const answered = await answerOf(id, "U1", { choices: ["月"] });
		expect(answered).toEqual({ kind: "not_open" });
		expect(answerRows()).toEqual([]);
	});

	it("締め切りの時刻を過ぎたら、締める前でも書かない", async () => {
		const open = await opened();
		clock = open.deadlineAt;
		const answered = await answerOf(open.id, "U1", { choices: ["月"] });
		expect(answered).toEqual({ kind: "not_open" });
		expect(answerRows()).toEqual([]);
	});

	it("送る前の回答は書かない", async () => {
		const { id } = await store.create(survey());
		const answered = await answerOf(id, "U1", { choices: ["月"] });
		expect(answered).toEqual({ kind: "not_open" });
	});

	it("対象者でない人の回答は書かない", async () => {
		const { id } = await opened();
		const answered = await answerOf(id, "U9", { choices: ["月"] });
		expect(answered).toEqual({ kind: "not_target" });
		expect(answerRows()).toEqual([]);
	});

	it("外した人の回答は書かず、前の回答は数えない", async () => {
		const { id } = await opened();
		await answerOf(id, "U2", { choices: ["月"] });
		await store.revise({ id, revision: { removeTargets: ["U2"] } });

		const answered = await answerOf(id, "U2", { choices: ["水"] });
		expect(answered).toEqual({ kind: "not_target" });
		expect(await store.answers(id)).toEqual([]);
		expect(answerRows()).toEqual([
			{ user_id: "U2", choices: '["月"]', text: null },
		]);
		expect(await targetsOf(id)).toEqual([
			["U1", null],
			["U2", NOW],
			["U3", null],
		]);
	});

	it("外した人を戻すと、また答えられる", async () => {
		const { id } = await opened();
		await store.revise({ id, revision: { removeTargets: ["U2"] } });
		await store.revise({ id, revision: { addTargets: ["U2", "U8"] } });

		for (const userId of ["U2", "U8"]) {
			const answered = await answerOf(id, userId, { choices: ["月"] });
			expect(answered.kind).toBe("recorded");
		}
		const targets = await store.targets(id);
		expect(targets.map((each) => [each.userId, each.via])).toEqual([
			["U1", { kind: "usergroup", id: "S1" }],
			["U2", { kind: "usergroup", id: "S1" }],
			["U3", { kind: "user", id: "U3" }],
			["U8", null],
		]);
		expect(await targetsOf(id)).toEqual([
			["U1", null],
			["U2", null],
			["U3", null],
			["U8", null],
		]);
	});

	it.each(INVALID_ANSWERS)("$name は書かない", async ({ values, answer }) => {
		const { id } = await opened(values);
		expect(await answerOf(id, "U1", answer)).toEqual({ kind: "invalid" });
		expect(answerRows()).toEqual([]);
	});

	it("自由記述を前後の空白を除いて書く", async () => {
		const { id } = await opened({ answerType: "free_text", options: [] });
		const answered = await answerOf(id, "U3", { text: " 木曜に出ます " });
		expect(answered).toMatchObject({
			kind: "recorded",
			answer: { choices: null, text: "木曜に出ます" },
		});
	});

	it("ない質問への回答は書かない", async () => {
		const answered = await answerOf(404, "U1", { choices: ["月"] });
		expect(answered).toEqual({ kind: "not_found" });
	});
});

describe("送った後に直す", () => {
	it("質問・選択肢・締め切りを直す", async () => {
		const { id } = await opened();
		const revision = {
			question: "再来週の出社日は？",
			options: ["月", "金"],
			deadlineAt: NOW + 72 * HOUR,
		};
		expect(await store.revise({ id, revision })).toMatchObject(revision);
	});

	it("自由記述に選択肢をつけたり、催促を締め切りの後にしたりはできない", async () => {
		const { id } = await opened({ answerType: "free_text", options: [] });
		const options = ["月", "水"];
		const deadlineAt = NOW + HOUR;
		const withOptions = store.revise({ id, revision: { options } });
		await expect(withOptions).rejects.toThrow();
		const earlier = store.revise({ id, revision: { deadlineAt } });
		await expect(earlier).rejects.toThrow();
	});

	it("受付中でなければ、対象者も含めて何も変えない", async () => {
		const revision = {
			question: "x",
			addTargets: ["U8"],
			removeTargets: ["U1"],
		};
		const pending = await store.create(survey());
		expect(await store.revise({ id: pending.id, revision })).toBeNull();

		const closing = await opened();
		await hold(closing.id, "open", "closing");
		expect(await store.revise({ id: closing.id, revision })).toBeNull();

		for (const id of [pending.id, closing.id]) {
			expect((await store.find(id))?.question).toBe("来週の出社日は？");
			expect(await targetsOf(id)).toEqual([
				["U1", null],
				["U2", null],
				["U3", null],
			]);
		}
	});
});

describe("回答がある質問を直す", () => {
	it("回答があれば質問・答え方・選択肢・結果の見せ方を変えず、締め切りだけなら変える", async () => {
		const { id } = await opened();
		await answerOf(id, "U1", { choices: ["月"] });
		for (const revision of [
			{ question: "x" },
			{ options: ["月", "金"] },
			{ answerType: "free_text" as const },
			{ visibility: "aggregate" as const },
		]) {
			const withRemoval = { ...revision, removeTargets: ["U3"] };
			expect(await store.revise({ id, revision: withRemoval })).toBeNull();
		}
		expect(await store.find(id)).toMatchObject({
			question: "来週の出社日は？",
			answerType: "multiple",
			options: ["月", "水", "木"],
			visibility: "named",
		});
		expect((await store.targets(id)).every((t) => t.removedAt === null)).toBe(
			true,
		);
		const deadlineAt = NOW + 72 * HOUR;
		expect(await store.revise({ id, revision: { deadlineAt } })).toMatchObject({
			deadlineAt,
		});
	});

	it("外した人の回答は、書き換えを止めない", async () => {
		const { id } = await opened();
		await answerOf(id, "U1", { choices: ["月"] });
		await store.revise({ id, revision: { removeTargets: ["U1"] } });
		const revised = await store.revise({
			id,
			revision: { answerType: "free_text" },
		});
		expect(revised).toMatchObject({ answerType: "free_text", options: [] });
	});

	it("自由記述から選ぶ形にするには選択肢が要る", async () => {
		const { id } = await opened({ answerType: "free_text", options: [] });
		const without = store.revise({ id, revision: { answerType: "single" } });
		await expect(without).rejects.toThrow();
		const revised = await store.revise({
			id,
			revision: { answerType: "single", options: ["はい", "いいえ"] },
		});
		expect(revised).toMatchObject({
			answerType: "single",
			options: ["はい", "いいえ"],
		});
	});
});

it("送る前に外した人は、外した人として残り、答えられない", async () => {
	const created = await store.create(
		survey({
			targets: [
				{ userId: "U1", via: { kind: "usergroup", id: "S1" } },
				{ userId: "U3", via: { kind: "user", id: "U3" } },
			],
			excluded: ["U2", "U1"],
		}),
	);
	const targets = await store.targets(created.id);
	expect(targets.map((each) => [each.userId, each.removedAt])).toEqual([
		["U1", null],
		["U3", null],
		["U2", NOW],
	]);
});

describe("投稿の印", () => {
	it("同じ質問の同じ投稿は、1 度しか印を付けられない", async () => {
		const created = await store.create(survey());
		const sending = await hold(created.id, "pending", "sending");
		const lease = sending?.lease?.token ?? "";
		const mark = () =>
			store.markPosting({ id: created.id, lease, post: "question" });
		expect(await mark()).toBe(true);
		expect(await mark()).toBe(false);
		expect(
			await store.markPosting({ id: created.id, lease, post: "results" }),
		).toBe(false);
	});

	it("取り直した処理は、前の処理が付けた印を見て投稿しない", async () => {
		const created = await store.create(survey());
		const sending = await hold(created.id, "pending", "sending");
		const first = sending?.lease?.token ?? "";
		const marked = await store.markPosting({
			id: created.id,
			lease: first,
			post: "question",
		});
		expect(marked).toBe(true);
		clock += LEASE_MS;
		const claimed = await store.claim({ id: created.id, leaseMs: LEASE_MS });
		const lease = claimed?.lease?.token ?? "";
		expect(
			await store.markPosting({ id: created.id, lease, post: "question" }),
		).toBe(false);
	});
});

it("対象者が全員答えた受付中の質問だけを返す", async () => {
	const all = await opened();
	const some = await opened();
	for (const userId of ["U1", "U2", "U3"]) {
		await answerOf(all.id, userId, { choices: ["月"] });
	}
	await answerOf(some.id, "U1", { choices: ["月"] });
	await store.revise({ id: some.id, revision: { removeTargets: ["U2"] } });
	expect(
		(await store.allAnswered({ now: clock, limit: 10 })).map((s) => s.id),
	).toEqual([all.id]);
	await answerOf(some.id, "U3", { choices: ["月"] });
	expect(
		(await store.allAnswered({ now: clock, limit: 10 })).map((s) => s.id),
	).toEqual([all.id, some.id]);
});

it("集計だけの質問の回答は、締め切った後にだけ消せる", async () => {
	const named = await opened();
	const aggregate = await opened({ visibility: "aggregate" });
	for (const { id } of [named, aggregate]) {
		await answerOf(id, "U1", { choices: ["月"] });
	}
	await store.forgetAnswers(aggregate.id);
	expect(answerRows()).toHaveLength(2);
	for (const { id } of [named, aggregate]) {
		const closing = await hold(id, "open", "closing");
		await store.advance({
			id,
			from: "closing",
			to: "closed",
			lease: closing?.lease?.token,
		});
		await store.forgetAnswers(id);
	}
	expect(sqlite.prepare("SELECT survey_id FROM survey_answers").all()).toEqual([
		{ survey_id: named.id },
	]);
});

it("通知した日時は、初めて通知したときのものを残す", async () => {
	const { id } = await opened();
	expect(
		await store.markNotified({ id, userIds: ["U1", "U2"], at: NOW }),
	).toEqual(["U1", "U2"]);
	expect(
		await store.markNotified({ id, userIds: ["U2", "U3"], at: NOW + 1000 }),
	).toEqual(["U3"]);
	const targets = await store.targets(id);
	expect(targets.map((each) => [each.userId, each.notifiedAt])).toEqual([
		["U1", NOW],
		["U2", NOW],
		["U3", NOW + 1000],
	]);
});
