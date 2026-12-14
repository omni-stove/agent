import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import { NOTICE_KIND } from "../../notices/notices";
import { NoticeStore } from "../../notices/store";
import { alice, bob, threadDatabase } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import { reminderTool } from "./reminder";
import type {
	CancelReminderOutput,
	ListRemindersOutput,
	SetReminderInput,
	SetReminderOutput,
} from "./reminders";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(
	year: number,
	month: number,
	day: number,
	hour = 0,
	minute = 0,
): number {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

const channel: ChatChannel = { platform: "slack", channelId: "C1" };
// Tuesday, December 8, 2026, 10:00 JST.
const NOW = jst(2026, 12, 8, 10);

function setup(
	input: { channel?: ChatChannel | null; now?: number; agenda?: boolean } = {},
) {
	const now = input.now ?? NOW;
	const store = new NoticeStore(threadDatabase(), () => now);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${scheduled.length}`;
	});
	const cancelNotice = vi.fn(async (_scheduleId: string) => true);
	const tool = reminderTool({
		notices: {
			store,
			scheduleNotice,
			cancelNotice,
			channel: input.channel === undefined ? channel : input.channel,
			admins: async () => false,
			agenda: input.agenda !== false,
			now: () => now,
		},
		requests: "依頼のリマインダーはこのテストでは使わない",
	});
	const set = {
		run: async (input: SetReminderInput, context: ToolContext) =>
			(await tool.run(
				{ operation: "set", ...input },
				context,
			)) as SetReminderOutput,
	};
	const list = {
		run: async (_input: Record<string, never>, context: ToolContext) =>
			(await tool.run({ operation: "list" }, context)) as ListRemindersOutput,
	};
	const cancel = {
		run: async (input: { id: number }, context: ToolContext) =>
			(await tool.run(
				{ operation: "cancel", id: input.id },
				context,
			)) as CancelReminderOutput,
	};
	const context = (user: ChatUser = alice, locale: Locale = "ja") =>
		({ threadId: "slack:C1:1.0", user, locale }) as unknown as ToolContext;
	return {
		store,
		scheduled,
		scheduleNotice,
		cancelNotice,
		tool,
		set,
		list,
		cancel,
		context,
	};
}

/** The message of the {@link ToolError} `promise` rejects with, and whether it is posted to the thread as is. */
async function told(
	promise: Promise<unknown>,
): Promise<{ message: string; final: boolean }> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	const { message, final } = toolErrorMessage(error, "ja");
	return { message, final };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("reminder: set の agenda", () => {
	it("予定を読めるときだけ agenda を入力に持つ", () => {
		const [withAgenda] = new ToolRegistry()
			.register(setup().tool)
			.definitions();
		expect(withAgenda?.input_schema).toMatchObject({
			properties: { agenda: { type: "boolean" } },
			required: ["operation"],
		});
		expect(withAgenda?.description).toContain("agenda: true");

		const [without] = new ToolRegistry()
			.register(setup({ agenda: false }).tool)
			.definitions();
		expect(without?.input_schema).toMatchObject({ required: ["operation"] });
		expect(without?.input_schema).not.toHaveProperty("properties.agenda");
		expect(without?.description).not.toContain("agenda");
	});

	it("予定を読めないときの agenda は断ってそのまま伝え、何も記録しない", async () => {
		const { set, context, store } = setup({ agenda: false });

		const { final } = await told(set.run({ agenda: true }, context()));

		expect(final).toBe(true);
		expect(store.active()).toEqual([]);
	});

	it("cron を省くと平日 8:30 の朝の予定まとめを、頼んだ人だけを宛先にして記録し予約する", async () => {
		const { set, context, store, scheduled } = setup();

		const output = await set.run({ agenda: true }, context());

		const [notice] = store.active();
		expect(notice).toMatchObject({
			createdBy: alice,
			recipients: [alice],
			content: "agenda",
			destination: "thread",
			onceAt: null,
			rule: "30 8 * * 1-5",
			nextAt: jst(2026, 12, 9, 8, 30),
			scheduleId: "schedule-1",
		});
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 9, 8, 30),
				payload: { kind: NOTICE_KIND, id: notice?.id },
			},
		]);
		expect(output.reply).toBe(
			`朝の予定まとめ #${notice?.id}: \`30 8 * * 1-5\`（JST、日本の休日を除く）ごとにこのスレッドでその日の予定をお知らせします。次は 2026年12月9日(水) 8:30 です`,
		);
		expect(output.reminder).toMatchObject({
			kind: "daily_agenda",
			text: "朝の予定まとめ",
			cron: "30 8 * * 1-5",
			recipients: ["U1"],
		});
		expect(output.replaced).toEqual([]);
	});

	it("最初の回は日本の休日を飛ばした日に予約する", async () => {
		// Monday, December 28, 2026: the year-end break runs from the 29th to January 3.
		const { set, context, scheduled } = setup({ now: jst(2026, 12, 28, 10) });

		await set.run({ agenda: true, cron: "5 9 * * 1-5" }, context());

		expect(scheduled.map((entry) => entry.at)).toEqual([jst(2027, 1, 4, 9, 5)]);
	});

	it("text を添えられても読まず、朝の予定まとめとして記録する", async () => {
		const { set, context, store } = setup();

		await set.run({ agenda: true, text: "予定を教えて" }, context());

		expect(store.active()).toMatchObject([
			{ content: "agenda", text: "朝の予定まとめ" },
		]);
	});

	it("同じ人がもう一度頼むと、新しいものを予約してから前のものを取り消して置き換える", async () => {
		const { set, context, store, cancelNotice } = setup();
		const first = await set.run({ agenda: true }, context());

		const second = await set.run(
			{ agenda: true, cron: "45 7 * * 1-5", destination: "channel" },
			context(),
		);

		expect(store.active()).toMatchObject([
			{
				id: second.reminder.id,
				rule: "45 7 * * 1-5",
				destination: "channel",
			},
		]);
		expect(store.get(first.reminder.id)?.cancelledAt).not.toBeNull();
		expect(cancelNotice).toHaveBeenCalledWith("schedule-1");
		expect(second.replaced).toEqual([first.reminder.id]);
		expect(second.reply).toContain(
			`前の設定（#${first.reminder.id}）は置き換えました`,
		);
	});

	it("ほかの人の朝の予定まとめと、ふつうのリマインダーは置き換えない", async () => {
		const { set, context, store } = setup();
		const bobs = await set.run({ agenda: true }, context(bob));
		const reminder = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);

		const output = await set.run({ agenda: true }, context());

		expect(output.replaced).toEqual([]);
		expect(
			store
				.active()
				.map(({ id }) => id)
				.sort(),
		).toEqual(
			[bobs.reminder.id, reminder.reminder.id, output.reminder.id].sort(),
		);
	});

	it("予約できなければ記録を消して投げ、前のものは残す", async () => {
		const { set, context, store, scheduleNotice } = setup();
		const first = await set.run({ agenda: true }, context());
		scheduleNotice.mockRejectedValueOnce(new Error("storage is down"));

		await expect(
			set.run({ agenda: true, cron: "0 9 * * 1-5" }, context()),
		).rejects.toThrow("storage is down");

		expect(store.active().map(({ id }) => id)).toEqual([first.reminder.id]);
	});

	it.each<[string, Record<string, unknown>, boolean]>([
		["一度きりの日時", { at: "2026-12-09T08:30" }, false],
		["読めない規則", { cron: "8時半" }, false],
		["1時間より短い間隔", { cron: "*/30 * * * 1-5" }, false],
		["ほかの人", { recipient_user_ids: ["U2"] }, true],
		["repo に紐付いていないチャンネル", { destination: "channel" }, true],
	])("%s は断り、何も記録しない", async (_, input, final) => {
		const { set, context, store } = setup({ channel: null });

		const refusal = await told(set.run({ agenda: true, ...input }, context()));

		expect(refusal.final).toBe(final);
		expect(store.active()).toEqual([]);
	});

	it("自分だけを宛先にするのは受け付ける", async () => {
		const { set, context, store } = setup();

		await set.run({ agenda: true, recipient_user_ids: ["U1"] }, context());

		expect(store.active()).toMatchObject([{ recipients: [alice] }]);
	});

	it("list では朝の予定まとめとして出て、cancel で取り消せる", async () => {
		const { set, list, cancel, context, store } = setup();
		const { reminder } = await set.run({ agenda: true }, context());

		const listed = await list.run({}, context());
		expect(listed.reply).toBe(
			[
				"このスレッドの有効なリマインダーは 1 件です",
				`- #${reminder.id} 朝の予定まとめ: 次は 2026年12月9日(水) 8:30（\`30 8 * * 1-5\` ごと）、このスレッドの <@U1> へ`,
			].join("\n"),
		);
		expect(listed.reminders).toMatchObject([
			{ id: reminder.id, kind: "daily_agenda", text: "朝の予定まとめ" },
		]);

		const english = await list.run({}, context(alice, "en"));
		expect(english.reminders[0]?.text).toBe("Morning agenda");

		const cancelled = await cancel.run({ id: reminder.id }, context());
		expect(cancelled.reply).toBe(
			`リマインダー #${reminder.id}「朝の予定まとめ」を取り消しました`,
		);
		expect(store.active()).toEqual([]);
	});
});
