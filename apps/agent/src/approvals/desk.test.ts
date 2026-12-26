import type { CardElement, ModalElement } from "chat";
import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import {
	type ApprovalActionEvent,
	handleApprovalAction,
	submitApprovalDecision,
} from "./actions";
import {
	APPROVAL_APPROVE_ACTION,
	APPROVAL_REJECT_ACTION,
	APPROVAL_SEND_ACTION,
} from "./card";
import { nextApprovalNudgeAt, StoreApprovalDesk } from "./desk";
import { APPROVAL_REASON_FIELD } from "./modal";
import { type ApprovalPatrolReport, patrolApprovals } from "./patrol";
import { type ApprovalChat, ChatApprovalPoster } from "./poster";
import { D1ApprovalStore } from "./store";
import type { ApprovalMaterials, NewApproval } from "./types";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(year: number, month: number, day: number, hour = 0, minute = 0) {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

const REQUESTER = "UREQ00001";
const APPROVER = "UAPP00001";
const OTHER = "UOTH00001";
const THREAD_ID = "slack:C0GENERAL:1700000000.000100";
// Wednesday, December 16, 2026, 10:00 JST.
const NOW = jst(2026, 12, 16, 10);
const APPROVER_MENTION = `<@${APPROVER}>`;
const REQUESTER_MENTION = `<@${REQUESTER}>`;

const NO_MATERIALS: ApprovalMaterials = {
	similarCases: {
		kind: "none",
		reason: "登録された共有フォルダに類似の稟議なし",
	},
	policies: { kind: "unavailable", reason: "共有フォルダが登録されていない" },
	differences: { kind: "unavailable", reason: "比べる過去の案件が無い" },
};

function newApproval(overrides: Partial<NewApproval> = {}): NewApproval {
	return {
		requester: { platform: "slack", userId: REQUESTER },
		approver: { platform: "slack", userId: APPROVER },
		subject: "サーバーの発注",
		details: "この見積もりで発注したい",
		conditions: [{ label: "金額", value: "150 万円" }],
		deadlineAt: jst(2026, 12, 25, 18),
		threadId: THREAD_ID,
		materials: NO_MATERIALS,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		...overrides,
	};
}

interface Post {
	messageId: string;
	text: string;
}

function setup() {
	const { db } = fakeD1();
	let now = NOW;
	const clock = () => now;
	const posts: Post[] = [];
	const edits: Post[] = [];
	const failing = { post: false };
	const chat: ApprovalChat = {
		async postInThread(threadId, message) {
			expect(threadId).toBe(THREAD_ID);
			if (failing.post) {
				throw Object.assign(new Error("slack"), {
					data: { error: "not_in_channel" },
				});
			}
			const messageId = `M${posts.length + 1}`;
			posts.push({ messageId, text: textOf(message) });
			return messageId;
		},
		async edit(_threadId, messageId, card) {
			edits.push({ messageId, text: textOf(card) });
		},
	};
	const store = new D1ApprovalStore(db, clock);
	const names = new Map([
		[REQUESTER, "依頼 花子"],
		[APPROVER, "佐藤 太郎"],
	]);
	const desk = new StoreApprovalDesk({
		store,
		poster: new ChatApprovalPoster(chat),
		names: { names: async () => names },
		now: clock,
	});
	return {
		store,
		desk,
		posts,
		edits,
		failing,
		at: (time: number) => {
			now = time;
		},
		patrol: () => patrolApprovals({ store, desk, now: clock }),
	};
}

type Env = ReturnType<typeof setup>;

function textOf(message: CardElement | { markdown: string }): string {
	return "markdown" in message ? message.markdown : JSON.stringify(message);
}

async function drafted(env: Env, input = newApproval()) {
	const outcome = await env.desk.draft(input);
	if (outcome.kind !== "done") {
		throw new Error(`not drafted: ${outcome.kind}`);
	}
	return outcome.approval;
}

async function sent(env: Env) {
	const approval = await drafted(env);
	const outcome = await env.desk.send({
		id: approval.id,
		by: approval.requester,
	});
	if (outcome.kind !== "done") {
		throw new Error(`not sent: ${outcome.kind}`);
	}
	return outcome.approval;
}

function by(userId: string) {
	return { platform: "slack" as const, userId };
}

describe("nextApprovalNudgeAt", () => {
	it("次の営業日の 10:00 JST にし、週末と休日と年末年始を飛ばす", () => {
		expect(nextApprovalNudgeAt(jst(2026, 12, 16, 23))).toBe(
			jst(2026, 12, 17, 10),
		);
		expect(nextApprovalNudgeAt(jst(2026, 12, 18, 9))).toBe(
			jst(2026, 12, 21, 10),
		);
		expect(nextApprovalNudgeAt(jst(2026, 12, 28, 10))).toBe(
			jst(2027, 1, 4, 10),
		);
	});
});

describe("StoreApprovalDesk", () => {
	it("［送る］の前に承認者へのメンションを出さず、送ると出す", async () => {
		const env = setup();
		const approval = await drafted(env);
		expect(env.posts).toHaveLength(1);
		const confirmation = env.posts[0].text;
		expect(confirmation).not.toContain(APPROVER_MENTION);
		expect(confirmation).not.toMatch(/<@[UW]/);
		expect(confirmation).toContain("佐藤 太郎");
		expect(confirmation).toContain(APPROVAL_SEND_ACTION);
		expect(approval.confirmationMessageId).toBe("M1");

		const outcome = await env.desk.send({
			id: approval.id,
			by: approval.requester,
		});
		expect(outcome.kind).toBe("done");
		expect(env.posts).toHaveLength(2);
		const request = env.posts[1].text;
		expect(request).toContain(APPROVER_MENTION);
		expect(request).toContain(APPROVAL_APPROVE_ACTION);
		expect(request).toContain(APPROVAL_REJECT_ACTION);
		const redrawn = env.edits.at(-1);
		expect(redrawn?.messageId).toBe("M1");
		expect(redrawn?.text).toContain("承認者に送った");
		expect(await env.store.find(approval.id)).toMatchObject({
			status: "requested",
			requestMessageId: "M2",
			nextNudgeAt: jst(2026, 12, 17, 10),
		});
	});

	it("材料が無いときも、無いことを理由つきで両方のカードに出す", async () => {
		const env = setup();
		await sent(env);
		const none = "見つからなかった（登録された共有フォルダに類似の稟議なし）";
		const unavailable = "調べられなかった（共有フォルダが登録されていない）";
		for (const post of env.posts) {
			expect(post.text).toContain("類似する過去の案件");
			expect(post.text).toContain(none);
			expect(post.text).toContain("関連する規程");
			expect(post.text).toContain(unavailable);
			expect(post.text).toContain("今回との差分");
		}
	});

	it("頼んだ人を承認者にはできない", async () => {
		const env = setup();
		const outcome = await env.desk.draft(
			newApproval({ approver: by(REQUESTER) }),
		);
		expect(outcome).toEqual({ kind: "refused", reason: "self_approval" });
		expect(env.posts).toEqual([]);
	});

	it("送れるのは頼んだ人だけ", async () => {
		const env = setup();
		const approval = await drafted(env);
		for (const userId of [APPROVER, OTHER]) {
			const outcome = await env.desk.send({ id: approval.id, by: by(userId) });
			expect(outcome).toEqual({ kind: "forbidden" });
		}
		expect(env.posts).toHaveLength(1);
	});

	it("承認者でない人は決められない", async () => {
		const env = setup();
		const approval = await sent(env);
		for (const userId of [REQUESTER, OTHER]) {
			const outcome = await env.desk.decide({
				id: approval.id,
				by: by(userId),
				decision: "approved",
				reason: null,
			});
			expect(outcome).toEqual({ kind: "forbidden" });
		}
		expect((await env.store.find(approval.id))?.status).toBe("requested");
	});

	it("理由の無い差し戻しは受けず、承認は理由が無くても受ける", async () => {
		const env = setup();
		const approval = await sent(env);
		const rejected = await env.desk.decide({
			id: approval.id,
			by: approval.approver,
			decision: "rejected",
			reason: "   ",
		});
		expect(rejected).toEqual({ kind: "refused", reason: "reason_required" });
		expect((await env.store.find(approval.id))?.status).toBe("requested");
		const approved = await env.desk.decide({
			id: approval.id,
			by: approval.approver,
			decision: "approved",
			reason: null,
		});
		expect(approved).toMatchObject({
			kind: "done",
			approval: { status: "approved", reason: null },
		});
	});

	it("同時に押しても 1 度だけ決まり、結果は頼んだ人に 1 度だけ返る", async () => {
		const env = setup();
		const approval = await sent(env);
		const outcomes = await Promise.all([
			env.desk.decide({
				id: approval.id,
				by: approval.approver,
				decision: "rejected",
				reason: "相見積もりが無い",
			}),
			env.desk.decide({
				id: approval.id,
				by: approval.approver,
				decision: "approved",
				reason: null,
			}),
		]);
		expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
			"conflict",
			"done",
		]);
		const results = env.posts.slice(2);
		expect(results).toHaveLength(1);
		expect(results[0].text).toContain(REQUESTER_MENTION);
		expect(results[0].text).not.toContain(APPROVER_MENTION);
		expect(results[0].text).toContain("差し戻した");
		expect(results[0].text).toContain("理由: 相見積もりが無い");
		const card = env.edits.find((edit) => edit.messageId === "M2");
		expect(card?.text).toContain("差し戻された");
		expect(card?.text).not.toContain(APPROVAL_APPROVE_ACTION);
	});

	it("承認者へのカードを投稿できなければ送信の失敗にし、催促しない", async () => {
		const env = setup();
		const approval = await drafted(env);
		env.failing.post = true;
		const outcome = await env.desk.send({
			id: approval.id,
			by: approval.requester,
		});
		expect(outcome).toEqual({ kind: "failed", reason: "not_in_channel" });
		expect(await env.store.find(approval.id)).toMatchObject({
			status: "failed",
			nextNudgeAt: null,
		});
		expect(env.edits.at(-1)?.text).toContain("承認者に送れなかった");
	});

	it("［やめる］なら承認者に何も知らせず、その後は送れない", async () => {
		const env = setup();
		const approval = await drafted(env);
		const input = { id: approval.id, by: approval.requester };
		expect((await env.desk.withdraw(input)).kind).toBe("done");
		expect((await env.desk.send(input)).kind).toBe("conflict");
		expect(env.posts).toHaveLength(1);
		expect(env.edits.at(-1)?.text).toContain("承認者には知らせていない");
	});

	it("催促は営業日ごとに 1 回、3 回で止め、その後は頼んだ人に 1 度知らせる", async () => {
		const env = setup();
		await sent(env);
		const before = env.posts.length;
		// From Wednesday the 16th: Thursday, Friday, Monday, then Tuesday. The weekend posts nothing.
		const reports: ApprovalPatrolReport[] = [];
		for (let day = 17; day <= 24; day++) {
			env.at(jst(2026, 12, day, 10));
			reports.push(await env.patrol());
			reports.push(await env.patrol());
		}
		const nudges = env.posts.slice(before);
		expect(nudges).toHaveLength(4);
		for (const [index, reminder] of nudges.slice(0, 3).entries()) {
			expect(reminder.text).toContain(APPROVER_MENTION);
			expect(reminder.text).toContain(`催促 ${index + 1}/3 回目`);
		}
		const escalation = nudges[3].text;
		expect(escalation).toContain(REQUESTER_MENTION);
		expect(escalation).not.toContain(APPROVER_MENTION);
		expect(escalation).toContain("3 回催促したが、まだ決まっていない");
		const total = (key: "reminded" | "escalated") =>
			reports.reduce((sum, report) => sum + report[key], 0);
		expect(total("reminded")).toBe(3);
		expect(total("escalated")).toBe(1);
	});

	it("決まったら催促しない", async () => {
		const env = setup();
		const approval = await sent(env);
		await env.desk.decide({
			id: approval.id,
			by: approval.approver,
			decision: "approved",
			reason: "予算内",
		});
		const before = env.posts.length;
		env.at(jst(2026, 12, 17, 10));
		await env.patrol();
		expect(env.posts).toHaveLength(before);
	});

	it("カードの投稿の途中で止まったものは、失敗にして頼んだ人に知らせる", async () => {
		const env = setup();
		const approval = await drafted(env);
		await env.store.request({ id: approval.id, nextNudgeAt: NOW + 1 });
		env.at(NOW + 11 * 60 * 1000);
		const report = await env.patrol();
		expect(report.abandoned).toBe(1);
		expect(report.reminded).toBe(0);
		expect((await env.store.find(approval.id))?.status).toBe("failed");
		const notice = env.posts.at(-1)?.text;
		expect(notice).toContain(REQUESTER_MENTION);
		expect(notice).toContain("送れたか分からない");
	});
});

describe("approval buttons and the decision modal", () => {
	interface Pressed extends ApprovalActionEvent {
		told: string[];
		modals: ModalElement[];
	}

	function press(actionId: string, approvalId: number, userId: string) {
		const pressed: Pressed = {
			actionId,
			value: JSON.stringify({ approvalId }),
			user: { userId },
			threadId: THREAD_ID,
			messageId: "M2",
			adapter: { name: "slack", editMessage: vi.fn() },
			thread: {
				post: vi.fn(),
				postEphemeral: async (_user, message) => {
					pressed.told.push(message);
				},
			},
			openModal: async (modal) => {
				pressed.modals.push(modal);
			},
			told: [],
			modals: [],
		};
		return pressed;
	}

	it("承認者でない人が［承認］を押しても画面を開かず、本人にだけ伝える", async () => {
		const env = setup();
		const approval = await sent(env);
		const pressed = press(APPROVAL_APPROVE_ACTION, approval.id, OTHER);
		expect(await handleApprovalAction(pressed, env)).toBe(true);
		expect(pressed.modals).toEqual([]);
		expect(pressed.told).toEqual(["決められるのは承認者だけ。"]);
	});

	it("［差し戻し］は理由が必須の画面を開き、理由が無ければ受けない", async () => {
		const env = setup();
		const approval = await sent(env);
		const pressed = press(APPROVAL_REJECT_ACTION, approval.id, APPROVER);
		await handleApprovalAction(pressed, env);
		expect(pressed.modals).toHaveLength(1);
		const { privateMetadata } = pressed.modals[0];
		const submit = (userId: string, reason: string) =>
			submitApprovalDecision(
				{
					privateMetadata,
					values: { [APPROVAL_REASON_FIELD]: reason },
					user: { userId },
				},
				env,
			);
		const refused = (text: string) => ({
			action: "errors",
			errors: { [APPROVAL_REASON_FIELD]: text },
		});
		expect(await submit(APPROVER, "")).toEqual(
			refused("差し戻しには理由を書いて。"),
		);
		expect(await submit(OTHER, "だめ")).toEqual(
			refused("決められるのは承認者だけ。"),
		);
		expect(await submit(APPROVER, "相見積もりを取って")).toBeUndefined();
		expect(await env.store.find(approval.id)).toMatchObject({
			status: "rejected",
			reason: "相見積もりを取って",
		});
	});

	it("［送る］を承認者が押しても送らない", async () => {
		const env = setup();
		const approval = await drafted(env);
		const pressed = press(APPROVAL_SEND_ACTION, approval.id, APPROVER);
		await handleApprovalAction(pressed, env);
		expect(pressed.told).toEqual([
			"頼んだ人だけが送ったり取り下げたりできる。",
		]);
		expect(env.posts).toHaveLength(1);
	});
});
