import { describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../../agents/thread-session";
import type { Locale } from "../../i18n/locale";
import { NoticeStore } from "../../notices/store";
import {
	alice,
	bob,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ChatUser, ToolContext } from "../../types";
import { postedRejection } from "../posted-error.test-helper";
import { type ReminderNoticeDeps, reminderTool } from "./reminder";
import type { SetReminderOutput } from "./reminders";

// Tuesday, December 8, 2026, 10:00 JST.
const NOW = Date.parse("2026-12-08T10:00+09:00");

const context = (user: ChatUser = alice, locale: Locale = "ja") =>
	({
		threadId: "slack:C1:1.0",
		user,
		locale,
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

function notices(
	input: { admins?: ChatUser[]; agenda?: boolean } = {},
): ReminderNoticeDeps {
	const admins = input.admins ?? [];
	let count = 0;
	return {
		store: new NoticeStore(threadDatabase(), () => NOW),
		scheduleNotice: vi.fn(async (_at: Date, _payload: NoticePayload) => {
			count += 1;
			return `schedule-${count}`;
		}),
		cancelNotice: vi.fn(async (_scheduleId: string) => true),
		channel: { platform: "slack", channelId: "C1" },
		admins: async (user) =>
			admins.some(
				(admin) =>
					admin.platform === user.platform && admin.userId === user.userId,
			),
		agenda: input.agenda ?? false,
		now: () => NOW,
	};
}

describe("reminder の入力 schema", () => {
	it("operation は set・list・cancel だけで、依頼の督促や別チャンネルへの投稿の入力を出さない", () => {
		const tool = reminderTool(notices());
		const schema = tool.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual([
			"set",
			"list",
			"cancel",
		]);
		expect(schema.properties).toHaveProperty("text");
		expect(schema.properties).toHaveProperty("id");
		expect(schema.properties).not.toHaveProperty("agenda");
		for (const field of ["until", "issue_number", "channel_id"]) {
			expect(schema.properties).not.toHaveProperty(field);
		}
	});

	it("agenda があるときだけ agenda を出す", () => {
		const tool = reminderTool(notices({ agenda: true }));
		expect(tool.inputSchema.properties).toHaveProperty("agenda");
	});

	it("説明はほかのツールの名前を出さない", () => {
		const tool = reminderTool(notices({ agenda: true }));
		expect(tool.description).not.toMatch(
			/set_reminder|list_reminders|cancel_reminder|pause_reminders|channel_post/,
		);
	});
});

describe("reminder の operation の振り分け", () => {
	it("知らない operation は、出している operation を挙げて断る", async () => {
		const tool = reminderTool(notices());
		const run = tool.run(
			{ operation: "snooze" as "set" },
			context(alice, "en"),
		);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(run).rejects.toThrow(
			'Give the operation as one of set, list, cancel: "snooze"',
		);
	});

	it("以前の pause_request・send は知らない operation として断る", async () => {
		const tool = reminderTool(notices());
		for (const operation of ["pause_request", "resume_request", "send"]) {
			const run = tool.run(
				{ operation: operation as "set" },
				context(alice, "en"),
			);
			await expect(postedRejection(run)).resolves.toBeNull();
			await expect(run).rejects.toThrow(
				"Give the operation as one of set, list, cancel",
			);
		}
	});
});

describe("reminder の権限", () => {
	it("cancel は設定した人と管理者だけができ、ほかの人は断ってそのまま伝える", async () => {
		const deps = notices({ admins: [bob] });
		const tool = reminderTool(deps);
		const first = (await tool.run(
			{ operation: "set", text: "週報", cron: "0 17 * * 5" },
			context(),
		)) as SetReminderOutput;
		const second = (await tool.run(
			{ operation: "set", text: "経費", cron: "0 9 * * 1" },
			context(),
		)) as SetReminderOutput;

		await expect(
			postedRejection(
				tool.run(
					{ operation: "cancel", id: first.reminder.id },
					context(mallory),
				),
			),
		).resolves.toBe(
			`リマインダー #${first.reminder.id} を取り消せるのは、作った人と agent の管理者だけです`,
		);
		expect(deps.store.active()).toHaveLength(2);

		await tool.run({ operation: "cancel", id: first.reminder.id }, context());
		await tool.run(
			{ operation: "cancel", id: second.reminder.id },
			context(bob),
		);
		expect(deps.store.active()).toEqual([]);
	});

	it("cancel の読めない id は、reminder の list の id を渡すよう返す", async () => {
		const tool = reminderTool(notices());
		const run = tool.run(
			{ operation: "cancel", id: "1" as unknown as number },
			context(),
		);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(run).rejects.toThrow(
			"reminder の list の id を渡してください",
		);
	});
});
