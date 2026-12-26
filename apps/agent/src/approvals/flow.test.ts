import type { CardElement, ModalElement } from "chat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatIngress } from "../chat/ingress";
import { approvalTool } from "../conversation/tools/approval";
import { fakeD1 } from "../d1.test-helper";
import {
	type FakeDriveFile,
	fakeDrive,
} from "../document-search/drive.test-helper";
import { D1DocumentFolderStore } from "../document-search/store";
import { SlackPeople } from "../people/slack";
import { settingsStoreFor } from "../settings/store";
import type { ChatUser, Env, ToolContext } from "../types";
import { APPROVAL_REJECT_ACTION, APPROVAL_SEND_ACTION } from "./card";
import type {
	ApprovalEvidenceModel,
	EvidenceCandidate,
} from "./evidence-model";
import { APPROVAL_REASON_FIELD } from "./modal";
import type { ApprovalChat } from "./poster";
import {
	type ApprovalService,
	approvalServiceFor,
	approvalsTurnedOff,
	sweepApprovals,
} from "./service";

const TEAM = "T0WORK000";
const REQUESTER: ChatUser = { platform: "slack", userId: "UREQ00001" };
const APPROVER: ChatUser = { platform: "slack", userId: "UAPP00001" };
const CHANNEL = "C0GENERAL";
const THREAD_ID = `slack:${CHANNEL}:1700000000.000100`;
// Wednesday, December 16, 2026, 10:00 JST.
const NOW = Date.UTC(2026, 11, 16, 1, 0);
// Thursday, December 17, 2026, 10:00 JST: the next business day's nudge.
const NEXT_DAY = Date.UTC(2026, 11, 17, 1, 0);

const FOLDER = "application/vnd.google-apps.folder";
const DOC = "application/vnd.google-apps.document";
const FINANCE = "folderFinance0001";
const HR = "folderHr000000001";

/**
 * The requester's Drive: 経理 (registered) holds a past quote and the purchasing rules; 人事 (not registered) holds a
 * document with the same words, which Drive's search returns first.
 */
const FILES: Record<string, FakeDriveFile> = {
	[FINANCE]: { name: "経理", mimeType: FOLDER, parents: ["rootReq"] },
	[HR]: { name: "人事", mimeType: FOLDER, parents: ["rootReq"] },
	docQuote: {
		name: "2025 年のサーバー発注",
		mimeType: DOC,
		parents: [FINANCE],
		markdown: "ACME 株式会社にサーバーを発注した。\n金額は 120 万円。",
	},
	docRules: {
		name: "購買規程",
		mimeType: DOC,
		parents: [FINANCE],
		markdown:
			"第 5 条 100 万円を超える発注は、部長の承認を得なければならない。",
	},
	docOutside: {
		name: "人事の発注メモ",
		mimeType: DOC,
		parents: [HR],
		markdown: "発注の権限は人事部長にある。",
	},
};

const OUTSIDE = ["人事の発注メモ", "docOutside", "発注の権限は人事部長にある"];

/** A model that picks out every case and rule it is shown, and also quotes the document outside the folders. */
const model: ApprovalEvidenceModel = {
	searchTerms: async () => ["発注"],
	extract: async (_request, candidates: readonly EvidenceCandidate[]) => {
		const index = (title: string) =>
			candidates.findIndex((each) => each.title === title);
		const quote = index("2025 年のサーバー発注");
		const rules = index("購買規程");
		return {
			similarCases: [{ document: quote, quote: "金額は 120 万円。" }],
			policies: [
				{ document: rules, quote: "発注の権限は人事部長にある。" },
				{
					document: rules,
					quote: "100 万円を超える発注は、部長の承認を得なければならない。",
				},
			],
			differences: [
				{
					document: quote,
					aspect: "amount",
					current: "150 万円",
					other: "120 万円",
					quote: "金額は 120 万円。",
				},
			],
		};
	},
};

/** Slack's Web API answering `users.list` with the requester and the approver, who has never used the agent. */
const slackApi = (async (input: RequestInfo | URL) => {
	const method = new URL(String(input)).pathname.split("/").at(-1);
	if (method !== "users.list") {
		throw new Error(`Slack is not asked ${method} here`);
	}
	const member = (id: string, name: string, username: string) => ({
		id,
		name: username,
		team_id: TEAM,
		real_name: name,
		profile: { display_name: name, real_name: name },
	});
	return Response.json({
		ok: true,
		members: [
			member(REQUESTER.userId, "依頼 花子", "hanako"),
			member(APPROVER.userId, "佐藤 太郎", "sato"),
		],
	});
}) as typeof fetch;

interface Post {
	kind: "thread" | "edit";
	messageId: string;
	text: string;
}

let env: Env;
let clock: number;
let posts: Post[];
let told: string[];
let gathering: Promise<unknown>[];
let service: ApprovalService;
let drive: ReturnType<typeof fakeDrive>;

beforeEach(async () => {
	const { db } = fakeD1();
	env = { DB: db, SLACK_BOT_TOKEN: "xoxb-test" } as unknown as Env;
	clock = NOW;
	posts = [];
	told = [];
	gathering = [];
	const chat: ApprovalChat = {
		postInThread: async (_threadId, message) => {
			const messageId = `17000000${String(posts.length + 1).padStart(2, "0")}.000001`;
			posts.push({ kind: "thread", messageId, text: textOf(message) });
			return messageId;
		},
		edit: async (_threadId, messageId, card) => {
			posts.push({ kind: "edit", messageId, text: textOf(card) });
		},
	};
	const folders = new D1DocumentFolderStore(db, "slack", () => clock);
	await folders.add(
		{ folderId: FINANCE, name: "経理", driveId: null },
		{ platform: "slack", userId: "UADMIN000" },
		20,
	);
	drive = fakeDrive({
		files: FILES,
		searchResults: ["docOutside", "docQuote", "docRules"],
		tokens: { [REQUESTER.userId]: "tok-req" },
	});
	service = approvalServiceFor(env, chat, {
		now: () => clock,
		model,
		documents: { folders, tokens: drive.tokens, fetch: drive.fetch },
		people: new SlackPeople({
			botToken: "xoxb-test",
			slackTeam: async () => TEAM,
			allowGuests: async () => false,
			fetch: slackApi,
			now: () => clock,
			cache: new Map(),
		}),
	});
});

function textOf(message: CardElement | { markdown: string }): string {
	return "markdown" in message ? message.markdown : JSON.stringify(message);
}

/** The conversation's `approval` over the deployment's approvals, as a thread's Agent builds it. */
function tool() {
	return approvalTool({
		desk: service.desk,
		approvals: service.store,
		people: service.people,
		names: service.names,
		check: async () => ({ ok: true }),
		startGathering: (approvalId) => {
			gathering.push(service.desk.gather(approvalId));
		},
		now: () => clock,
	});
}

async function ask() {
	const output = await tool().run(
		{
			operation: "create",
			approver: { name: "佐藤 太郎" },
			subject: "サーバーの発注",
			details: "ACME 株式会社の見積もりでサーバーを発注したい",
			conditions: [
				{ label: "金額", value: "150 万円" },
				{ label: "相手先", value: "ACME 株式会社" },
			],
		},
		{
			threadId: THREAD_ID,
			user: REQUESTER,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		} as unknown as ToolContext,
	);
	await Promise.all(gathering.splice(0));
	if (output.status !== "created") {
		throw new Error(`not created: ${output.status}`);
	}
	return output.approval_id;
}

/** The ingress that the cards' buttons and the decision modal reach, as the ingress Agent builds it. */
function ingress() {
	const settings = settingsStoreFor(env);
	return new ChatIngress({
		threads: async () => {
			throw new Error("no thread's Agent is reached");
		},
		poster: () => {
			throw new Error("nothing is posted outside the press");
		},
		approvals: () => ({
			desk: service.desk,
			store: service.store,
			turnedOff: (approval) => approvalsTurnedOff(settings, approval),
		}),
	});
}

async function press(actionId: string, approvalId: number, user: ChatUser) {
	const modals: ModalElement[] = [];
	await ingress().action({
		actionId,
		value: JSON.stringify({ approvalId }),
		user: { userId: user.userId },
		threadId: THREAD_ID,
		messageId: "1700000001.000001",
		adapter: { name: "slack", editMessage: vi.fn(async () => undefined) },
		thread: {
			post: vi.fn(async () => undefined),
			postEphemeral: async (_userId: string, message: string) => {
				told.push(message);
				return undefined;
			},
		},
		openModal: async (modal: ModalElement) => {
			modals.push(modal);
		},
	} as unknown as Parameters<ChatIngress["action"]>[0]);
	return modals;
}

function everything(): string {
	return [...posts.map((post) => post.text), ...told].join("\n");
}

describe("社内承認の通しの流れ", () => {
	it("頼む・材料が付く・送る・催促・差し戻し・結果までを Slack と Drive の偽の API で通す", async () => {
		const id = await ask();

		// The confirmation card, with the materials from the registered folder, mentions no one.
		expect(posts).toHaveLength(1);
		const confirmation = posts[0].text;
		expect(confirmation).toContain(APPROVAL_SEND_ACTION);
		expect(confirmation).toContain("2025 年のサーバー発注");
		expect(confirmation).toContain(
			"https://docs.google.com/document/d/docQuote/edit",
		);
		expect(confirmation).toContain("金額は 120 万円。");
		expect(confirmation).toContain(
			"100 万円を超える発注は、部長の承認を得なければならない。",
		);
		expect(confirmation).toContain("150 万円");
		expect(confirmation).not.toMatch(/<@[UW]/);

		// The approver hears of it only from 送る, and only the requester's press sends it.
		await press(APPROVAL_SEND_ACTION, id, APPROVER);
		expect(told).toEqual(["頼んだ人だけが送ったり取り下げたりできる。"]);
		expect(posts.filter((post) => post.kind === "thread")).toHaveLength(1);
		await press(APPROVAL_SEND_ACTION, id, REQUESTER);
		const request = posts.filter((post) => post.kind === "thread")[1];
		expect(request.text).toContain(`<@${APPROVER.userId}>`);
		expect(request.text).toContain(APPROVAL_REJECT_ACTION);
		expect(request.text).toContain("金額は 120 万円。");

		// The next business day's sweep reminds the approver.
		clock = NEXT_DAY;
		const report = await sweepApprovals(
			service,
			settingsStoreFor(env),
			() => clock,
		);
		expect(report).toMatchObject({ reminded: 1, failed: 0 });
		const reminder = posts.filter((post) => post.kind === "thread")[2];
		expect(reminder.text).toContain(`<@${APPROVER.userId}>`);
		expect(reminder.text).toContain("催促 1/3 回目");

		// 差し戻し opens the reason modal for the approver, who has never used the agent.
		const modals = await press(APPROVAL_REJECT_ACTION, id, APPROVER);
		expect(modals).toHaveLength(1);
		const { privateMetadata } = modals[0];
		expect(
			await ingress().submitApprovalDecision({
				privateMetadata,
				values: { [APPROVAL_REASON_FIELD]: "" },
				user: { userId: APPROVER.userId },
			}),
		).toEqual({
			action: "errors",
			errors: { [APPROVAL_REASON_FIELD]: "差し戻しには理由を書いて。" },
		});
		expect(
			await ingress().submitApprovalDecision({
				privateMetadata,
				values: { [APPROVAL_REASON_FIELD]: "相見積もりを取ってから" },
				user: { userId: APPROVER.userId },
			}),
		).toBeUndefined();

		const result = posts.filter((post) => post.kind === "thread")[3];
		expect(result.text).toContain(`<@${REQUESTER.userId}>`);
		expect(result.text).toContain("差し戻した");
		expect(result.text).toContain("理由: 相見積もりを取ってから");
		expect(await service.store.find(id)).toMatchObject({
			status: "rejected",
			reason: "相見積もりを取ってから",
		});

		// Decided, it is no longer reminded.
		clock = Date.UTC(2026, 11, 18, 1, 0);
		const later = await sweepApprovals(
			service,
			settingsStoreFor(env),
			() => clock,
		);
		expect(later).toMatchObject({ reminded: 0, escalated: 0 });
	});

	it("登録したフォルダの外の文書は、Drive が返しても、モデルが引いても、どの投稿にも出ない", async () => {
		const id = await ask();
		await press(APPROVAL_SEND_ACTION, id, REQUESTER);
		clock = NEXT_DAY;
		await sweepApprovals(service, settingsStoreFor(env), () => clock);
		const modals = await press(APPROVAL_REJECT_ACTION, id, APPROVER);
		const { privateMetadata } = modals[0];
		await ingress().submitApprovalDecision({
			privateMetadata,
			values: { [APPROVAL_REASON_FIELD]: "相見積もりを取ってから" },
			user: { userId: APPROVER.userId },
		});

		expect(posts.length).toBeGreaterThan(3);
		const text = everything();
		for (const word of OUTSIDE) {
			expect(text).not.toContain(word);
		}
		expect(
			drive.calls.some((url) => url.pathname.includes("docOutside/export")),
		).toBe(false);
	});

	it("承認を止めたチャンネルでは、確認カードの［送る］が送らず、巡回も集めず催促しない", async () => {
		const settings = settingsStoreFor(env);
		const id = await ask();
		await press(APPROVAL_SEND_ACTION, id, REQUESTER);
		const asked = posts.filter((post) => post.kind === "thread").length;

		await settings.setChannelDisabledTools(
			{ platform: "slack", channelId: CHANNEL },
			["approvals"],
			"UADMIN000",
		);
		clock = NEXT_DAY;
		const report = await sweepApprovals(service, settings, () => clock);
		expect(report).toMatchObject({ reminded: 0, dropped: 1, failed: 0 });
		expect(posts.filter((post) => post.kind === "thread")).toHaveLength(asked);

		// One still being asked for there is withdrawn by the sweep, with nothing posted.
		const other = await service.desk.open({
			requester: REQUESTER,
			approver: APPROVER,
			subject: "モニターの購入",
			details: "モニターを 2 台買いたい",
			conditions: [],
			deadlineAt: null,
			threadId: THREAD_ID,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		});
		if (other.kind !== "done") {
			throw new Error(other.kind);
		}
		clock += 10 * 60 * 1000;
		const again = await sweepApprovals(service, settings, () => clock);
		expect(again).toMatchObject({ gathered: 0, dropped: 1 });
		expect(await service.store.find(other.approval.id)).toMatchObject({
			status: "withdrawn",
		});
		expect(posts.filter((post) => post.kind === "thread")).toHaveLength(asked);

		// Pressing 送る on a card left from before sends nothing.
		const pending = await service.desk.open({
			requester: REQUESTER,
			approver: APPROVER,
			subject: "椅子の購入",
			details: "椅子を 1 脚買いたい",
			conditions: [],
			deadlineAt: null,
			threadId: THREAD_ID,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		});
		if (pending.kind !== "done") {
			throw new Error(pending.kind);
		}
		await service.desk.gather(pending.approval.id);
		await press(APPROVAL_SEND_ACTION, pending.approval.id, REQUESTER);
		expect(told.at(-1)).toBe(
			"このチャンネルでは社内承認が止められているので、送らなかった。管理者に使えるようにしてもらって。",
		);
		expect(await service.store.find(pending.approval.id)).toMatchObject({
			status: "pending",
		});
	});
});
