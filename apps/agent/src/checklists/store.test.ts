import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { ChecklistTemplateError } from "./errors";
import { dueDay, runItemsOf } from "./items";
import { D1ChecklistStore } from "./store";
import type { ChecklistTemplate, NewChecklistTemplate } from "./types";

// Wednesday, 10:00 in Tokyo.
const NOW = Date.UTC(2026, 10, 11, 1, 0);
const ZONE = "Asia/Tokyo";

let sqlite: DatabaseSync;
let clock: number;
let store: D1ChecklistStore;

beforeEach(() => {
	let db: D1Database;
	({ db, sqlite } = fakeD1());
	clock = NOW;
	store = new D1ChecklistStore(db, () => clock);
});

function onboarding(
	values: Partial<NewChecklistTemplate> = {},
): NewChecklistTemplate {
	return {
		platform: "slack",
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
				dueBusinessDays: 2,
				condition: null,
			},
			{
				text: "アカウントを発行する",
				assignee: { kind: "user", userId: "UADMIN" },
				dueBusinessDays: 1,
				condition: null,
			},
		],
		locale: "ja",
		timeZone: ZONE,
		createdBy: "UADMIN",
		...values,
	};
}

async function template(
	values: Partial<NewChecklistTemplate> = {},
): Promise<ChecklistTemplate> {
	const created = await store.createTemplate(onboarding(values));
	if (created === null) {
		throw new Error("the template was not created");
	}
	return created;
}

async function startFor(
	from: ChecklistTemplate,
	userId: string,
): Promise<ReturnType<D1ChecklistStore["start"]>> {
	return store.start({
		template: from,
		occurrence: `team_join:${userId}`,
		subjectId: userId,
		items: runItemsOf(from, userId, clock),
	});
}

describe("templates", () => {
	it("登録したテンプレートを読み戻せる", async () => {
		const created = await template();
		expect(await store.findTemplate(created.id)).toEqual(created);
		expect(created).toMatchObject({
			name: "入社の手続き",
			trigger: { kind: "team_join" },
			createdBy: "UADMIN",
			triggerSince: NOW,
		});
	});

	it("名前が大文字小文字だけ違うテンプレートは登録しない", async () => {
		await template({ name: "Onboarding" });
		expect(await store.createTemplate(onboarding({ name: "onboarding" }))).toBe(
			null,
		);
	});

	it("きっかけが schedule なら、参加した本人を担当にした項目を断る", async () => {
		await expect(
			store.createTemplate(
				onboarding({ trigger: { kind: "schedule", cron: "0 9 1 * *" } }),
			),
		).rejects.toBeInstanceOf(ChecklistTemplateError);
	});

	it("1 時間に 2 回以上動く cron を断る", async () => {
		await expect(
			store.createTemplate(
				onboarding({
					trigger: { kind: "schedule", cron: "*/5 * * * *" },
					items: [
						{
							text: "締める",
							assignee: { kind: "user", userId: "U1" },
							dueBusinessDays: 0,
							condition: null,
						},
					],
				}),
			),
		).rejects.toBeInstanceOf(ChecklistTemplateError);
	});

	it("きっかけの種類ごとに探せる", async () => {
		const joined = await template();
		const channel = await template({
			name: "営業チャンネル",
			trigger: { kind: "member_joined_channel", channelId: "C7" },
		});
		expect(
			await store.templatesByTrigger({ platform: "slack", kind: "team_join" }),
		).toEqual([joined]);
		expect(
			await store.templatesByTrigger({
				platform: "slack",
				kind: "member_joined_channel",
			}),
		).toEqual([channel]);
	});

	it("きっかけを直したときだけ triggerSince が進む", async () => {
		const created = await template();
		clock += 1000;
		const renamed = await store.updateTemplate({
			id: created.id,
			revision: { name: "入社" },
		});
		expect(renamed?.triggerSince).toBe(NOW);
		clock += 1000;
		const moved = await store.updateTemplate({
			id: created.id,
			revision: {
				trigger: { kind: "member_joined_channel", channelId: "C2" },
			},
		});
		expect(moved?.triggerSince).toBe(NOW + 2000);
	});
});

describe("start", () => {
	it("同じきっかけが 2 度届いても 1 度だけ始まる", async () => {
		const from = await template();
		const first = await startFor(from, "U1");
		const second = await startFor(from, "U1");
		expect(first.started).toBe(true);
		expect(second).toEqual({ run: first.run, started: false });
		expect(
			sqlite.prepare("SELECT count(*) AS n FROM checklist_runs").get(),
		).toEqual({ n: 1 });
		expect(
			sqlite.prepare("SELECT count(*) AS n FROM checklist_run_items").get(),
		).toEqual({ n: 3 });
	});

	it("始まった時点の項目を写し、担当と期限を決める", async () => {
		const from = await template();
		const { run } = await startFor(from, "U1");
		expect(run).toMatchObject({
			name: "入社の手続き",
			subjectId: "U1",
			channelId: "C1",
			status: "active",
		});
		expect(await store.items(run.id)).toMatchObject([
			{
				position: 0,
				assigneeKind: "subject",
				assigneeId: "U1",
				dueOn: "2026-11-11",
				condition: { kind: "github" },
			},
			{ position: 1, assigneeId: "U1", dueOn: "2026-11-13", condition: null },
			{ position: 2, assigneeId: "UADMIN", dueOn: "2026-11-12" },
		]);
	});

	it("テンプレートを直しても実行中の項目は変わらない", async () => {
		const from = await template();
		const { run } = await startFor(from, "U1");
		const before = await store.items(run.id);
		const changed = await store.updateTemplate({
			id: from.id,
			revision: {
				name: "新しい手続き",
				channelId: "C9",
				items: [
					{
						text: "別の手順",
						assignee: { kind: "subject" },
						dueBusinessDays: 5,
						condition: null,
					},
				],
			},
		});
		expect(changed?.items).toHaveLength(1);
		expect(await store.items(run.id)).toEqual(before);
		expect(await store.findRun(run.id)).toMatchObject({
			name: "入社の手続き",
			channelId: "C1",
		});
		if (changed === null) {
			throw new Error("the template was not changed");
		}
		// The same event delivered again after the change keeps the steps first copied.
		await startFor(changed, "U1");
		expect(await store.items(run.id)).toEqual(before);
	});
});

describe("steps", () => {
	it("ボタンで完了にできるのは、条件の無い項目の担当者だけ", async () => {
		const { run } = await startFor(await template(), "U1");
		expect(
			await store.completeItem({ runId: run.id, position: 2, by: "U1" }),
		).toBe(null);
		expect(
			await store.completeItem({ runId: run.id, position: 0, by: "U1" }),
		).toBe(null);
		expect(
			await store.completeItem({ runId: run.id, position: 2, by: "UADMIN" }),
		).toMatchObject({ completedAt: NOW, completedBy: "UADMIN" });
		expect(
			await store.completeItem({ runId: run.id, position: 2, by: "UADMIN" }),
		).toBe(null);
	});

	it("条件で完了にするのは条件のある項目だけ", async () => {
		const { run } = await startFor(await template(), "U1");
		expect(
			await store.completeItem({ runId: run.id, position: 1, by: null }),
		).toBe(null);
		expect(
			await store.completeItem({ runId: run.id, position: 0, by: null }),
		).toMatchObject({ completedAt: NOW, completedBy: null });
	});

	it("全部終わるまで完了にせず、取り消したものは完了にできない", async () => {
		const from = await template();
		const { run } = await startFor(from, "U1");
		await store.completeItem({ runId: run.id, position: 0, by: null });
		await store.completeItem({ runId: run.id, position: 1, by: "U1" });
		expect(await store.finish(run.id)).toBe(null);
		await store.completeItem({ runId: run.id, position: 2, by: "UADMIN" });
		expect(await store.finish(run.id)).toMatchObject({
			status: "completed",
			endedAt: NOW,
		});
		expect(await store.finish(run.id)).toBe(null);

		const other = (await startFor(from, "U2")).run;
		expect(await store.cancel({ id: other.id, by: "UADMIN" })).toMatchObject({
			status: "cancelled",
			cancelledBy: "UADMIN",
		});
		expect(
			await store.completeItem({ runId: other.id, position: 1, by: "U2" }),
		).toBe(null);
		expect(await store.cancel({ id: other.id, by: "UADMIN" })).toBe(null);
	});
});

describe("notices", () => {
	it("知らせは先に記録した 1 つの処理だけが出し、失敗したら記録を戻す", async () => {
		const { run } = await startFor(await template(), "U1");
		expect(await store.unannounced(10)).toMatchObject([{ id: run.id }]);
		const at = await store.markStartNotice(run.id);
		expect(at).toBe(NOW);
		expect(await store.markStartNotice(run.id)).toBe(null);
		expect(await store.unannounced(10)).toEqual([]);
		await store.unmarkStartNotice({ id: run.id, at: NOW });
		expect(await store.unannounced(10)).toMatchObject([{ id: run.id }]);
		await store.markStartNotice(run.id);
		await store.setStartPost({
			id: run.id,
			post: { messageId: "1.0", threadId: "slack:C1:1.0" },
		});
		// A post recorded as made is never undone.
		await store.unmarkStartNotice({ id: run.id, at: NOW });
		expect((await store.findRun(run.id))?.startPost).toEqual({
			messageId: "1.0",
			threadId: "slack:C1:1.0",
		});
	});

	it("担当者への知らせは 1 日 1 回、期限の来た未完了の項目だけ", async () => {
		const { run } = await startFor(await template(), "U1");
		const claimed = await store.claimReminders({
			runId: run.id,
			assigneeId: "U1",
			today: "2026-11-11",
		});
		expect(claimed.map((item) => item.position)).toEqual([0]);
		expect(
			await store.claimReminders({
				runId: run.id,
				assigneeId: "U1",
				today: "2026-11-11",
			}),
		).toEqual([]);
		expect(
			await store.remindersDue({
				timeZone: ZONE,
				today: "2026-11-11",
				limit: 10,
			}),
		).toEqual([]);
		expect(
			await store.remindersDue({
				timeZone: ZONE,
				today: "2026-11-13",
				limit: 10,
			}),
		).toEqual([
			{ runId: run.id, assigneeId: "U1" },
			{ runId: run.id, assigneeId: "UADMIN" },
		]);
		expect(
			(
				await store.claimReminders({
					runId: run.id,
					assigneeId: "U1",
					today: "2026-11-13",
				})
			).map((item) => item.position),
		).toEqual([0, 1]);
		await store.unclaimReminders({
			runId: run.id,
			positions: [0, 1],
			today: "2026-11-13",
		});
		expect(
			await store.claimReminders({
				runId: run.id,
				assigneeId: "U1",
				today: "2026-11-13",
			}),
		).toHaveLength(2);
	});
});

describe("dueDay", () => {
	it("土日と祝日を飛ばして営業日を数える", () => {
		// Friday, November 20; Monday the 23rd is a holiday.
		const friday = Date.UTC(2026, 10, 20, 1, 0);
		expect(dueDay(friday, 0, ZONE)).toBe("2026-11-20");
		expect(dueDay(friday, 1, ZONE)).toBe("2026-11-24");
		// Saturday: a step due the day it starts is due the next business day.
		expect(dueDay(Date.UTC(2026, 10, 21, 1, 0), 0, ZONE)).toBe("2026-11-24");
	});
});
