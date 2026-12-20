import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser } from "../types";
import { StoreSurveyDesk, SURVEY_LEASE_MS, surveyReminderAt } from "./desk";
import { surveyOutcomeText } from "./desk-messages";
import { patrolSurveys } from "./patrol";
import { D1SurveyStore } from "./store";
import type {
	NewSurvey,
	Survey,
	SurveyAudience,
	SurveyAudienceMembers,
	SurveyOperationOutcome,
	SurveyPost,
	SurveyPoster,
	SurveyRecipient,
} from "./types";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(year: number, month: number, day: number, hour = 0, minute = 0) {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

// Wednesday, December 16, 2026, 10:00 JST.
const NOW = jst(2026, 12, 16, 10);
const THREAD = "slack:C1:1700000000.000001";
const REQUESTER: ChatUser = { platform: "slack", userId: "U0" };
const ADMIN: ChatUser = { platform: "slack", userId: "U99" };
const GROUP: SurveyRecipient = { kind: "usergroup", id: "S1" };
const CAROL: SurveyRecipient = { kind: "user", id: "U3" };

interface Call {
	method: keyof SurveyPoster;
	input: Record<string, unknown>;
}

/** A {@link SurveyPoster} that records what it is asked to post, and fails the methods in `failing`. */
class FakePoster implements SurveyPoster {
	readonly calls: Call[] = [];
	readonly failing = new Set<keyof SurveyPoster>();
	#posts = 0;

	#record(method: keyof SurveyPoster, input: object): SurveyPost {
		this.calls.push({ method, input: input as Record<string, unknown> });
		if (this.failing.has(method)) {
			throw new Error(`${method} failed`);
		}
		this.#posts++;
		return {
			messageId: `1700000000.00${this.#posts}`,
			threadId: `slack:C9:1700000000.00${this.#posts}`,
		};
	}

	of(method: keyof SurveyPoster): Record<string, unknown>[] {
		return this.calls
			.filter((call) => call.method === method)
			.map((call) => call.input);
	}

	postConfirmation = async (input: object) =>
		this.#record("postConfirmation", input);
	updateConfirmation = async (input: object) => {
		this.#record("updateConfirmation", input);
	};
	postQuestion = async (input: object) => this.#record("postQuestion", input);
	updateQuestion = async (input: object) => {
		this.#record("updateQuestion", input);
	};
	postReminder = async (input: object) => this.#record("postReminder", input);
	postResults = async (input: object) => this.#record("postResults", input);
	postAdditionConfirmation = async (input: object) =>
		this.#record("postAdditionConfirmation", input);
	postAddition = async (input: object) => this.#record("postAddition", input);
	postNotice = async (input: object) => this.#record("postNotice", input);
}

let sqlite: DatabaseSync;
let clock: number;
let store: D1SurveyStore;
let poster: FakePoster;
let members: Map<string, SurveyAudienceMembers>;
let channel: string[] | null;
let channelComplete: boolean;
let unreadable: boolean;
let desk: StoreSurveyDesk;

beforeEach(() => {
	let db: D1Database;
	({ db, sqlite } = fakeD1());
	clock = NOW;
	store = new D1SurveyStore(db, () => clock);
	poster = new FakePoster();
	members = new Map([
		["usergroup:S1", { members: ["U1", "U2"], whole: true }],
		["user:U3", { members: ["U3"], whole: true }],
	]);
	channel = ["U0", "U1", "U2", "U3", "U4", "U8"];
	channelComplete = true;
	unreadable = false;
	const audience: SurveyAudience = {
		members: async (recipient) => {
			if (unreadable) {
				throw new Error("missing_scope");
			}
			return (
				members.get(`${recipient.kind}:${recipient.id}`) ?? {
					members: [],
					whole: true,
				}
			);
		},
		channelMembers: async () => {
			if (unreadable) {
				throw new Error("missing_scope");
			}
			return channel === null
				? null
				: { members: channel, complete: channelComplete };
		},
	};
	desk = new StoreSurveyDesk({
		store,
		poster,
		names: {
			names: async (userIds) =>
				new Map(userIds.map((userId) => [userId, `name of ${userId}`])),
		},
		audience,
		isAdmin: async (user) => user.userId === ADMIN.userId,
		now: () => clock,
	});
});

function newSurvey(values: Partial<NewSurvey> = {}): NewSurvey {
	return {
		requester: REQUESTER,
		threadId: THREAD,
		channelId: "C9",
		question: "来週の出社日は？",
		answerType: "multiple",
		options: ["月", "水", "木"],
		visibility: "named",
		// Friday, December 18, 18:00 JST.
		deadlineAt: jst(2026, 12, 18, 18),
		remindAt: null,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		recipients: [GROUP, CAROL],
		targets: [
			{ userId: "U1", via: GROUP },
			{ userId: "U2", via: GROUP },
			{ userId: "U3", via: CAROL },
		],
		...values,
	};
}

function surveyOf(outcome: SurveyOperationOutcome): Survey {
	if (!("survey" in outcome) || outcome.survey === undefined) {
		throw new Error(`no survey in ${JSON.stringify(outcome)}`);
	}
	return outcome.survey;
}

async function drafted(values: Partial<NewSurvey> = {}): Promise<Survey> {
	const outcome = await desk.draft(newSurvey(values));
	expect(outcome.kind).toBe("done");
	return surveyOf(outcome);
}

async function sent(values: Partial<NewSurvey> = {}): Promise<Survey> {
	const { id } = await drafted(values);
	const outcome = await desk.send({ id, by: REQUESTER });
	expect(outcome.kind).toBe("done");
	return surveyOf(outcome);
}

function answer(id: number, userId: string, choices = ["月"]) {
	return desk.answer({
		id,
		by: { platform: "slack", userId },
		answer: { choices },
	});
}

function patrol(remindersAllowed = async () => true) {
	return patrolSurveys({ store, desk, remindersAllowed, now: () => clock });
}

describe("催促の時刻", () => {
	it("締め切りまで 48 時間以上あれば 24 時間前、時間外なら前の営業時間の終わりに寄せる", () => {
		// Thursday 18:00 is past business hours.
		expect(surveyReminderAt(NOW, jst(2026, 12, 18, 18))).toBe(
			jst(2026, 12, 17, 17, 55),
		);
		expect(surveyReminderAt(NOW, jst(2026, 12, 18, 15))).toBe(
			jst(2026, 12, 17, 15),
		);
	});

	it("土日に当たると、前の金曜に寄せる", () => {
		// Sunday 12:00 → Friday.
		expect(surveyReminderAt(NOW, jst(2026, 12, 21, 12))).toBe(
			jst(2026, 12, 18, 17, 55),
		);
	});

	it("祝日と年末年始に当たると、その前の営業日に寄せる", () => {
		// Monday, January 11, 2027 is 成人の日.
		expect(surveyReminderAt(jst(2027, 1, 8, 10), jst(2027, 1, 12, 15))).toBe(
			jst(2027, 1, 8, 17, 55),
		);
		// January 3 and the days back to December 29 are the year-end break.
		expect(surveyReminderAt(jst(2026, 12, 28, 10), jst(2027, 1, 4, 12))).toBe(
			jst(2026, 12, 28, 17, 55),
		);
	});

	it("締め切りまで短ければ送信と締め切りの中間、夜と朝は前の営業時間に寄せる", () => {
		expect(surveyReminderAt(NOW, jst(2026, 12, 16, 16))).toBe(
			jst(2026, 12, 16, 13),
		);
		// Halfway is 22:00.
		expect(surveyReminderAt(NOW, jst(2026, 12, 17, 10))).toBe(
			jst(2026, 12, 16, 17, 55),
		);
		// Halfway is 2:00 the next morning.
		expect(surveyReminderAt(jst(2026, 12, 16, 17), jst(2026, 12, 17, 11))).toBe(
			jst(2026, 12, 16, 17, 55),
		);
	});

	it("寄せた時刻が送信より前なら催促しない", () => {
		expect(
			surveyReminderAt(jst(2026, 12, 18, 19), jst(2026, 12, 21, 10)),
		).toBeNull();
	});
});

describe("確認待ち", () => {
	it("確認カードを出し、誰にもメンションしない", async () => {
		const survey = await drafted();
		expect(survey.status).toBe("pending");
		expect(survey.confirmationMessageId).not.toBeNull();
		expect(poster.of("postConfirmation")).toHaveLength(1);
		expect(poster.of("postQuestion")).toHaveLength(0);
	});

	it("対象者は 100 人まで", async () => {
		const targets = Array.from({ length: 101 }, (_, index) => ({
			userId: `U${1000 + index}`,
			via: GROUP,
		}));
		const outcome = await desk.draft(newSurvey({ targets }));
		expect(outcome).toEqual({ kind: "refused", reason: "too_many_targets" });
		expect(poster.calls).toEqual([]);
	});

	it("投稿先が公開チャンネルでなければ作らない", async () => {
		channel = null;
		const outcome = await desk.draft(newSurvey());
		expect(outcome).toEqual({ kind: "refused", reason: "channel_not_public" });
	});

	it("投稿先にいない人を確認カードに渡す", async () => {
		channel = ["U1", "U2"];
		await drafted();
		expect(poster.of("postConfirmation")[0]?.notInChannel).toEqual(["U3"]);
	});

	it("差し替えると前のカードの「送る」は送らず、理由を返す", async () => {
		const first = await drafted();
		const replaced = await desk.replace({
			id: first.id,
			by: REQUESTER,
			survey: newSurvey({ question: "再来週の出社日は？" }),
		});
		expect(replaced.kind).toBe("done");
		expect((await store.find(first.id))?.status).toBe("superseded");
		expect(poster.of("updateConfirmation")).toHaveLength(1);

		const pressed = await desk.send({ id: first.id, by: REQUESTER });
		expect(pressed.kind).toBe("conflict");
		expect(surveyOf(pressed).status).toBe("superseded");
		expect(surveyOutcomeText(pressed, "ja")).toContain("差し替えた");
		expect(poster.of("postQuestion")).toHaveLength(0);
	});

	it("頼んだ人でなければ、送ることもやめることも差し替えることもできない", async () => {
		const { id } = await drafted();
		const by: ChatUser = { platform: "slack", userId: "U1" };
		expect(await desk.send({ id, by })).toEqual({ kind: "forbidden" });
		expect(await desk.discard({ id, by })).toEqual({ kind: "forbidden" });
		expect(await desk.replace({ id, by, survey: newSurvey() })).toEqual({
			kind: "forbidden",
		});
		expect(await desk.send({ id, by: ADMIN })).toEqual({ kind: "forbidden" });
		expect(poster.of("postQuestion")).toHaveLength(0);
		expect((await store.find(id))?.status).toBe("pending");
	});

	it("やめると、後から「送る」を押しても送らない", async () => {
		const { id } = await drafted();
		expect((await desk.discard({ id, by: REQUESTER })).kind).toBe("done");
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed.kind).toBe("conflict");
		expect(poster.of("postQuestion")).toHaveLength(0);
	});
});

describe("送る", () => {
	it("質問カードをメンションつきで出し、対象者を固定する", async () => {
		const survey = await sent();
		expect(survey.status).toBe("open");
		expect(survey.questionPost).not.toBeNull();
		const [question] = poster.of("postQuestion");
		expect(question?.mentions).toEqual([GROUP, { kind: "user", id: "U3" }]);
		const targets = await store.targets(survey.id);
		expect(targets.every((target) => target.notifiedAt === NOW)).toBe(true);
		expect(survey.remindAt).toBe(jst(2026, 12, 17, 17, 55));
		expect(await store.questionMentions(survey.id)).toEqual([
			GROUP,
			{ kind: "user", id: "U3" },
		]);
	});

	it("外した人がいると、グループではなく 1 人ずつメンションし、書き換えても変えない", async () => {
		const survey = await sent({
			targets: [
				{ userId: "U1", via: GROUP },
				{ userId: "U3", via: CAROL },
			],
			excluded: ["U2"],
		});
		const individually = [
			{ kind: "user", id: "U1" },
			{ kind: "user", id: "U3" },
		];
		expect(poster.of("postQuestion")[0]?.mentions).toEqual(individually);
		expect(await store.questionMentions(survey.id)).toEqual(individually);
		await answer(survey.id, "U1");
		expect(poster.of("updateQuestion").at(-1)?.sentMentions).toEqual(
			individually,
		);
	});

	it("チャンネルのメンバーを読み切れていなければ、一覧に無い人がいても止めない", async () => {
		channel = ["U1"];
		channelComplete = false;
		const survey = await sent();
		expect(poster.of("postConfirmation")[0]?.notInChannel).toBeUndefined();
		const added = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U5"],
		});
		expect(added.kind).toBe("done");
		expect(poster.of("postAddition")[0]?.userIds).toEqual(["U5"]);
	});

	it("「送る」を 2 度押しても、1 度しか出ない", async () => {
		const { id } = await drafted();
		const [first, second] = await Promise.all([
			desk.send({ id, by: REQUESTER }),
			desk.send({ id, by: REQUESTER }),
		]);
		expect([first.kind, second.kind].sort()).toEqual(["conflict", "done"]);
		const again = await desk.send({ id, by: REQUESTER });
		expect(again.kind).toBe("conflict");
		expect(poster.of("postQuestion")).toHaveLength(1);
	});

	it("締め切りを過ぎていれば送らない", async () => {
		const { id, deadlineAt } = await drafted();
		clock = deadlineAt;
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toMatchObject({ kind: "refused", reason: "past_deadline" });
		expect(poster.of("postQuestion")).toHaveLength(0);
	});

	it("グループのメンバーが変わっていたら送らず、新しい確認カードを出す", async () => {
		const { id } = await drafted();
		members.set("usergroup:S1", { members: ["U1", "U2", "U4"], whole: true });
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toMatchObject({
			kind: "refused",
			reason: "audience_changed",
		});
		const renewed = surveyOf(pressed);
		expect(renewed.id).not.toBe(id);
		expect(renewed.status).toBe("pending");
		expect((await store.find(id))?.status).toBe("superseded");
		expect(
			(await store.targets(renewed.id)).map((target) => target.userId),
		).toEqual(["U1", "U2", "U4", "U3"]);
		expect(poster.of("postConfirmation")).toHaveLength(2);
		expect(poster.of("postQuestion")).toHaveLength(0);
	});

	it("投稿先にいない人がいれば送らず、名前を出した確認カードに差し替える", async () => {
		const { id } = await drafted();
		channel = ["U1", "U2"];
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toMatchObject({
			kind: "refused",
			reason: "not_in_channel",
		});
		expect(poster.of("postConfirmation")[1]?.notInChannel).toEqual(["U3"]);
		expect(poster.of("postQuestion")).toHaveLength(0);
	});

	it("投稿先が公開チャンネルでなくなっていたら送らない", async () => {
		const { id } = await drafted();
		channel = null;
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toMatchObject({
			kind: "refused",
			reason: "channel_not_public",
		});
		expect((await store.find(id))?.status).toBe("pending");
	});

	it("Slack を読めなければ送らない", async () => {
		const { id } = await drafted();
		unreadable = true;
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toMatchObject({ kind: "refused", reason: "unreadable" });
		expect((await store.find(id))?.status).toBe("pending");
	});

	it("質問カードを出せなければ送信の失敗で終え、送り直さない", async () => {
		const { id } = await drafted();
		poster.failing.add("postQuestion");
		const pressed = await desk.send({ id, by: REQUESTER });
		expect(pressed).toEqual({
			kind: "failed",
			reason: "postQuestion failed",
		});
		expect((await store.find(id))?.status).toBe("failed");
		clock += SURVEY_LEASE_MS + MINUTE;
		await patrol();
		expect(poster.of("postQuestion")).toHaveLength(1);
	});
});

describe("途中で止まった質問", () => {
	it("質問カードを出し始めた後に止まったら、送り直さずに頼んだ人に知らせる", async () => {
		const { id } = await drafted();
		const sending = await store.advance({
			id,
			from: "pending",
			to: "sending",
			holdMs: SURVEY_LEASE_MS,
		});
		const lease = sending?.lease?.token ?? "";
		expect(await store.markPosting({ id, lease, post: "question" })).toBe(true);

		clock += SURVEY_LEASE_MS + MINUTE;
		const report = await patrol();
		expect(report.resumed).toBe(1);
		expect(poster.of("postQuestion")).toHaveLength(0);
		expect((await store.find(id))?.status).toBe("failed");
		const [notice] = poster.of("postNotice");
		expect(notice?.text).toContain("送り直していない");
	});

	it("出し始める前に止まったら、巡回が 1 度だけ出す", async () => {
		const { id } = await drafted();
		await store.advance({
			id,
			from: "pending",
			to: "sending",
			holdMs: SURVEY_LEASE_MS,
		});
		clock += SURVEY_LEASE_MS + MINUTE;
		await patrol();
		await patrol();
		expect(poster.of("postQuestion")).toHaveLength(1);
		expect((await store.find(id))?.status).toBe("open");
	});

	it("集計を出し始めた後に止まったら、出し直さずに締める", async () => {
		const { id } = await sent();
		const closing = await store.advance({
			id,
			from: "open",
			to: "closing",
			holdMs: SURVEY_LEASE_MS,
		});
		const lease = closing?.lease?.token ?? "";
		await store.markPosting({ id, lease, post: "results" });
		clock += SURVEY_LEASE_MS + MINUTE;
		await patrol();
		expect(poster.of("postResults")).toHaveLength(0);
		expect((await store.find(id))?.status).toBe("closed");
		expect(poster.of("postNotice")).toHaveLength(1);
	});
});

describe("答える", () => {
	it("対象者だけが答えられ、答え直せる", async () => {
		const { id } = await sent();
		expect((await answer(id, "U1")).kind).toBe("recorded");
		expect((await answer(id, "U1", ["水"])).kind).toBe("recorded");
		const outsider = await answer(id, "U4");
		expect(outsider).toEqual({ kind: "not_target" });
		const answers = await store.answers(id);
		expect(answers.map((each) => [each.userId, each.choices])).toEqual([
			["U1", ["水"]],
		]);
	});

	it("回答のたびに質問カードを書き換え、書き換えに失敗しても回答は残る", async () => {
		const { id } = await sent();
		poster.failing.add("updateQuestion");
		expect((await answer(id, "U1")).kind).toBe("recorded");
		const [update] = poster.of("updateQuestion");
		expect(update?.answeredUserIds).toEqual(["U1"]);
		expect(await store.answers(id)).toHaveLength(1);
	});

	it("全員が答えると、締め切り前に集計を 1 度だけ出す", async () => {
		const { id } = await sent();
		await answer(id, "U1");
		await answer(id, "U2");
		expect(poster.of("postResults")).toHaveLength(0);
		await answer(id, "U3");
		expect(poster.of("postResults")).toHaveLength(1);
		expect((await store.find(id))?.status).toBe("closed");

		await answer(id, "U3", ["水"]);
		await patrol();
		clock = jst(2026, 12, 18, 18);
		await patrol();
		expect(poster.of("postResults")).toHaveLength(1);
	});

	it("全員が答えた後に締められなかった質問は、巡回が締める", async () => {
		const { id } = await sent();
		await answer(id, "U1");
		await answer(id, "U2");
		poster.failing.add("updateQuestion");
		const close = vi
			.spyOn(desk, "close")
			.mockRejectedValueOnce(new Error("D1 failed"));
		expect((await answer(id, "U3")).kind).toBe("recorded");
		close.mockRestore();
		expect((await store.find(id))?.status).toBe("open");
		const report = await patrol();
		expect(report.closed).toBe(1);
		expect(poster.of("postResults")).toHaveLength(1);
	});
});

describe("催促", () => {
	it("答えていない人だけに 1 回出す", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		clock = survey.remindAt ?? 0;
		expect((await patrol()).reminded).toBe(1);
		clock += 10 * MINUTE;
		await patrol();
		const reminders = poster.of("postReminder");
		expect(reminders).toHaveLength(1);
		expect(reminders[0]?.userIds).toEqual(["U2", "U3"]);
	});

	it("全員が答えていれば出さない", async () => {
		const survey = await sent();
		for (const userId of ["U1", "U2", "U3"]) {
			await store.answer({
				id: survey.id,
				userId,
				answer: { choices: ["月"] },
			});
		}
		clock = survey.remindAt ?? 0;
		expect(await desk.remind(survey.id)).toBe(false);
		expect(poster.of("postReminder")).toHaveLength(0);
	});

	it("チャンネルで止まっていれば催促を出さず、締め切りで集計を返す", async () => {
		const survey = await sent();
		clock = survey.remindAt ?? 0;
		const report = await patrol(async () => false);
		expect(report.skipped).toBe(1);
		clock = survey.deadlineAt;
		await patrol(async () => false);
		expect(poster.of("postReminder")).toHaveLength(0);
		expect(poster.of("postResults")).toHaveLength(1);
		expect((await store.find(survey.id))?.status).toBe("closed");
	});
});

describe("締める", () => {
	it("締め切りが来ると、頼んだ人のスレッドに集計を返し、質問カードを締め切り済みにする", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		clock = survey.deadlineAt;
		expect((await patrol()).closed).toBe(1);
		const [results] = poster.of("postResults");
		expect(((results ?? {}) as { survey: Survey }).survey.status).toBe(
			"closing",
		);
		expect(results?.answers).toHaveLength(1);
		const updated = poster.of("updateQuestion").at(-1);
		expect(((updated ?? {}) as { survey: Survey }).survey.status).toBe(
			"closed",
		);
	});

	it("頼んだ人と管理者だけが締められる", async () => {
		const { id } = await sent();
		const other: ChatUser = { platform: "slack", userId: "U1" };
		expect(await desk.close({ id, by: other })).toEqual({ kind: "forbidden" });
		expect((await desk.close({ id, by: ADMIN })).kind).toBe("done");
		expect((await desk.close({ id, by: REQUESTER })).kind).toBe("conflict");
		expect(poster.of("postResults")).toHaveLength(1);
	});

	it("集計だけの質問は、集計を出した後に回答と人の結び付きを消す", async () => {
		const { id } = await sent({ visibility: "aggregate" });
		await answer(id, "U1");
		const report = await desk.status({ id, by: REQUESTER });
		expect(report?.answers.map((each) => each.userId)).toEqual([""]);
		expect(report?.answeredUserIds).toEqual(["U1"]);
		await desk.close({ id, by: REQUESTER });
		const [results] = poster.of("postResults");
		expect(
			((results ?? {}) as { answers: { userId: string }[] }).answers.map(
				(each) => each.userId,
			),
		).toEqual(["U1"]);
		expect(sqlite.prepare("SELECT * FROM survey_answers").all()).toEqual([]);
	});

	it("集計を出せなかったら、頼んだ人に知らせて締める", async () => {
		const { id } = await sent();
		poster.failing.add("postResults");
		expect((await desk.close({ id, by: REQUESTER })).kind).toBe("done");
		expect((await store.find(id))?.status).toBe("closed");
		expect(poster.of("postNotice")[0]?.text).toContain("集計を出せなかった");
	});
});

describe("送った後に直す", () => {
	it("外した人は催促にも集計にも出ない", async () => {
		const survey = await sent();
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { removeTargets: ["U2"] },
		});
		expect(revised.kind).toBe("done");
		await answer(survey.id, "U1");
		expect((await answer(survey.id, "U2")).kind).toBe("not_target");
		clock = survey.remindAt ?? 0;
		await patrol();
		expect(poster.of("postReminder")[0]?.userIds).toEqual(["U3"]);
		await answer(survey.id, "U3");
		const [results] = poster.of("postResults");
		expect(results?.answeredUserIds).toEqual(["U1", "U3"]);
		expect(
			((results ?? {}) as { answers: { userId: string }[] }).answers.map(
				(each) => each.userId,
			),
		).toEqual(["U1", "U3"]);
	});

	it("外した後に残った人が全員答えていれば締める", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		await answer(survey.id, "U3");
		const revised = await desk.revise({
			id: survey.id,
			by: ADMIN,
			revision: { removeTargets: ["U2"] },
		});
		expect(surveyOf(revised).status).toBe("closed");
		expect(poster.of("postResults")).toHaveLength(1);
	});

	it("回答がある質問の選択肢は書き換えず、聞き直すかを聞けるように返す", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { options: ["月", "金"], deadlineAt: survey.deadlineAt + HOUR },
		});
		expect(revised).toMatchObject({ kind: "refused", reason: "answered" });
		const current = await store.find(survey.id);
		expect(current?.options).toEqual(["月", "水", "木"]);
		expect(current?.deadlineAt).toBe(survey.deadlineAt);
	});

	it("回答が無ければ、質問・答え方・結果の見せ方を書き換える", async () => {
		const survey = await sent();
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: {
				question: "希望は？",
				answerType: "free_text",
				visibility: "aggregate",
			},
		});
		expect(surveyOf(revised)).toMatchObject({
			question: "希望は？",
			answerType: "free_text",
			options: [],
			visibility: "aggregate",
		});
		expect(poster.of("updateQuestion")).toHaveLength(1);
	});

	it("締め切りを変えると、催促の時刻も計算し直す", async () => {
		const survey = await sent();
		// Monday, December 21, 15:00 JST.
		const deadlineAt = jst(2026, 12, 21, 15);
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { deadlineAt },
		});
		expect(surveyOf(revised)).toMatchObject({
			deadlineAt,
			remindAt: jst(2026, 12, 18, 17, 55),
		});
	});

	it("頼んだ人と管理者でなければ直せない", async () => {
		const survey = await sent();
		const revised = await desk.revise({
			id: survey.id,
			by: { platform: "slack", userId: "U1" },
			revision: { question: "x" },
		});
		expect(revised).toEqual({ kind: "forbidden" });
	});

	it("足す人には確認カードを出し、送ると足した人にだけ知らせる", async () => {
		const survey = await sent();
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { addTargets: ["U4", "U1"] },
		});
		expect(revised.kind).toBe("done");
		expect(poster.of("postAdditionConfirmation")[0]?.userIds).toEqual(["U4"]);
		expect(
			(await store.targets(survey.id)).map((target) => target.userId),
		).toEqual(["U1", "U2", "U3"]);

		const added = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U4"],
		});
		expect(added.kind).toBe("done");
		await desk.add({ id: survey.id, by: REQUESTER, userIds: ["U4"] });
		const additions = poster.of("postAddition");
		expect(additions).toHaveLength(1);
		expect(additions[0]?.userIds).toEqual(["U4"]);
		expect((await answer(survey.id, "U4")).kind).toBe("recorded");
	});

	it("未回答の最後の 1 人を別の人に替えても締めず、加えた人が答えると締める", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		await answer(survey.id, "U2");
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { removeTargets: ["U3"], addTargets: ["U4"] },
		});
		expect(surveyOf(revised).status).toBe("open");
		expect(await store.awaitingAdditions(survey.id)).toEqual(["U4"]);
		await patrol();
		expect((await store.find(survey.id))?.status).toBe("open");
		expect(poster.of("postResults")).toHaveLength(0);

		const added = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U4"],
		});
		expect(added.kind).toBe("done");
		expect(await store.awaitingAdditions(survey.id)).toEqual([]);
		expect(poster.of("postAddition")[0]?.userIds).toEqual(["U4"]);
		await answer(survey.id, "U4");
		expect((await store.find(survey.id))?.status).toBe("closed");
		expect(poster.of("postResults")).toHaveLength(1);
	});

	it("加える人を待つ質問も、締め切りが来れば締める", async () => {
		const survey = await sent();
		await answer(survey.id, "U1");
		await answer(survey.id, "U2");
		await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { removeTargets: ["U3"], addTargets: ["U4"] },
		});
		clock = survey.deadlineAt;
		expect((await patrol()).closed).toBe(1);
		expect((await store.find(survey.id))?.status).toBe("closed");
	});

	it("加える人のカードを出せなければ、その人を待たない", async () => {
		const survey = await sent();
		poster.failing.add("postAdditionConfirmation");
		const revised = await desk.revise({
			id: survey.id,
			by: REQUESTER,
			revision: { addTargets: ["U4"] },
		});
		expect(revised).toEqual({
			kind: "failed",
			reason: "postAdditionConfirmation failed",
		});
		expect(await store.awaitingAdditions(survey.id)).toEqual([]);
	});

	it("足した人に知らせられなければ、もう一度［加える］を押したときに知らせる", async () => {
		const survey = await sent();
		poster.failing.add("postAddition");
		const first = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U4"],
		});
		expect(first).toEqual({
			kind: "failed",
			reason: "postAddition failed",
			added: true,
		});
		expect(surveyOutcomeText(first, "ja")).toContain("知らせを出せなかった");
		const added = (await store.targets(survey.id)).find(
			(target) => target.userId === "U4",
		);
		expect(added).toMatchObject({ removedAt: null, notifiedAt: null });

		poster.failing.delete("postAddition");
		const second = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U4"],
		});
		expect(second.kind).toBe("done");
		await desk.add({ id: survey.id, by: REQUESTER, userIds: ["U4"] });
		expect(poster.of("postAddition").map((call) => call.userIds)).toEqual([
			["U4"],
			["U4"],
		]);
		expect(
			(await store.targets(survey.id)).find((target) => target.userId === "U4")
				?.notifiedAt,
		).toBe(NOW);
	});

	it("投稿先にいない人は足さない", async () => {
		const survey = await sent();
		const added = await desk.add({
			id: survey.id,
			by: REQUESTER,
			userIds: ["U5"],
		});
		expect(added).toMatchObject({ kind: "refused", reason: "not_in_channel" });
		expect(poster.of("postAddition")).toHaveLength(0);
	});
});

describe("取り消す", () => {
	it("質問カードを取り消しに書き換え、催促も集計も出さない", async () => {
		const survey = await sent();
		const cancelled = await desk.cancel({ id: survey.id, by: REQUESTER });
		expect(surveyOf(cancelled).status).toBe("cancelled");
		const updated = poster.of("updateQuestion").at(-1);
		expect(((updated ?? {}) as { survey: Survey }).survey.status).toBe(
			"cancelled",
		);
		clock = survey.remindAt ?? 0;
		await patrol();
		clock = survey.deadlineAt;
		await patrol();
		expect(poster.of("postReminder")).toHaveLength(0);
		expect(poster.of("postResults")).toHaveLength(0);
	});
});

describe("巡回", () => {
	it("1 つの質問の失敗で、ほかの質問を止めない", async () => {
		const first = await sent();
		const second = await sent();
		clock = first.deadlineAt;
		const close = desk.close.bind(desk);
		vi.spyOn(desk, "close").mockImplementation(async (input) => {
			if (input.id === first.id) {
				throw new Error("D1 failed");
			}
			return close(input);
		});
		const report = await patrol();
		expect(report).toMatchObject({ closed: 1, failed: 1 });
		expect((await store.find(second.id))?.status).toBe("closed");
		expect((await store.find(first.id))?.status).toBe("open");
	});

	it("読んだ後に締め切りを延ばした質問は、元の締め切りで締めない", async () => {
		const survey = await sent();
		clock = survey.deadlineAt;
		const read = store.pastDeadline.bind(store);
		vi.spyOn(store, "pastDeadline").mockImplementation(async (input) => {
			const due = await read(input);
			await desk.revise({
				id: survey.id,
				by: REQUESTER,
				revision: { deadlineAt: survey.deadlineAt + 24 * HOUR },
			});
			return due;
		});
		const report = await patrol();
		expect(report.closed).toBe(0);
		expect((await store.find(survey.id))?.status).toBe("open");
		expect(poster.of("postResults")).toHaveLength(0);
	});

	it("全員の回答を読んだ後に人を足すことになった質問は締めない", async () => {
		const survey = await sent();
		for (const userId of ["U1", "U2", "U3"]) {
			await store.answer({
				id: survey.id,
				userId,
				answer: { choices: ["月"] },
			});
		}
		const read = store.allAnswered.bind(store);
		vi.spyOn(store, "allAnswered").mockImplementation(async (input) => {
			const answered = await read(input);
			await desk.revise({
				id: survey.id,
				by: REQUESTER,
				revision: { addTargets: ["U4"] },
			});
			return answered;
		});
		const report = await patrol();
		expect(report.closed).toBe(0);
		expect((await store.find(survey.id))?.status).toBe("open");
	});
});
