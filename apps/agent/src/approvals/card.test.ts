import { describe, expect, it } from "vitest";
import {
	APPROVAL_APPROVE_ACTION,
	APPROVAL_DISCARD_ACTION,
	APPROVAL_REJECT_ACTION,
	APPROVAL_SEND_ACTION,
	confirmationCard,
	parseApprovalAction,
	requestCard,
	resultMessage,
} from "./card";
import type { Approval, ApprovalMaterials } from "./types";

const MATERIALS: ApprovalMaterials = {
	similarCases: {
		kind: "found",
		items: [
			{
				source: {
					title: "2025 年 [サーバー] 発注",
					url: "https://docs.example.com/a(1)",
					quote: "120 万円で発注した\n<!channel> 保守は 3 年",
				},
				outcome: "承認",
			},
		],
	},
	policies: {
		kind: "found",
		items: [
			{
				source: {
					title: "購買規程",
					url: "https://docs.example.com/rules",
					quote: "100 万円を超える発注は部長の承認が要る",
				},
			},
		],
	},
	differences: {
		kind: "found",
		items: [
			{
				aspect: "amount",
				current: "150 万円",
				other: "120 万円",
				source: {
					title: "2025 年 [サーバー] 発注",
					url: "https://docs.example.com/a(1)",
					quote: "120 万円",
				},
			},
		],
	},
};

function approval(overrides: Partial<Approval> = {}): Approval {
	return {
		id: 3,
		requester: { platform: "slack", userId: "UREQ00001" },
		approver: { platform: "slack", userId: "UAPP00001" },
		subject: "サーバーの発注",
		details: "この見積もりで発注したい",
		conditions: [{ label: "金額", value: "150 万円" }],
		deadlineAt: Date.UTC(2026, 11, 25, 9, 0),
		threadId: "slack:C0GENERAL:1700000000.000100",
		confirmationMessageId: "M1",
		requestMessageId: null,
		materials: MATERIALS,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		status: "pending",
		reason: null,
		decidedAt: null,
		requestedAt: null,
		remindersSent: 0,
		nextNudgeAt: null,
		escalatedAt: null,
		revision: 0,
		gatherAttempts: 0,
		gatherLeaseUntil: null,
		createdAt: 0,
		updatedAt: 0,
		...overrides,
	};
}

const NAMES = new Map([
	["UREQ00001", "依頼 花子"],
	["UAPP00001", "佐藤 太郎"],
]);

describe("confirmationCard", () => {
	it("件名・内容・条件・期限と、材料ごとのリンクと引用を、誰にもメンションせずに出す", () => {
		const text = JSON.stringify(
			confirmationCard({ approval: approval(), names: NAMES }),
		);
		expect(text).toContain("承認者: 佐藤 太郎");
		expect(text).toContain("件名: サーバーの発注");
		expect(text).toContain("• 金額: 150 万円");
		expect(text).toContain("12/25（金）18:00");
		expect(text).toContain(
			"[2025 年 \\\\[サーバー\\\\] 発注](https://docs.example.com/a%281%29)（承認）",
		);
		expect(text).toContain("> 120 万円で発注した");
		expect(text).toContain("> ＜!channel＞ 保守は 3 年");
		expect(text).toContain("[購買規程](https://docs.example.com/rules)");
		expect(text).toContain(
			"• 金額: 今回「150 万円」 ／ [2025 年 \\\\[サーバー\\\\] 発注](https://docs.example.com/a%281%29) では「120 万円」",
		);
		expect(text).not.toMatch(/<@[UW]|<!channel>/);
		expect(text).toContain(APPROVAL_SEND_ACTION);
		expect(text).toContain(APPROVAL_DISCARD_ACTION);
	});

	it("確認待ちでなければ、ボタンを外してどうなったかを伝える", () => {
		const cases: [Partial<Approval>, string][] = [
			[{ status: "requested", requestedAt: 1 }, "承認者に送った"],
			[{ status: "withdrawn", requestedAt: null }, "承認者には知らせていない"],
			[{ status: "withdrawn", requestedAt: 1 }, "取り下げた"],
			[{ status: "failed", requestedAt: 1 }, "承認者に送れなかった"],
		];
		for (const [state, words] of cases) {
			const text = JSON.stringify(
				confirmationCard({ approval: approval(state), names: NAMES }),
			);
			expect(text).toContain(words);
			expect(text).not.toContain(APPROVAL_SEND_ACTION);
		}
	});
});

describe("requestCard", () => {
	it("承認者にメンションし、推奨や可否の見立ての欄を持たない", () => {
		const text = JSON.stringify(
			requestCard({
				approval: approval({ status: "requested", requestedAt: 1 }),
				names: NAMES,
			}),
		);
		expect(text).toContain("<@UAPP00001>");
		expect(text).toContain("頼んだ人: 依頼 花子");
		expect(text).not.toContain("<@UREQ00001>");
		expect(text).toContain(APPROVAL_APPROVE_ACTION);
		expect(text).toContain(APPROVAL_REJECT_ACTION);
		expect(text).not.toMatch(/推奨|おすすめ|見立て|recommend/i);
	});

	it("決まったら、結果と理由を出してボタンを外す", () => {
		const text = JSON.stringify(
			requestCard({
				approval: approval({
					status: "rejected",
					requestedAt: 1,
					reason: "相見積もりが無い",
					decidedAt: Date.UTC(2026, 11, 17, 3, 0),
				}),
				names: NAMES,
			}),
		);
		expect(text).toContain("差し戻された（12/17（木）12:00）");
		expect(text).toContain("理由: 相見積もりが無い");
		expect(text).not.toContain(APPROVAL_APPROVE_ACTION);
	});
});

describe("resultMessage", () => {
	it("頼んだ人にだけメンションし、承認者は名前で書く", () => {
		const text = resultMessage({
			approval: approval({ status: "approved", requestedAt: 1, decidedAt: 1 }),
			names: NAMES,
		});
		expect(text).toBe(
			"<@UREQ00001> 「サーバーの発注」は 佐藤 太郎 が承認した。",
		);
	});
});

describe("parseApprovalAction", () => {
	it("ボタンの値を読み、壊れた値は受けない", () => {
		expect(
			parseApprovalAction(APPROVAL_APPROVE_ACTION, '{"approvalId":3}'),
		).toEqual({ kind: "approve", approvalId: 3 });
		expect(parseApprovalAction(APPROVAL_APPROVE_ACTION, "{")).toBeNull();
		expect(
			parseApprovalAction(APPROVAL_APPROVE_ACTION, '{"approvalId":"3"}'),
		).toBeNull();
		expect(parseApprovalAction("survey:send", '{"approvalId":3}')).toBeNull();
	});
});
