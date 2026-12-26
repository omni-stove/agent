import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser } from "../types";
import {
	type ChecklistDeps,
	cancelRun,
	completeItem,
	registerTemplate,
	startChecklists,
} from "./desk";
import { patrolChecklists } from "./patrol";
import type { ChecklistPoster } from "./ports";
import { D1ChecklistStore } from "./store";
import type {
	ChecklistCondition,
	ChecklistTemplate,
	NewChecklistTemplate,
} from "./types";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Wednesday, November 11, 10:00 in Tokyo.
const NOW = Date.UTC(2026, 10, 11, 1, 0);
const ADMIN: ChatUser = { platform: "slack", userId: "UADMIN" };

interface Posted {
	kind: "started" | "remind" | "completed";
	runId: number;
	assigneeId?: string;
	positions: number[];
	today?: string;
}

let clock: number;
let store: D1ChecklistStore;
let posted: Posted[];
let failing: Set<Posted["kind"]>;
let linked: Set<string>;
let deps: ChecklistDeps;

beforeEach(() => {
	const { db } = fakeD1();
	clock = NOW;
	store = new D1ChecklistStore(db, () => clock);
	posted = [];
	failing = new Set();
	linked = new Set();
	const record = (entry: Posted) => {
		if (failing.has(entry.kind)) {
			throw new Error(`posting ${entry.kind} failed`);
		}
		posted.push(entry);
	};
	const poster: ChecklistPoster = {
		postStarted: async ({ run, items }) => {
			record({
				kind: "started",
				runId: run.id,
				positions: items.map((item) => item.position),
			});
			return { messageId: `${run.id}.0`, threadId: `slack:C1:${run.id}.0` };
		},
		remind: async ({ run, assigneeId, items, today }) => {
			record({
				kind: "remind",
				runId: run.id,
				assigneeId,
				positions: items.map((item) => item.position),
				today,
			});
		},
		postCompleted: async ({ run, items }) => {
			record({
				kind: "completed",
				runId: run.id,
				positions: items.map((item) => item.position),
			});
		},
	};
	deps = {
		store,
		poster,
		conditionMet: async (condition: ChecklistCondition, user: ChatUser) =>
			linked.has(`${condition.kind}:${user.userId}`),
		now: () => clock,
	};
});

const admins = async (user: ChatUser) => user.userId === ADMIN.userId;

function onboarding(
	values: Partial<NewChecklistTemplate> = {},
): Omit<NewChecklistTemplate, "platform" | "createdBy"> {
	return {
		name: "入社の手続き",
		trigger: { kind: "team_join" },
		channelId: "C1",
		items: [
			{
				text: "GitHub を連携する",
				assignee: { kind: "subject" },
				dueBusinessDays: 0,
				condition: { kind: "github" },
			},
			{
				text: "PC を受け取る",
				assignee: { kind: "subject" },
				dueBusinessDays: 1,
				condition: null,
			},
		],
		locale: "ja",
		timeZone: "Asia/Tokyo",
		...values,
	};
}

async function register(
	values: Partial<NewChecklistTemplate> = {},
): Promise<ChecklistTemplate> {
	const outcome = await registerTemplate(
		{ store, admins },
		{ user: ADMIN, template: onboarding(values) },
	);
	if (outcome.kind !== "done") {
		throw new Error(`the template was not registered: ${outcome.kind}`);
	}
	return outcome.template;
}

function patrol() {
	return patrolChecklists({ ...deps, platforms: ["slack"] });
}

describe("registerTemplate", () => {
	it("管理者でなければ登録させない", async () => {
		expect(
			await registerTemplate(
				{ store, admins },
				{ user: { platform: "slack", userId: "U1" }, template: onboarding() },
			),
		).toEqual({ kind: "not_admin" });
	});

	it("合わないテンプレートは理由を返す", async () => {
		const outcome = await registerTemplate(
			{ store, admins },
			{ user: ADMIN, template: onboarding({ name: " " }) },
		);
		expect(outcome.kind).toBe("invalid");
	});
});

describe("startChecklists", () => {
	it("同じイベントが 2 度来ても 1 度だけ始まり、1 度だけ知らせる", async () => {
		await register();
		const event = { kind: "team_join", userId: "U1" } as const;
		const first = await startChecklists(deps, { platform: "slack", event });
		const second = await startChecklists(deps, { platform: "slack", event });
		expect(first.started).toHaveLength(1);
		expect(second).toEqual({ started: [], failed: 0 });
		expect(posted).toEqual([
			{ kind: "started", runId: first.started[0]?.id, positions: [0, 1] },
		]);
	});

	it("指定したチャンネルへの参加だけで始まる", async () => {
		await register({
			trigger: { kind: "member_joined_channel", channelId: "C7" },
		});
		const other = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "member_joined_channel", userId: "U1", channelId: "C8" },
		});
		const matching = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "member_joined_channel", userId: "U1", channelId: "C7" },
		});
		expect(other.started).toEqual([]);
		expect(matching.started).toHaveLength(1);
	});

	it("連携済みの項目は始まった時点で自動で完了になる", async () => {
		await register();
		linked.add("github:U1");
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		expect(await store.items(runId)).toMatchObject([
			{ position: 0, completedAt: NOW, completedBy: null },
			{ position: 1, completedAt: null },
		]);
	});
});

describe("completeItem", () => {
	it("最後の項目を完了にすると、全部終わったことを 1 度だけ知らせる", async () => {
		await register();
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		expect(
			await completeItem(deps, {
				runId,
				position: 0,
				user: { platform: "slack", userId: "U1" },
			}),
		).toMatchObject({ kind: "automatic" });
		expect(
			await completeItem(deps, {
				runId,
				position: 1,
				user: { platform: "slack", userId: "U2" },
			}),
		).toMatchObject({ kind: "not_assignee" });
		linked.add("github:U1");
		await patrol();
		expect(
			await completeItem(deps, {
				runId,
				position: 1,
				user: { platform: "slack", userId: "U1" },
			}),
		).toMatchObject({ kind: "done", finished: true });
		expect(
			await completeItem(deps, {
				runId,
				position: 1,
				user: { platform: "slack", userId: "U1" },
			}),
		).toMatchObject({ kind: "already_done" });
		await patrol();
		expect(posted.filter((post) => post.kind === "completed")).toEqual([
			{ kind: "completed", runId, positions: [0, 1] },
		]);
		expect((await store.findRun(runId))?.status).toBe("completed");
	});
});

describe("cancelRun", () => {
	it("管理者だけが取り消せ、取り消したものには知らせない", async () => {
		await register();
		failing.add("started");
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		expect(
			await cancelRun(
				{ store, admins },
				{ runId, user: { platform: "slack", userId: "U1" } },
			),
		).toEqual({ kind: "not_admin" });
		expect(
			await cancelRun({ store, admins }, { runId, user: ADMIN }),
		).toMatchObject({ kind: "done" });
		failing.clear();
		clock += 2 * DAY;
		await patrol();
		expect(posted).toEqual([]);
	});
});

describe("patrolChecklists", () => {
	it("知らせの投稿に失敗したら、次の巡回で続きから出す", async () => {
		await register();
		failing.add("started");
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		expect(posted).toEqual([]);
		failing.clear();
		const report = await patrol();
		expect(report.announced).toBe(1);
		await patrol();
		expect(posted.filter((post) => post.kind === "started")).toEqual([
			{ kind: "started", runId, positions: [0, 1] },
		]);
		expect((await store.findRun(runId))?.startPost).toEqual({
			messageId: `${runId}.0`,
			threadId: `slack:C1:${runId}.0`,
		});
	});

	it("投稿を始めたと記録した後に止まっても、同じ知らせを 2 度出さない", async () => {
		const template = await register();
		// A process that recorded the start, and the announcement as being posted, and stopped there.
		const { run } = await store.start({
			template,
			occurrence: "team_join:U1",
			subjectId: "U1",
			items: [
				{
					text: "PC を受け取る",
					assigneeKind: "subject",
					assigneeId: "U1",
					dueOn: "2026-11-11",
					condition: null,
				},
			],
		});
		await store.markStartNotice(run.id);
		await store.claimReminders({
			runId: run.id,
			assigneeId: "U1",
			today: "2026-11-11",
		});
		await patrol();
		await patrol();
		expect(posted).toEqual([]);
	});

	it("期限の当日と過ぎた後の営業日に、担当者へ 1 日 1 回知らせる", async () => {
		await register();
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		const reminders = () =>
			posted
				.filter((post) => post.kind === "remind")
				.map((post) => [post.today, post.positions]);

		await patrol();
		await patrol();
		expect(reminders()).toEqual([["2026-11-11", [0]]]);

		// Thursday before 10:00: not yet.
		clock = NOW + DAY - 2 * HOUR;
		await patrol();
		expect(reminders()).toHaveLength(1);

		// Thursday 10:00, when the second step is due; the first sending fails and the next sweep sends it.
		clock = NOW + DAY;
		failing.add("remind");
		expect((await patrol()).failed).toBe(1);
		failing.clear();
		await patrol();
		await patrol();
		expect(reminders()).toEqual([
			["2026-11-11", [0]],
			["2026-11-12", [0, 1]],
		]);

		// Saturday is not a business day.
		clock = NOW + 3 * DAY;
		await patrol();
		expect(reminders()).toHaveLength(2);

		await completeItem(deps, {
			runId,
			position: 1,
			user: { platform: "slack", userId: "U1" },
		});
		// Monday.
		clock = NOW + 5 * DAY;
		await patrol();
		expect(reminders()).toEqual([
			["2026-11-11", [0]],
			["2026-11-12", [0, 1]],
			["2026-11-16", [0]],
		]);
	});

	it("後から連携した項目を巡回で自動で完了にし、全部終われば知らせる", async () => {
		await register({
			items: [
				{
					text: "Google を連携する",
					assignee: { kind: "subject" },
					dueBusinessDays: 3,
					condition: { kind: "google" },
				},
			],
		});
		const { started } = await startChecklists(deps, {
			platform: "slack",
			event: { kind: "team_join", userId: "U1" },
		});
		const runId = started[0]?.id ?? 0;
		expect((await patrol()).autoCompleted).toBe(0);
		linked.add("google:U1");
		expect((await patrol()).autoCompleted).toBe(1);
		await patrol();
		expect(posted.map((post) => post.kind)).toEqual(["started", "completed"]);
		expect((await store.findRun(runId))?.status).toBe("completed");
	});

	it("schedule のテンプレートを、決まった時刻ごとに 1 度だけ始める", async () => {
		// Registered on Tuesday at 12:00, after that day's 09:00.
		clock = NOW - 22 * HOUR;
		await register({
			name: "日次の締め",
			trigger: { kind: "schedule", cron: "0 9 * * *" },
			items: [
				{
					text: "売上を締める",
					assignee: { kind: "user", userId: "UACC" },
					dueBusinessDays: 0,
					condition: null,
				},
			],
		});
		expect((await patrol()).scheduled).toBe(0);
		clock = NOW;
		expect((await patrol()).scheduled).toBe(1);
		clock = NOW + 5 * 60 * 1000;
		expect((await patrol()).scheduled).toBe(0);
		expect(posted.filter((post) => post.kind === "started")).toHaveLength(1);
		expect(posted.filter((post) => post.kind === "remind")).toEqual([
			expect.objectContaining({ assigneeId: "UACC", positions: [0] }),
		]);
	});
});
