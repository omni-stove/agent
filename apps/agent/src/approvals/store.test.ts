import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { D1ApprovalStore } from "./store";
import type { ApprovalMaterials, NewApproval } from "./types";

const REQUESTER = "UREQ00001";
const APPROVER = "UAPP00001";
const NOW = Date.UTC(2026, 11, 16, 1, 0);

const MATERIALS: ApprovalMaterials = {
	similarCases: {
		kind: "found",
		items: [
			{
				source: {
					title: "2025 年の発注稟議",
					url: "https://docs.example.com/a",
					quote: "120 万円で発注した",
				},
				outcome: "承認",
			},
		],
	},
	policies: { kind: "none", reason: "登録された共有フォルダに該当なし" },
	differences: { kind: "unavailable", reason: "比べる過去の案件が無い" },
};

function newApproval(overrides: Partial<NewApproval> = {}): NewApproval {
	return {
		requester: { platform: "slack", userId: REQUESTER },
		approver: { platform: "slack", userId: APPROVER },
		subject: "サーバーの発注",
		details: "この見積もりで発注したい",
		conditions: [
			{ label: "金額", value: "150 万円" },
			{ label: "相手先", value: "ACME 株式会社" },
		],
		deadlineAt: null,
		threadId: "slack:C0GENERAL:1700000000.000100",
		materials: MATERIALS,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		...overrides,
	};
}

function setup() {
	const { db, sqlite } = fakeD1();
	let now = NOW;
	const store = new D1ApprovalStore(db, () => now);
	return {
		store,
		sqlite,
		at: (time: number) => {
			now = time;
		},
	};
}

describe("D1ApprovalStore", () => {
	it("確認待ちで作り、条件と判断材料をそのまま読み戻す", async () => {
		const { store } = setup();
		const created = await store.create(newApproval());
		expect(created.status).toBe("pending");
		expect(created.requestedAt).toBeNull();
		expect(await store.find(created.id)).toEqual(created);
		expect(created.conditions).toEqual(newApproval().conditions);
		expect(created.materials).toEqual(MATERIALS);
	});

	it("頼んだ人を承認者にはできない", async () => {
		const { store, sqlite } = setup();
		await expect(
			store.create(
				newApproval({ approver: { platform: "slack", userId: REQUESTER } }),
			),
		).rejects.toThrow();
		expect(() =>
			sqlite.exec(
				`INSERT INTO approvals (platform, requester_id, approver_id, subject, details, thread_id, materials, locale,
					time_zone, created_at, updated_at)
				VALUES ('slack', 'U1', 'U1', 's', 'd', 't', '{}', 'ja', 'Asia/Tokyo', 0, 0)`,
			),
		).toThrow();
	});

	it("リンクの無い判断材料や、空の理由の『見つからなかった』は受けない", async () => {
		const { store } = setup();
		const source = { title: "規程", url: "javascript:x", quote: "q" };
		const policies = { kind: "found" as const, items: [{ source }] };
		await expect(
			store.create(newApproval({ materials: { ...MATERIALS, policies } })),
		).rejects.toThrow();
		await expect(
			store.create(
				newApproval({
					materials: { ...MATERIALS, policies: { kind: "none", reason: " " } },
				}),
			),
		).rejects.toThrow();
	});

	it("送るのは確認待ちから 1 度だけ", async () => {
		const { store } = setup();
		const { id } = await store.create(newApproval());
		const [first, second] = await Promise.all([
			store.request({ id, nextNudgeAt: NOW + 1 }),
			store.request({ id, nextNudgeAt: NOW + 1 }),
		]);
		expect(first?.status).toBe("requested");
		expect(second).toBeNull();
	});

	it("決められるのは承認者だけで、差し戻しは理由が要り、同時に押しても 1 度だけ決まる", async () => {
		const { store } = setup();
		const { id } = await store.create(newApproval());
		await store.request({ id, nextNudgeAt: NOW + 1 });
		expect(
			await store.decide({
				id,
				approverId: REQUESTER,
				decision: "approved",
				reason: null,
			}),
		).toBeNull();
		expect(
			await store.decide({
				id,
				approverId: APPROVER,
				decision: "rejected",
				reason: "  ",
			}),
		).toBeNull();
		const results = await Promise.all([
			store.decide({
				id,
				approverId: APPROVER,
				decision: "rejected",
				reason: "相見積もりが無い",
			}),
			store.decide({
				id,
				approverId: APPROVER,
				decision: "approved",
				reason: null,
			}),
		]);
		expect(results.filter((each) => each !== null)).toHaveLength(1);
		const decided = await store.find(id);
		expect(decided).toMatchObject({
			status: "rejected",
			reason: "相見積もりが無い",
			decidedAt: NOW,
			nextNudgeAt: null,
		});
	});

	it("催促は 3 回まで数え、その次は頼んだ人への知らせにして止まる", async () => {
		const { store, at } = setup();
		const { id } = await store.create(newApproval());
		let due = NOW + 1000;
		await store.request({ id, nextNudgeAt: due });
		const nudges: string[] = [];
		for (let step = 0; step < 5; step++) {
			at(due);
			const taken = await store.takeNudge({
				id,
				dueAt: due,
				nextAt: due + 1000,
				now: due,
			});
			if (taken === null) {
				break;
			}
			nudges.push(taken.nudge);
			expect(
				await store.takeNudge({ id, dueAt: due, nextAt: due + 1000, now: due }),
			).toBeNull();
			due += 1000;
		}
		expect(nudges).toEqual(["reminder", "reminder", "reminder", "escalation"]);
		const approval = await store.find(id);
		expect(approval).toMatchObject({ remindersSent: 3, nextNudgeAt: null });
		const later = await store.nudgesDue({ now: due + 10_000, limit: 10 });
		expect(later).toEqual([]);
	});

	it("期限前の催促は取らない", async () => {
		const { store } = setup();
		const { id } = await store.create(newApproval());
		await store.request({ id, nextNudgeAt: NOW + 1000 });
		expect(
			await store.takeNudge({ id, dueAt: NOW + 1000, nextAt: 0, now: NOW }),
		).toBeNull();
	});

	it("決まったものだけを、件名・条件・結果・理由で探せる", async () => {
		const { store, at } = setup();
		const decide = async (
			input: Partial<NewApproval>,
			decision: "approved" | "rejected",
			reason: string | null,
			time: number,
		) => {
			const { id } = await store.create(newApproval(input));
			await store.request({ id, nextNudgeAt: NOW + 1 });
			at(time);
			await store.decide({ id, approverId: APPROVER, decision, reason });
			return id;
		};
		const server = await decide({}, "approved", null, NOW + 1);
		const laptop = await decide(
			{
				subject: "ノート PC の購入",
				conditions: [{ label: "相手先", value: "Example 商事" }],
			},
			"rejected",
			"予算超過",
			NOW + 2,
		);
		await store.create(newApproval({ subject: "未送信のサーバー" }));

		const ids = async (query: string, decision?: "approved" | "rejected") =>
			(await store.search({ query, decision, limit: 10 })).map(
				(approval) => approval.id,
			);
		expect(await ids("")).toEqual([laptop, server]);
		expect(await ids("サーバー")).toEqual([server]);
		expect(await ids("acme")).toEqual([server]);
		expect(await ids("金額 150")).toEqual([server]);
		expect(await ids("予算")).toEqual([laptop]);
		expect(await ids("", "rejected")).toEqual([laptop]);
		expect(await ids("100%")).toEqual([]);
	});

	it("承認者へのカードが記録されないまま残ったものを拾い、失敗にできる", async () => {
		const { store } = setup();
		const { id } = await store.create(newApproval());
		await store.request({ id, nextNudgeAt: NOW + 1 });
		expect(
			(await store.unposted({ before: NOW, limit: 10 })).map((a) => a.id),
		).toEqual([id]);
		expect(await store.fail(id)).toMatchObject({
			status: "failed",
			nextNudgeAt: null,
		});

		const posted = await store.create(newApproval());
		await store.request({ id: posted.id, nextNudgeAt: NOW + 1 });
		await store.setRequestMessage({ id: posted.id, messageId: "M1" });
		expect(await store.fail(posted.id)).toBeNull();
	});
});
