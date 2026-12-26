import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { APPROVAL_SEND_ACTION } from "./card";
import {
	APPROVAL_GATHER_LEASE_MS,
	MAX_APPROVAL_GATHER_ATTEMPTS,
	StoreApprovalDesk,
} from "./desk";
import { patrolApprovals } from "./patrol";
import { type ApprovalChat, ChatApprovalPoster } from "./poster";
import { D1ApprovalStore } from "./store";
import type { Approval, ApprovalMaterials, NewApprovalRequest } from "./types";

const REQUESTER = "UREQ00001";
const APPROVER = "UAPP00001";
const THREAD_ID = "slack:C0GENERAL:1700000000.000100";
// Wednesday, December 16, 2026, 10:00 JST.
const NOW = Date.UTC(2026, 11, 16, 1, 0);

const FOUND: ApprovalMaterials = {
	similarCases: {
		kind: "found",
		items: [
			{
				source: {
					title: "2025 年の発注",
					url: "https://docs.google.com/document/d/a/edit",
					quote: "120 万円で発注した",
				},
				outcome: null,
			},
		],
	},
	policies: {
		kind: "unavailable",
		reason: "頼んだ人が Google と連携していない",
	},
	differences: { kind: "none", reason: "比べられる値は無かった" },
};

type Gatherer = (approval: Approval) => Promise<ApprovalMaterials>;

function request(
	overrides: Partial<NewApprovalRequest> = {},
): NewApprovalRequest {
	return {
		requester: { platform: "slack", userId: REQUESTER },
		approver: { platform: "slack", userId: APPROVER },
		subject: "サーバーの発注",
		details: "この見積もりで発注したい",
		conditions: [{ label: "金額", value: "150 万円" }],
		deadlineAt: null,
		threadId: THREAD_ID,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		...overrides,
	};
}

function setup(gatherer: Gatherer = async () => FOUND) {
	const { db } = fakeD1();
	let now = NOW;
	const clock = () => now;
	const posts: { messageId: string; text: string }[] = [];
	const edits: { messageId: string; text: string }[] = [];
	const chat: ApprovalChat = {
		async postInThread(_threadId, message) {
			const messageId = `M${posts.length + 1}`;
			posts.push({ messageId, text: textOf(message) });
			return messageId;
		},
		async edit(_threadId, messageId, card) {
			edits.push({ messageId, text: textOf(card) });
		},
	};
	const store = new D1ApprovalStore(db, clock);
	const gathered: string[] = [];
	const names = new Map([
		[REQUESTER, "依頼 花子"],
		[APPROVER, "佐藤 太郎"],
	]);
	const desk = new StoreApprovalDesk({
		store,
		poster: new ChatApprovalPoster(chat),
		names: { names: async () => names },
		gatherer: async (approval) => {
			gathered.push(approval.subject);
			return gatherer(approval);
		},
		now: clock,
	});
	return {
		store,
		desk,
		posts,
		edits,
		gathered,
		at: (time: number) => {
			now = time;
		},
		patrol: () => patrolApprovals({ store, desk, now: clock }),
	};
}

function textOf(message: CardElement | { markdown: string }): string {
	return "markdown" in message ? message.markdown : JSON.stringify(message);
}

async function opened(env: ReturnType<typeof setup>) {
	const outcome = await env.desk.open(request());
	if (outcome.kind !== "done") {
		throw new Error(`not opened: ${outcome.kind}`);
	}
	return outcome.approval;
}

describe("集めてから確認カードを出す流れ", () => {
	it("作った時点では何も出さず、集め終わってから材料つきの確認カードを出す", async () => {
		const env = setup();
		const approval = await opened(env);
		expect(approval.status).toBe("gathering");
		expect(approval.materials).toBeNull();
		expect(env.posts).toEqual([]);

		const ready = await env.desk.gather(approval.id);
		expect(ready).toMatchObject({
			status: "pending",
			confirmationMessageId: "M1",
			materials: FOUND,
		});
		expect(env.posts).toHaveLength(1);
		const card = env.posts[0].text;
		expect(card).toContain(APPROVAL_SEND_ACTION);
		expect(card).toContain("120 万円で発注した");
		expect(card).not.toMatch(/<@[UW]/);
	});

	it("材料が調べられなかったことをカードに出し、そのまま送れる", async () => {
		const env = setup(async () => ({
			similarCases: {
				kind: "unavailable",
				reason: "共有フォルダが登録されていない",
			},
			policies: {
				kind: "unavailable",
				reason: "共有フォルダが登録されていない",
			},
			differences: {
				kind: "none",
				reason: "比べる案件や規程が見つからなかった",
			},
		}));
		const approval = await opened(env);
		await env.desk.gather(approval.id);
		expect(env.posts[0].text).toContain(
			"調べられなかった（共有フォルダが登録されていない）",
		);
		const sent = await env.desk.send({
			id: approval.id,
			by: approval.requester,
		});
		expect(sent.kind).toBe("done");
		expect(env.posts[1].text).toContain(`<@${APPROVER}>`);
	});

	it("集める処理が失敗しても、失敗したことを材料にしてカードを出す", async () => {
		const env = setup(async () => {
			throw new Error("boom");
		});
		const approval = await opened(env);
		const ready = await env.desk.gather(approval.id);
		expect(ready?.status).toBe("pending");
		expect(env.posts[0].text).toContain(
			"調べられなかった（集める途中で失敗した）",
		);
	});

	it("集めている間は送れず、2 つの処理が同時に集めても 1 度だけ出す", async () => {
		const env = setup();
		const approval = await opened(env);
		expect(
			(await env.desk.send({ id: approval.id, by: approval.requester })).kind,
		).toBe("conflict");
		const [first, second] = await Promise.all([
			env.desk.gather(approval.id),
			env.desk.gather(approval.id),
		]);
		expect([first, second].filter((each) => each !== null)).toHaveLength(1);
		expect(env.posts).toHaveLength(1);
	});

	it("途中で止まったものは、巡回が続きから進める", async () => {
		const env = setup();
		const approval = await opened(env);
		// A process took it and stopped before it recorded anything.
		await env.store.claimGathering({
			id: approval.id,
			now: NOW,
			leaseUntil: NOW + APPROVAL_GATHER_LEASE_MS,
		});
		expect((await env.patrol()).gathered).toBe(0);
		env.at(NOW + APPROVAL_GATHER_LEASE_MS + 1);
		expect((await env.patrol()).gathered).toBe(1);
		expect(env.posts).toHaveLength(1);
		expect(await env.store.find(approval.id)).toMatchObject({
			status: "pending",
		});
	});

	it("材料を集め終えて止まったものは、集め直さずにカードだけ出す", async () => {
		const env = setup();
		const approval = await opened(env);
		await env.store.claimGathering({
			id: approval.id,
			now: NOW,
			leaseUntil: NOW + APPROVAL_GATHER_LEASE_MS,
		});
		await env.store.setMaterials({
			id: approval.id,
			revision: approval.revision,
			materials: FOUND,
		});
		env.at(NOW + APPROVAL_GATHER_LEASE_MS + 1);
		await env.patrol();
		expect(env.gathered).toEqual([]);
		expect(env.posts).toHaveLength(1);
	});

	it("何度も止まったものは、集めずにそのことを書いて出す", async () => {
		const env = setup();
		const approval = await opened(env);
		let at = NOW;
		for (let attempt = 0; attempt < MAX_APPROVAL_GATHER_ATTEMPTS; attempt++) {
			await env.store.claimGathering({
				id: approval.id,
				now: at,
				leaseUntil: at + APPROVAL_GATHER_LEASE_MS,
			});
			at += APPROVAL_GATHER_LEASE_MS + 1;
		}
		env.at(at);
		await env.desk.gather(approval.id);
		expect(env.gathered).toEqual([]);
		expect(env.posts[0].text).toContain("集める途中で何度も止まった");
	});

	it("取り下げたものは集め終えても出さない", async () => {
		const env = setup();
		const approval = await opened(env);
		const withdrawn = await env.desk.withdraw({
			id: approval.id,
			by: approval.requester,
		});
		expect(withdrawn.kind).toBe("done");
		expect(await env.desk.gather(approval.id)).toBeNull();
		expect(env.posts).toEqual([]);
	});
});

describe("送る前に直す", () => {
	it("件名や条件を直すと、前のカードのボタンを外して集め直し、新しいカードを出す", async () => {
		const env = setup();
		const approval = await opened(env);
		await env.desk.gather(approval.id);
		const outcome = await env.desk.revise({
			id: approval.id,
			by: approval.requester,
			changes: { conditions: [{ label: "金額", value: "180 万円" }] },
		});
		expect(outcome).toMatchObject({
			kind: "done",
			approval: { status: "gathering", materials: null, revision: 1 },
		});
		const old = env.edits.at(-1);
		expect(old?.messageId).toBe("M1");
		expect(old?.text).toContain("集め直している");
		expect(old?.text).not.toContain(APPROVAL_SEND_ACTION);

		const ready = await env.desk.gather(approval.id);
		expect(ready).toMatchObject({
			status: "pending",
			confirmationMessageId: "M2",
		});
		expect(env.posts[1].text).toContain("180 万円");
		expect(env.gathered).toHaveLength(2);
	});

	it("承認者や期限だけを直すと、集め直さずにカードを書き直す", async () => {
		const env = setup();
		const approval = await opened(env);
		await env.desk.gather(approval.id);
		const outcome = await env.desk.revise({
			id: approval.id,
			by: approval.requester,
			changes: { deadlineAt: NOW + 86_400_000 },
		});
		expect(outcome).toMatchObject({
			kind: "done",
			approval: { status: "pending" },
		});
		expect(env.edits.at(-1)?.text).toContain(APPROVAL_SEND_ACTION);
		expect(env.gathered).toHaveLength(1);
	});

	it("集めている途中で直したら、前の内容の材料は残さない", async () => {
		let release: () => void = () => {};
		const pending = new Promise<ApprovalMaterials>((resolve) => {
			release = () => resolve(FOUND);
		});
		const env = setup(() => pending);
		const approval = await opened(env);
		const running = env.desk.gather(approval.id);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await env.desk.revise({
			id: approval.id,
			by: approval.requester,
			changes: { subject: "サーバーとラックの発注" },
		});
		release();
		expect(await running).toBeNull();
		expect(env.posts).toEqual([]);
		expect(await env.store.find(approval.id)).toMatchObject({
			status: "gathering",
			materials: null,
		});
	});

	it("頼んだ人以外は直せず、頼んだ人を承認者にもできない", async () => {
		const env = setup();
		const approval = await opened(env);
		expect(
			await env.desk.revise({
				id: approval.id,
				by: { platform: "slack", userId: APPROVER },
				changes: { subject: "別" },
			}),
		).toEqual({ kind: "forbidden" });
		expect(
			await env.desk.revise({
				id: approval.id,
				by: approval.requester,
				changes: { approver: approval.requester },
			}),
		).toEqual({ kind: "refused", reason: "self_approval" });
	});

	it("送った後は直せない", async () => {
		const env = setup();
		const approval = await opened(env);
		await env.desk.gather(approval.id);
		await env.desk.send({ id: approval.id, by: approval.requester });
		const outcome = await env.desk.revise({
			id: approval.id,
			by: approval.requester,
			changes: { subject: "別" },
		});
		expect(outcome.kind).toBe("conflict");
	});
});
