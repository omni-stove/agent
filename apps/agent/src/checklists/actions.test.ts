import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser } from "../types";
import { type ChecklistActionDeps, handleChecklistAction } from "./actions";
import { CHECKLIST_COMPLETE_ACTION, checklistCard } from "./card";
import { registerTemplate, startChecklists } from "./desk";
import { D1ChecklistDraftStore } from "./drafts";
import type { ChecklistPoster } from "./ports";
import { D1ChecklistStore } from "./store";
import type { ChecklistRun, ChecklistRunItem } from "./types";

// Wednesday, November 11, 2026, 10:00 in Tokyo.
const NOW = Date.UTC(2026, 10, 11, 1, 0);
const ADMIN: ChatUser = { platform: "slack", userId: "UADMIN000" };
const NEWCOMER: ChatUser = { platform: "slack", userId: "UNEW00000" };
const OTHER: ChatUser = { platform: "slack", userId: "UOTHER000" };

interface Drawn {
	run: ChecklistRun;
	items: readonly ChecklistRunItem[];
}

let store: D1ChecklistStore;
let deps: ChecklistActionDeps;
let drawn: Drawn[];

beforeEach(() => {
	const { db } = fakeD1();
	store = new D1ChecklistStore(db, () => NOW);
	drawn = [];
	const poster: ChecklistPoster = {
		postStarted: async ({ run }) => ({
			messageId: `${run.id}.0`,
			threadId: `slack:CONBOARD0:${run.id}.0`,
		}),
		remind: async () => undefined,
		postCompleted: async () => undefined,
		refresh: async (input) => {
			drawn.push(input);
		},
	};
	deps = {
		store,
		poster,
		conditionMet: async () => false,
		now: () => NOW,
		drafts: new D1ChecklistDraftStore(db, () => NOW),
		admins: async (user) => user.userId === ADMIN.userId,
		names: async () => new Map(),
	};
});

async function start(): Promise<ChecklistRun> {
	const registered = await registerTemplate(deps, {
		user: ADMIN,
		template: {
			name: "入社の手続き",
			trigger: { kind: "team_join" },
			channelId: "CONBOARD0",
			items: [
				{
					text: "PC を受け取る",
					assignee: { kind: "subject" },
					dueBusinessDays: 0,
					condition: null,
				},
				{
					text: "GitHub を連携する",
					assignee: { kind: "subject" },
					dueBusinessDays: 1,
					condition: { kind: "github" },
				},
				{
					text: "席を用意する",
					assignee: { kind: "user", userId: "UFACILITY" },
					dueBusinessDays: 0,
					condition: null,
				},
			],
			locale: "ja",
			timeZone: "Asia/Tokyo",
		},
	});
	if (registered.kind !== "done") {
		throw new Error(`the template was not registered: ${registered.kind}`);
	}
	const { started } = await startChecklists(deps, {
		platform: "slack",
		event: { kind: "team_join", userId: NEWCOMER.userId },
	});
	const run = started[0];
	if (run === undefined) {
		throw new Error("the checklist did not start");
	}
	return run;
}

function eventFor(user: ChatUser, runId: number, position: number) {
	return {
		actionId: `${CHECKLIST_COMPLETE_ACTION}:${position}`,
		value: JSON.stringify({ kind: "complete", runId, position }),
		user: { userId: user.userId },
		threadId: `slack:CONBOARD0:${runId}.0`,
		messageId: `${runId}.0`,
		adapter: { name: "slack", editMessage: vi.fn(async () => undefined) },
		thread: {
			post: vi.fn(async () => undefined),
			postEphemeral: vi.fn(async () => undefined),
		},
	};
}

function press(user: ChatUser, runId: number, position: number) {
	const event = eventFor(user, runId, position);
	return { event, handled: handleChecklistAction(event, deps) };
}

describe("［完了］", () => {
	it("参加したばかりの本人が押すと完了になり、カードを書き換える", async () => {
		const run = await start();
		const pressed = press(NEWCOMER, run.id, 0);
		expect(await pressed.handled).toBe(true);
		expect(pressed.event.thread.postEphemeral).toHaveBeenCalledWith(
			NEWCOMER.userId,
			"完了にしました。",
			{ fallbackToDM: false },
		);
		expect((await store.items(run.id))[0]).toMatchObject({
			completedAt: NOW,
			completedBy: NEWCOMER.userId,
		});
		expect(drawn.at(-1)?.items[0]?.completedAt).toBe(NOW);
	});

	it("担当でない人が押すと断り、何も変えない", async () => {
		const run = await start();
		const pressed = press(OTHER, run.id, 0);
		await pressed.handled;
		expect(pressed.event.thread.postEphemeral).toHaveBeenCalledWith(
			OTHER.userId,
			"この項目を完了にできるのは、担当の人と管理者だけです。",
			{ fallbackToDM: false },
		);
		expect((await store.items(run.id))[0]?.completedAt).toBeNull();
		expect(drawn).toEqual([]);
	});

	it("管理者は担当でなくても押せる", async () => {
		const run = await start();
		await press(ADMIN, run.id, 2).handled;
		expect((await store.items(run.id))[2]).toMatchObject({
			completedAt: NOW,
			completedBy: ADMIN.userId,
		});
	});

	it("連携で完了する項目は、管理者でも押して完了にはしない", async () => {
		const run = await start();
		const pressed = press(ADMIN, run.id, 1);
		await pressed.handled;
		expect(pressed.event.thread.postEphemeral).toHaveBeenCalledWith(
			ADMIN.userId,
			"この項目は連携すると自動で完了になります。",
			{ fallbackToDM: false },
		);
		expect((await store.items(run.id))[1]?.completedAt).toBeNull();
	});

	it("形の崩れた値や、番号の合わないボタンは扱わない", async () => {
		const run = await start();
		const malformed = { ...eventFor(NEWCOMER, run.id, 0), value: "{" };
		expect(await handleChecklistAction(malformed, deps)).toBe(false);
		const mismatched = {
			...eventFor(NEWCOMER, run.id, 0),
			actionId: `${CHECKLIST_COMPLETE_ACTION}:2`,
		};
		expect(await handleChecklistAction(mismatched, deps)).toBe(false);
		expect((await store.items(run.id))[0]?.completedAt).toBeNull();
	});
});

describe("checklistCard", () => {
	it("項目・担当・期限・完了を並べ、押せる項目にだけ［完了］を出す", async () => {
		const run = await start();
		await press(NEWCOMER, run.id, 0).handled;
		const card = JSON.stringify(
			checklistCard({
				run: (await store.findRun(run.id)) ?? run,
				items: await store.items(run.id),
			}),
		);
		expect(card).toContain("<@UNEW00000> さんのチェックリストです。");
		expect(card).toContain("✅ 1. PC を受け取る");
		expect(card).toContain("⬜ 3. 席を用意する");
		expect(card).toContain("担当 <@UFACILITY>");
		expect(card).toContain("期限 11/11（水）");
		expect(card).toContain("期限 11/12（木）");
		expect(card).toContain("GitHub を連携すると自動で完了");
		expect(card).toContain("3 項目中 1 項目が完了");
		expect(card).not.toContain(`${CHECKLIST_COMPLETE_ACTION}:0`);
		expect(card).not.toContain(`${CHECKLIST_COMPLETE_ACTION}:1`);
		expect(card).toContain(`${CHECKLIST_COMPLETE_ACTION}:2`);
	});

	it("取り消されたものはそう書いて、ボタンを出さない", async () => {
		const run = await start();
		const cancelled = await store.cancel({ id: run.id, by: ADMIN.userId });
		if (cancelled === null) {
			throw new Error("the checklist was not cancelled");
		}
		const card = JSON.stringify(
			checklistCard({ run: cancelled, items: await store.items(run.id) }),
		);
		expect(card).toContain("取り消されました");
		expect(card).not.toContain(CHECKLIST_COMPLETE_ACTION);
	});
});
