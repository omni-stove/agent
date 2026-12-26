import { describe, expect, it } from "vitest";
import type {
	DocumentSearchResult,
	FoundDocument,
} from "../document-search/search";
import { ReferenceReadError } from "../references/types";
import { confirmationCard, requestCard } from "./card";
import { gatherApprovalEvidence } from "./evidence";
import type {
	ApprovalEvidenceModel,
	EvidenceCandidate,
	ExtractedEvidence,
} from "./evidence-model";
import { parseApprovalMaterials } from "./materials";
import type { Approval, ApprovalMaterials } from "./types";

const THREAD_ID = "slack:C0GENERAL:1700000000.000100";

function approval(overrides: Partial<Approval> = {}): Approval {
	return {
		id: 10,
		requester: { platform: "slack", userId: "UREQ00001" },
		approver: { platform: "slack", userId: "UAPP00001" },
		subject: "サーバーの発注",
		details: "ACME 株式会社の見積もりでサーバーを発注したい",
		conditions: [
			{ label: "金額", value: "150 万円" },
			{ label: "相手先", value: "ACME 株式会社" },
		],
		deadlineAt: null,
		threadId: THREAD_ID,
		confirmationMessageId: null,
		requestMessageId: null,
		materials: null,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		status: "gathering",
		reason: null,
		decidedAt: null,
		requestedAt: null,
		remindersSent: 0,
		nextNudgeAt: null,
		escalatedAt: null,
		revision: 0,
		gatherAttempts: 1,
		gatherLeaseUntil: null,
		createdAt: 0,
		updatedAt: 0,
		...overrides,
	};
}

const PAST: Approval = approval({
	id: 3,
	subject: "サーバーの発注（2025 年）",
	details: "サーバーを発注した",
	conditions: [{ label: "金額", value: "120 万円" }],
	threadId: "slack:C0GENERAL:1600000000.000100",
	requestMessageId: "1600000001.000200",
	materials: {
		similarCases: { kind: "none", reason: "無し" },
		policies: { kind: "none", reason: "無し" },
		differences: { kind: "none", reason: "無し" },
	},
	status: "approved",
	requestedAt: 1,
	decidedAt: 2,
	reason: "予算内",
});

function document(overrides: Partial<FoundDocument> = {}): FoundDocument {
	return {
		title: "購買規程",
		url: "https://docs.google.com/document/d/rules/edit",
		modifiedTime: "2026-01-01T00:00:00Z",
		folder: { folderId: "folderRules", name: "規程" },
		excerpts: [
			"…第 5 条 100 万円を超える発注は、部長の承認を得なければならない。…",
		],
		unreadable: null,
		...overrides,
	};
}

interface FakeOptions {
	search?: (query: string) => Promise<DocumentSearchResult>;
	past?: Approval[];
	extract?: (candidates: readonly EvidenceCandidate[]) => ExtractedEvidence;
	extractFails?: boolean;
}

function deps(options: FakeOptions = {}) {
	const calls = { extract: 0, queries: [] as string[] };
	const model: ApprovalEvidenceModel = {
		async searchTerms() {
			return ["サーバー 発注", "購買規程"];
		},
		async extract(_request, candidates) {
			calls.extract++;
			if (options.extractFails) {
				throw new Error("model down");
			}
			if (options.extract !== undefined) {
				return options.extract(candidates);
			}
			return { similarCases: [], policies: [], differences: [] };
		},
	};
	return {
		calls,
		deps: {
			async searchDocuments(input: {
				query: string;
			}): Promise<DocumentSearchResult> {
				calls.queries.push(input.query);
				if (options.search !== undefined) {
					return options.search(input.query);
				}
				return { kind: "found", documents: [document()], hidden: [] };
			},
			approvals: {
				async search() {
					return options.past ?? [PAST];
				},
			},
			model,
		},
	};
}

/** The index of the candidate titled `title`. */
function numberOf(
	candidates: readonly EvidenceCandidate[],
	title: string,
): number {
	const index = candidates.findIndex((each) => each.title.includes(title));
	expect(index).toBeGreaterThanOrEqual(0);
	return index;
}

function cardText(materials: ApprovalMaterials): string {
	const input = {
		approval: approval({ status: "pending", materials }),
		names: new Map<string, string>(),
	};
	return [
		JSON.stringify(confirmationCard(input)),
		JSON.stringify(
			requestCard({
				...input,
				approval: { ...input.approval, status: "requested", requestedAt: 1 },
			}),
		),
	].join("\n");
}

describe("gatherApprovalEvidence", () => {
	it("文書に無い引用や値は捨て、文書にあるものだけを両方の値つきで残す", async () => {
		const { deps: given } = deps({
			extract: (candidates) => {
				const rules = numberOf(candidates, "購買規程");
				const past = numberOf(candidates, "過去の承認");
				return {
					similarCases: [
						{ document: past, quote: "結果: 承認" },
						{ document: rules, quote: "前回も問題なさそうだった" },
					],
					policies: [
						{
							document: rules,
							quote: "100 万円を超える発注は、部長の承認を得なければならない。",
						},
						// A past approval is never a rule.
						{ document: past, quote: "件名: サーバーの発注（2025 年）" },
						{ document: rules, quote: "承認して問題ない" },
					],
					differences: [
						{
							document: past,
							aspect: "amount",
							current: "150 万円",
							other: "120 万円",
							quote: "条件: 金額: 120 万円",
						},
						{
							document: past,
							aspect: "counterparty",
							current: "別の会社",
							other: "120 万円",
							quote: "条件: 金額: 120 万円",
						},
						{
							document: rules,
							aspect: "amount",
							current: "150 万円",
							other: "80 万円",
							quote: "第 5 条",
						},
					],
				};
			},
		});
		const materials = await gatherApprovalEvidence(given, approval());
		expect(parseApprovalMaterials(materials)).toEqual(materials);
		expect(materials.similarCases).toEqual({
			kind: "found",
			items: [
				{
					source: {
						title: "過去の承認「サーバーの発注（2025 年）」",
						url: "https://slack.com/archives/C0GENERAL/p1600000001000200?thread_ts=1600000000.000100&cid=C0GENERAL",
						quote: "結果: 承認",
					},
					outcome: "承認",
				},
			],
		});
		expect(materials.policies).toEqual({
			kind: "found",
			items: [
				{
					source: {
						title: "購買規程",
						url: "https://docs.google.com/document/d/rules/edit",
						quote: "100 万円を超える発注は、部長の承認を得なければならない。",
					},
				},
			],
		});
		expect(materials.differences).toEqual({
			kind: "found",
			items: [
				{
					aspect: "amount",
					current: "150 万円",
					other: "120 万円",
					source: expect.objectContaining({ quote: "条件: 金額: 120 万円" }),
				},
			],
		});
		const text = cardText(materials);
		expect(text).toContain("今回「150 万円」");
		expect(text).toContain("では「120 万円」");
		expect(text).not.toMatch(/問題なさそう|問題ない|推奨|おすすめ|見立て/);
	});

	it("フォルダが未登録なら、そのことを材料に書き、過去の承認は調べる", async () => {
		const { deps: given } = deps({
			search: async () => ({ kind: "no_folders" }),
			past: [],
		});
		const materials = await gatherApprovalEvidence(given, approval());
		expect(parseApprovalMaterials(materials)).not.toBeNull();
		expect(materials.policies).toEqual({
			kind: "unavailable",
			reason: expect.stringContaining("共有フォルダが登録されていない"),
		});
		expect(materials.similarCases).toEqual({
			kind: "none",
			reason: expect.stringContaining(
				"agent に残っている過去の承認に、似た案件は無かった",
			),
		});
		expect(materials.differences.kind).toBe("none");
		const text = cardText(materials);
		expect(text).toContain("調べられなかった（共有フォルダが登録されていない");
		expect(text).toContain("見つからなかった（");
	});

	it("頼んだ人が Google と連携していないことを材料に書く", async () => {
		const { deps: given, calls } = deps({
			search: async () => ({ kind: "not_linked" }),
			past: [],
		});
		const materials = await gatherApprovalEvidence(given, approval());
		expect(materials.policies).toEqual({
			kind: "unavailable",
			reason: "頼んだ人が Google と連携していない",
		});
		expect(calls.queries).toHaveLength(1);
		expect(calls.extract).toBe(0);
	});

	it("何も見つからなければ、どこを探して無かったかを書く", async () => {
		const { deps: given, calls } = deps({
			search: async () => ({ kind: "none", hidden: [] }),
			past: [],
		});
		const materials = await gatherApprovalEvidence(given, approval());
		expect(materials).toEqual({
			similarCases: {
				kind: "none",
				reason:
					"登録済みの共有フォルダの文書にも、agent に残っている過去の承認にも、似た案件は無かった",
			},
			policies: {
				kind: "none",
				reason: "登録済みの共有フォルダの文書に、関連する規程は無かった",
			},
			differences: {
				kind: "none",
				reason: "比べる案件や規程が見つからなかった",
			},
		});
		expect(calls.extract).toBe(0);
	});

	it("検索やモデルが失敗しても、調べられなかったこととして返す", async () => {
		const failingSearch = deps({
			search: async () => {
				throw new ReferenceReadError("Google の再認証が要る");
			},
			past: [],
		});
		const searched = await gatherApprovalEvidence(
			failingSearch.deps,
			approval(),
		);
		expect(searched.policies).toEqual({
			kind: "unavailable",
			reason: "共有フォルダを検索できなかった: Google の再認証が要る",
		});

		const failingModel = deps({ extractFails: true });
		const read = await gatherApprovalEvidence(failingModel.deps, approval());
		expect(read.similarCases).toEqual({
			kind: "unavailable",
			reason: "見つかった文書を読み比べられなかった",
		});
		expect(parseApprovalMaterials(read)).not.toBeNull();
	});

	it("今回の依頼そのものは過去の案件に含めない", async () => {
		const self = { ...PAST, id: 10 };
		const { deps: given } = deps({
			search: async () => ({ kind: "none", hidden: [] }),
			past: [self],
		});
		const materials = await gatherApprovalEvidence(given, approval());
		expect(materials.similarCases.kind).toBe("none");
	});
});
