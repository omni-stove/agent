import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
	type ChecklistActionDeps,
	handleChecklistAction,
} from "../../checklists/actions";
import {
	CHECKLIST_CONFIRM_ACTION,
	CHECKLIST_DISCARD_ACTION,
} from "../../checklists/card";
import { D1ChecklistDraftStore } from "../../checklists/drafts";
import type { ChecklistPoster } from "../../checklists/ports";
import { D1ChecklistStore } from "../../checklists/store";
import { fakeD1 } from "../../d1.test-helper";
import type {
	Lookup,
	NameQuery,
	SlackChannel,
	SlackMembers,
	SlackPerson,
} from "../../people/slack";
import type { ChatUser, ToolContext } from "../../types";
import {
	type ChecklistInput,
	type ChecklistOutput,
	type ChecklistToolDeps,
	checklistTool,
} from "./checklist";
import { checklistToolWords } from "./checklist-messages";

// Wednesday, November 11, 2026, 10:00 JST.
const NOW = Date.parse("2026-11-11T10:00+09:00");
const THREAD = "slack:CTHREAD00:1700000000.000001";
const CARD_ID = "1700000000.000100";
const ADMIN: ChatUser = { platform: "slack", userId: "UADMIN000" };
const MEMBER: ChatUser = { platform: "slack", userId: "UMEMBER00" };
const words = checklistToolWords("ja");

const sato: SlackPerson = {
	userId: "USATO0000",
	displayName: "sato",
	realName: "佐藤 花子",
	username: "sato",
	title: "総務",
	guest: false,
};

const suzuki1: SlackPerson = {
	userId: "USUZUKI01",
	displayName: "suzuki",
	realName: "鈴木 一郎",
	username: "suzuki",
	title: "開発",
	guest: false,
};

const suzuki2: SlackPerson = {
	...suzuki1,
	userId: "USUZUKI02",
	realName: "鈴木 次郎",
};

const onboarding: SlackChannel & SlackMembers = {
	channelId: "CONBOARD0",
	name: "onboarding",
	purpose: "入社の手続き",
	members: [],
	excludedMembers: false,
	membersIncomplete: false,
};

type PersonLookup = Lookup<SlackPerson>;
type ChannelLookup = Lookup<SlackChannel & SlackMembers, SlackChannel>;
type PostInThread = (threadId: string, message: unknown) => Promise<string>;
type EditMessage = (
	threadId: string,
	messageId: string,
	card: unknown,
) => Promise<unknown>;
type Refresh = NonNullable<ChecklistPoster["refresh"]>;

const notFound = () => ({
	status: "not_found" as const,
	near: [],
	truncated: false,
});

let clock: number;
let store: D1ChecklistStore;
let drafts: D1ChecklistDraftStore;
let postInThread: Mock<PostInThread>;
let refresh: Mock<Refresh>;
let deps: ChecklistToolDeps;
let actionDeps: ChecklistActionDeps;

beforeEach(() => {
	const { db } = fakeD1();
	clock = NOW;
	store = new D1ChecklistStore(db, () => clock);
	drafts = new D1ChecklistDraftStore(db, () => clock);
	postInThread = vi.fn<PostInThread>(async () => CARD_ID);
	refresh = vi.fn<Refresh>(async () => undefined);
	const people = new Map<string, PersonLookup>([
		["佐藤", { status: "found", found: sato }],
		["USATO0000", { status: "found", found: sato }],
		[
			"鈴木",
			{
				status: "candidates",
				candidates: [suzuki1, suzuki2],
				more: false,
				truncated: false,
			},
		],
	]);
	const channels = new Map<string, ChannelLookup>([
		["onboarding", { status: "found", found: onboarding }],
		["CONBOARD0", { status: "found", found: onboarding }],
	]);
	const poster: ChecklistPoster = {
		postStarted: async ({ run }) => ({
			messageId: `${run.id}.0`,
			threadId: `slack:CONBOARD0:${run.id}.0`,
		}),
		remind: async () => undefined,
		postCompleted: async () => undefined,
		refresh,
	};
	const admins = async (user: ChatUser) => user.userId === ADMIN.userId;
	const names = async (ids: readonly string[]) =>
		new Map(ids.map((id) => [id, id === sato.userId ? "佐藤 花子" : id]));
	deps = {
		store,
		drafts,
		poster,
		chat: { postInThread },
		people: {
			findPerson: async (query: NameQuery) =>
				people.get(query.name) ?? notFound(),
			findChannelOnly: async (query: NameQuery) =>
				channels.get(query.name) ?? notFound(),
			channelNamesById: async () => new Map<string, string>(),
		},
		names,
		admins,
	};
	actionDeps = {
		store,
		poster,
		conditionMet: async () => false,
		now: () => clock,
		drafts,
		admins,
		names,
	};
});

const context = (user: ChatUser) =>
	({
		threadId: THREAD,
		user,
		locale: "ja",
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

function run(input: Partial<ChecklistInput>, user: ChatUser = ADMIN) {
	return checklistTool(deps).run(
		{ operation: "register", ...input } as ChecklistInput,
		context(user),
	);
}

const registration: Partial<ChecklistInput> = {
	operation: "register",
	name: "入社の手続き",
	trigger: { kind: "team_join" },
	channel: "onboarding",
	steps: [
		{
			text: "PC を受け取る",
			assignee: { kind: "joiner" },
			due_business_days: 1,
		},
		{ text: "アカウントを作る", assignee: { kind: "person", name: "佐藤" } },
	],
};

function press(user: ChatUser, actionId: string, draftId: number) {
	const kind = actionId === CHECKLIST_CONFIRM_ACTION ? "confirm" : "discard";
	const event = {
		actionId,
		value: JSON.stringify({ kind, draftId }),
		user: { userId: user.userId },
		threadId: THREAD,
		messageId: CARD_ID,
		adapter: {
			name: "slack",
			editMessage: vi.fn<EditMessage>(async () => undefined),
		},
		thread: {
			post: vi.fn(async () => undefined),
			postEphemeral: vi.fn(async () => undefined),
		},
	};
	return { event, handled: handleChecklistAction(event, actionDeps) };
}

/** The card a press rewrote its message as, as JSON. */
function rewritten(pressed: ReturnType<typeof press>): string {
	return JSON.stringify(pressed.event.adapter.editMessage.mock.calls[0]?.[2]);
}

function draftIdOf(output: ChecklistOutput): number {
	if (output.status !== "drafted") {
		throw new Error(`nothing was drafted: ${output.status}`);
	}
	return output.draft_id;
}

describe("register", () => {
	it("管理者でない人は登録できず、確認カードも出ない", async () => {
		await expect(run(registration, MEMBER)).rejects.toThrow(words.notAdmin);
		expect(postInThread).not.toHaveBeenCalled();
		expect(await store.listTemplates("slack")).toEqual([]);
	});

	it("確認カードを出すだけで、管理者がボタンを押すまでテンプレートは有効にならない", async () => {
		const draftId = draftIdOf(await run(registration));
		expect(postInThread).toHaveBeenCalledOnce();
		const [threadId, card] = postInThread.mock.calls[0] ?? [];
		expect(threadId).toBe(THREAD);
		const text = JSON.stringify(card);
		expect(text).toContain("このチェックリストを登録する？");
		expect(text).toContain("PC を受け取る");
		expect(text).toContain("担当 佐藤 花子");
		expect(text).not.toContain("<@USATO0000>");
		expect(text).toContain(CHECKLIST_CONFIRM_ACTION);
		expect(await store.listTemplates("slack")).toEqual([]);
		expect(
			await store.templatesByTrigger({ platform: "slack", kind: "team_join" }),
		).toEqual([]);

		const byMember = press(MEMBER, CHECKLIST_CONFIRM_ACTION, draftId);
		expect(await byMember.handled).toBe(true);
		expect(byMember.event.thread.postEphemeral).toHaveBeenCalledWith(
			MEMBER.userId,
			expect.stringContaining("管理者だけ"),
			{ fallbackToDM: false },
		);
		expect(byMember.event.adapter.editMessage).not.toHaveBeenCalled();
		expect(await store.listTemplates("slack")).toEqual([]);

		const byAdmin = press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId);
		await byAdmin.handled;
		const templates = await store.listTemplates("slack");
		expect(templates).toMatchObject([
			{
				name: "入社の手続き",
				trigger: { kind: "team_join" },
				channelId: "CONBOARD0",
				createdBy: ADMIN.userId,
				timeZone: "Asia/Tokyo",
				items: [
					{ assignee: { kind: "subject" }, dueBusinessDays: 1 },
					{
						assignee: { kind: "user", userId: "USATO0000" },
						dueBusinessDays: 0,
						condition: null,
					},
				],
			},
		]);
		expect(rewritten(byAdmin)).toContain("登録しました");
		expect(rewritten(byAdmin)).not.toContain(CHECKLIST_CONFIRM_ACTION);

		const again = press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId);
		await again.handled;
		expect(again.event.thread.postEphemeral).toHaveBeenCalledWith(
			ADMIN.userId,
			expect.stringContaining("もう使えません"),
			{ fallbackToDM: false },
		);
		expect(await store.listTemplates("slack")).toHaveLength(1);
	});

	it("やめるを押すと登録しない", async () => {
		const draftId = draftIdOf(await run(registration));
		const pressed = press(ADMIN, CHECKLIST_DISCARD_ACTION, draftId);
		await pressed.handled;
		expect(await store.listTemplates("slack")).toEqual([]);
		expect(rewritten(pressed)).toContain("やめました");
	});

	it("担当の名前が何人にも当たるときは、何も出さずに候補を返す", async () => {
		const output = await run({
			...registration,
			steps: [
				{ text: "開発環境を渡す", assignee: { kind: "person", name: "鈴木" } },
			],
		});
		expect(output).toMatchObject({
			status: "ask_name",
			unresolved: [
				{
					field: "steps[0].assignee",
					name: "鈴木",
					reason: "ambiguous",
					candidates: [
						{ id: "USUZUKI01", name: "鈴木 一郎" },
						{ id: "USUZUKI02", name: "鈴木 次郎" },
					],
				},
			],
		});
		expect(postInThread).not.toHaveBeenCalled();
	});

	it("スケジュールで始まるものに参加した本人を担当にすると断る", async () => {
		await expect(
			run({
				...registration,
				trigger: { kind: "schedule", cron: "0 9 1 * *" },
			}),
		).rejects.toThrow(/登録できません/);
		expect(postInThread).not.toHaveBeenCalled();
	});
});

describe("revise", () => {
	async function registered() {
		const draftId = draftIdOf(await run(registration));
		await press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId).handled;
		const [template] = await store.listTemplates("slack");
		if (template === undefined) {
			throw new Error("the template was not registered");
		}
		return template;
	}

	it("押すまで元のままで、押すと言われたところだけ変わる", async () => {
		const template = await registered();
		clock += 60_000;
		const draftId = draftIdOf(
			await run({
				operation: "revise",
				template: "入社の手続き",
				name: "入社の準備",
			}),
		);
		expect((await store.findTemplate(template.id))?.name).toBe("入社の手続き");
		await press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId).handled;
		expect(await store.findTemplate(template.id)).toMatchObject({
			name: "入社の準備",
			items: template.items,
			channelId: template.channelId,
		});
	});

	it("確認カードを出した後に変えられたものには、古いカードで上書きしない", async () => {
		const template = await registered();
		clock += 60_000;
		const revision = (name: string) =>
			run({ operation: "revise", template_id: template.id, name });
		const older = draftIdOf(await revision("古い案"));
		const newer = draftIdOf(await revision("新しい案"));
		clock += 60_000;
		await press(ADMIN, CHECKLIST_CONFIRM_ACTION, newer).handled;
		clock += 60_000;
		const stale = press(ADMIN, CHECKLIST_CONFIRM_ACTION, older);
		await stale.handled;
		expect((await store.findTemplate(template.id))?.name).toBe("新しい案");
		expect(rewritten(stale)).toContain("変えられています");
	});

	it("管理者でない人は変えられない", async () => {
		const template = await registered();
		await expect(
			run({ operation: "revise", template_id: template.id, name: "x" }, MEMBER),
		).rejects.toThrow(words.notAdmin);
	});
});

describe("delete", () => {
	it("管理者だけが削除でき、削除したものからはもう始まらない", async () => {
		const draftId = draftIdOf(await run(registration));
		await press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId).handled;
		await expect(
			run({ operation: "delete", template: "入社の手続き" }, MEMBER),
		).rejects.toThrow(words.notAdmin);
		expect(
			await run({ operation: "delete", template: "入社の手続き" }),
		).toMatchObject({ status: "deleted" });
		expect(await store.listTemplates("slack")).toEqual([]);
		expect(
			await store.templatesByTrigger({ platform: "slack", kind: "team_join" }),
		).toEqual([]);
	});
});

describe("status, reassign, cancel", () => {
	async function started() {
		const draftId = draftIdOf(await run(registration));
		await press(ADMIN, CHECKLIST_CONFIRM_ACTION, draftId).handled;
		const [template] = await store.listTemplates("slack");
		if (template === undefined) {
			throw new Error("the template was not registered");
		}
		const { run: checklist } = await store.start({
			template,
			occurrence: "team_join:UNEW00000",
			subjectId: "UNEW00000",
			items: [
				{
					text: "PC を受け取る",
					assigneeKind: "subject",
					assigneeId: "UNEW00000",
					dueOn: "2026-11-12",
					condition: null,
				},
			],
		});
		await store.markStartNotice(checklist.id);
		await store.setStartPost({
			id: checklist.id,
			post: { messageId: "1.0", threadId: "slack:CONBOARD0:1.0" },
		});
		return checklist;
	}

	it("進行中のものと、その項目を名前で返す", async () => {
		const checklist = await started();
		expect(await run({ operation: "status" }, MEMBER)).toMatchObject({
			status: "runs",
			runs: [{ run_id: checklist.id, name: "入社の手続き", done: 0, total: 1 }],
		});
		expect(
			await run({ operation: "status", run_id: checklist.id }, MEMBER),
		).toMatchObject({
			status: "run",
			run: {
				steps: [{ step: 1, text: "PC を受け取る", due_on: "2026-11-12" }],
			},
		});
	});

	it("担当の人でも管理者でもない人は担当を変えられず、管理者は変えられる", async () => {
		const checklist = await started();
		const input: Partial<ChecklistInput> = {
			operation: "reassign",
			run_id: checklist.id,
			step: 1,
			assignee: { name: "佐藤" },
		};
		await expect(run(input, MEMBER)).rejects.toThrow(words.reassignForbidden);
		expect(await run(input, ADMIN)).toMatchObject({ status: "reassigned" });
		expect(await store.items(checklist.id)).toMatchObject([
			{ assigneeKind: "user", assigneeId: "USATO0000" },
		]);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("取り消せるのは管理者だけ", async () => {
		const checklist = await started();
		await expect(
			run({ operation: "cancel", run_id: checklist.id }, MEMBER),
		).rejects.toThrow(words.cancelForbidden);
		const output = await run({ operation: "cancel", run_id: checklist.id });
		expect(output).toMatchObject({ status: "cancelled" });
		expect((await store.findRun(checklist.id))?.status).toBe("cancelled");
	});
});
