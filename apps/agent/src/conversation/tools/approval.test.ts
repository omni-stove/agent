import { describe, expect, it } from "vitest";
import { StoreApprovalDesk } from "../../approvals/desk";
import { type ApprovalChat, ChatApprovalPoster } from "../../approvals/poster";
import { D1ApprovalStore } from "../../approvals/store";
import { fakeD1 } from "../../d1.test-helper";
import type { Lookup, SlackPerson } from "../../people/slack";
import type { RelayChannelVerdict } from "../../relays/channels";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { type ApprovalInput, approvalTool } from "./approval";

const requester: ChatUser = { platform: "slack", userId: "UREQ00001" };
const THREAD_ID = "slack:C0GENERAL:1700000000.000100";
// Wednesday, December 16, 2026, 10:00 JST.
const NOW = Date.UTC(2026, 11, 16, 1, 0);

function person(userId: string, realName: string): SlackPerson {
	return {
		userId,
		displayName: realName,
		realName,
		username: userId.toLowerCase(),
		title: null,
		guest: false,
	};
}

const SATO_TARO = person("USATO0001", "佐藤 太郎");
const SATO_JIRO = person("USATO0002", "佐藤 次郎");
const SELF = person(requester.userId, "依頼 花子");

function setup(
	options: { verdict?: RelayChannelVerdict; lookup?: Lookup<SlackPerson> } = {},
) {
	const { db } = fakeD1();
	const store = new D1ApprovalStore(db, () => NOW);
	const posts: string[] = [];
	const chat: ApprovalChat = {
		async postInThread(_threadId, message) {
			posts.push(JSON.stringify(message));
			return `M${posts.length}`;
		},
		async edit() {},
	};
	const desk = new StoreApprovalDesk({
		store,
		poster: new ChatApprovalPoster(chat),
		names: { names: async () => new Map([[SATO_TARO.userId, "佐藤 太郎"]]) },
		gatherer: async () => ({
			similarCases: { kind: "none", reason: "無かった" },
			policies: {
				kind: "unavailable",
				reason: "共有フォルダが登録されていない",
			},
			differences: {
				kind: "none",
				reason: "比べる案件や規程が見つからなかった",
			},
		}),
		now: () => NOW,
	});
	const started: number[] = [];
	const lookups: string[] = [];
	const tool = approvalTool({
		desk,
		approvals: store,
		people: {
			async findPerson(query) {
				lookups.push(query.name);
				if (options.lookup !== undefined) {
					return options.lookup;
				}
				if (query.name === "佐藤") {
					return {
						status: "candidates",
						candidates: [SATO_TARO, SATO_JIRO],
						more: false,
						truncated: false,
					};
				}
				if (query.name === "佐藤 太郎" || query.name === SATO_TARO.userId) {
					return { status: "found", found: SATO_TARO };
				}
				if (query.name === "自分") {
					return { status: "found", found: SELF };
				}
				return { status: "not_found", near: [], truncated: false };
			},
		},
		names: { names: async () => new Map([[SATO_TARO.userId, "佐藤 太郎"]]) },
		check: async () => options.verdict ?? { ok: true },
		startGathering: (id) => {
			started.push(id);
		},
		now: () => NOW,
	});
	return {
		store,
		desk,
		posts,
		started,
		lookups,
		run: (input: ApprovalInput) =>
			tool.run(input, {
				threadId: THREAD_ID,
				user: requester,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as unknown as ToolContext),
	};
}

async function refusal(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(ToolError);
	return error as ToolError;
}

const CREATE: ApprovalInput = {
	operation: "create",
	approver: { name: "佐藤 太郎" },
	subject: "サーバーの発注",
	details: "この見積もりで発注したい",
	conditions: [
		{ label: "金額", value: "150 万円" },
		{ label: "相手先", value: "ACME 株式会社" },
	],
	deadline: "2026-12-25",
};

describe("approval", () => {
	it("create は依頼を記録して材料集めを始め、その場ではカードを出さない", async () => {
		const env = setup();
		const output = await env.run(CREATE);
		expect(output).toMatchObject({ status: "created" });
		if (output.status !== "created") {
			throw new Error("not created");
		}
		expect(env.started).toEqual([output.approval_id]);
		expect(env.posts).toEqual([]);
		expect(await env.store.find(output.approval_id)).toMatchObject({
			status: "gathering",
			approver: { userId: SATO_TARO.userId },
			subject: "サーバーの発注",
			conditions: CREATE.conditions,
			deadlineAt: Date.UTC(2026, 11, 25, 9, 0),
		});
		expect(output.reply).toContain("確認カードを出す");
	});

	it("承認者の候補が複数なら、作らずに候補を返して聞き返させる", async () => {
		const env = setup();
		const output = await env.run({ ...CREATE, approver: { name: "佐藤" } });
		expect(output).toEqual({
			status: "ask_approver",
			name: "佐藤",
			reason: "ambiguous",
			candidates: [
				{
					id: SATO_TARO.userId,
					name: "佐藤 太郎",
					note: "佐藤 太郎 / usato0001",
				},
				{
					id: SATO_JIRO.userId,
					name: "佐藤 次郎",
					note: "佐藤 次郎 / usato0002",
				},
			],
			more: false,
			list_cut: false,
		});
		expect(env.started).toEqual([]);
		const listed = await env.store.inThread({ threadId: THREAD_ID, limit: 10 });
		expect(listed).toEqual([]);
	});

	it("承認者が無い・見つからないときも聞き返す", async () => {
		const env = setup();
		const { approver: _, ...withoutApprover } = CREATE;
		expect(await env.run(withoutApprover)).toMatchObject({
			status: "ask_approver",
			reason: "missing",
		});
		expect(
			await env.run({ ...CREATE, approver: { name: "存在しない人" } }),
		).toMatchObject({ status: "ask_approver", reason: "not_found" });
		expect(env.started).toEqual([]);
	});

	it("頼んだ人を承認者にはしない", async () => {
		const env = setup();
		const error = await refusal(
			env.run({ ...CREATE, approver: { name: "自分" } }),
		);
		expect(error.message).toContain("頼んだ人を承認者にはできない");
		expect(env.started).toEqual([]);
	});

	it("人事・給与の承認は、公開チャンネルに出ることを伝えて作らない", async () => {
		const env = setup();
		const error = await refusal(
			env.run({
				...CREATE,
				subject: "来期の昇給",
				details: "給与テーブルを改定したい",
			}),
		);
		expect(error.final).toBe(true);
		expect(error.message).toContain("このチャンネルの全員に見える");
		expect(env.lookups).toEqual([]);
		expect(env.started).toEqual([]);
	});

	it("公開チャンネルでなければ作らない", async () => {
		const env = setup({ verdict: { ok: false, reason: "private" } });
		const error = await refusal(env.run(CREATE));
		expect(error.final).toBe(true);
		expect(env.started).toEqual([]);
	});

	it("承認と差し戻しは operation に無い", async () => {
		const env = setup();
		for (const operation of ["approve", "reject"]) {
			const error = await refusal(
				env.run({ operation } as unknown as ApprovalInput),
			);
			expect(error.message).toContain("カードのボタン");
		}
	});

	it("revise で内容を直すと集め直し、status と withdraw で見て取り下げられる", async () => {
		const env = setup();
		const created = await env.run(CREATE);
		if (created.status !== "created") {
			throw new Error("not created");
		}
		await env.desk.gather(created.approval_id);
		expect(env.posts).toHaveLength(1);

		const revised = await env.run({
			operation: "revise",
			conditions: [{ label: "金額", value: "180 万円" }],
		});
		expect(revised).toMatchObject({ status: "regathering" });
		expect(env.started).toEqual([created.approval_id, created.approval_id]);

		const report = await env.run({ operation: "status" });
		expect(report).toMatchObject({
			status: "report",
			approval: {
				approval_id: created.approval_id,
				status: "判断材料を集めている",
				approver: "佐藤 太郎",
			},
		});
		expect(JSON.stringify(report)).not.toMatch(/<@|@/);

		expect(await env.run({ operation: "withdraw" })).toMatchObject({
			status: "withdrawn",
		});
		expect(await env.store.find(created.approval_id)).toMatchObject({
			status: "withdrawn",
		});
	});

	it("期限だけを直すとカードを書き直し、集め直さない", async () => {
		const env = setup();
		const created = await env.run(CREATE);
		if (created.status !== "created") {
			throw new Error("not created");
		}
		await env.desk.gather(created.approval_id);
		expect(
			await env.run({ operation: "revise", deadline: "none" }),
		).toMatchObject({ status: "revised" });
		expect(env.started).toEqual([created.approval_id]);
		expect(await env.store.find(created.approval_id)).toMatchObject({
			deadlineAt: null,
			status: "pending",
		});
	});

	it("Slack の利用者を読めなければ、作らずに理由を返す", async () => {
		const env = setup({
			lookup: {
				status: "unreadable",
				reason: { kind: "missing_scope", scope: "users:read" },
			},
		});
		const error = await refusal(env.run(CREATE));
		expect(error.final).toBe(true);
		expect(error.message).toContain("users:read");
	});
});
