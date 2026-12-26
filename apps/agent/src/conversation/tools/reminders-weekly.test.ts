import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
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

const home: ChatChannel = { platform: "slack", channelId: "C0DEV" };
// Tuesday, December 8, 2026, 10:00 JST.
const NOW = jst(2026, 12, 8, 10);

function setup(
	input: {
		weeklyReports?: boolean;
		meetingPrep?: boolean;
		home?: ChatChannel;
	} = {},
) {
	const store = new NoticeStore(threadDatabase(), () => NOW);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${scheduled.length}`;
	});
	const cancelNotice = vi.fn(async (_scheduleId: string) => true);
	const tool = reminderTool({
		store,
		scheduleNotice,
		cancelNotice,
		channel: null,
		admins: async () => false,
		agenda: true,
		meetingPrep: input.meetingPrep !== false,
		weeklyReports: input.weeklyReports !== false,
		home: input.home ?? home,
		now: () => NOW,
	});
	const context = (user: ChatUser = alice) =>
		({
			threadId: "slack:C0DEV:1.0",
			user,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
	const set = async (given: SetReminderInput, user: ChatUser = alice) =>
		(await tool.run(
			{ operation: "set", ...given },
			context(user),
		)) as SetReminderOutput;
	const list = async () =>
		(await tool.run({ operation: "list" }, context())) as ListRemindersOutput;
	const cancel = async (id: number, user: ChatUser = alice) =>
		(await tool.run(
			{ operation: "cancel", id },
			context(user),
		)) as CancelReminderOutput;
	return { store, scheduled, cancelNotice, tool, set, list, cancel };
}

async function told(
	promise: Promise<unknown>,
): Promise<{ message: string; final: boolean }> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("reminder: set の weekly_report", () => {
	it("下書きを出せるときだけ weekly_report と channel_ids を入力に持つ", () => {
		const [withWeekly] = new ToolRegistry()
			.register(setup().tool)
			.definitions();
		expect(withWeekly?.input_schema).toMatchObject({
			properties: {
				weekly_report: { type: "boolean" },
				channel_ids: { type: "array" },
			},
		});
		const [without] = new ToolRegistry()
			.register(setup({ weeklyReports: false }).tool)
			.definitions();
		const schema = without?.input_schema as {
			properties: Record<string, unknown>;
		};
		expect(schema.properties.weekly_report).toBeUndefined();
		expect(schema.properties.channel_ids).toBeUndefined();
	});

	it("時刻を言われなければ本人の金曜 17:00 に、頼んだチャンネルの投稿を読む下書きを本人だけに設定する", async () => {
		const { set, store, scheduled } = setup();

		const { reply, reminder } = await set({ weekly_report: true });

		// Friday, December 11, 2026, 17:00 JST.
		const friday = jst(2026, 12, 11, 17);
		expect(scheduled).toEqual([
			{ at: friday, payload: { kind: "notice", id: reminder.id } },
		]);
		expect(reminder).toMatchObject({
			kind: "weekly_report",
			text: "週報の下書き",
			cron: "0 17 * * 5",
			destination: "thread",
			skip_holidays: false,
			channels: ["C0DEV"],
			recipients: [alice.userId],
		});
		expect(reply).toContain("週報の下書き #1");
		expect(reply).toContain("祝日も出します");
		expect(reply).toContain("<#C0DEV>");
		const [notice] = store.active();
		expect(notice).toMatchObject({
			content: "weekly_report",
			createdBy: alice,
			recipients: [alice],
			channels: ["C0DEV"],
			skipHolidays: false,
		});
	});

	it("頼んだ人のほかには誰にも週報の下書きを登録しない", async () => {
		const { set, store } = setup();

		await set({ weekly_report: true });

		const active = store.active();
		const weekly = active.filter((each) => each.content === "weekly_report");
		expect(weekly.map((notice) => notice.createdBy)).toEqual([alice]);
		expect(weekly.flatMap((notice) => notice.recipients)).toEqual([alice]);
	});

	it("指定されたチャンネルを 5 つまで読み、6 つは断る", async () => {
		const { set } = setup();

		const { reminder } = await set({
			weekly_report: true,
			channel_ids: ["<#C0DEV|dev>", "#sales", "C0DEV", "<#C0DEV|dev>"],
		});
		expect(reminder.channels).toEqual(["<#C0DEV|dev>", "#sales", "C0DEV"]);

		const { message } = await told(
			set({
				weekly_report: true,
				channel_ids: ["C1", "C2", "C3", "C4", "C5", "C6"],
			}),
		);
		expect(message).toContain("5 つまで");
	});

	it("Slack 以外では投稿を読まず、チャンネルの指定は断る", async () => {
		const discord: ChatUser = { platform: "discord", userId: "150000000000" };
		const { set } = setup({
			home: { platform: "discord", channelId: "130000000000" },
		});

		const { reminder } = await set({ weekly_report: true }, discord);
		expect(reminder.channels).toEqual([]);

		const { final } = await told(
			set({ weekly_report: true, channel_ids: ["dev"] }, discord),
		);
		expect(final).toBe(true);
	});

	it("言われた時刻で設定し、週に 2 回以上になる規則は断る", async () => {
		const { set } = setup();

		const { reminder } = await set({
			weekly_report: true,
			cron: "0 18 * * 4",
		});
		expect(reminder.cron).toBe("0 18 * * 4");

		const { message } = await told(
			set({ weekly_report: true, cron: "0 17 * * 1,5" }),
		);
		expect(message).toContain("週に 1 回まで");
	});

	it("ほかの人の分・文面つき・一度きり・チャンネル宛ては断る", async () => {
		const { set, store } = setup();

		const others = await told(
			set({ weekly_report: true, recipient_user_ids: [bob.userId] }),
		);
		expect(others.final).toBe(true);
		await told(set({ weekly_report: true, text: "週報" }));
		await told(set({ weekly_report: true, at: "2026-12-11T17:00" }));
		const channel = await told(
			set({ weekly_report: true, destination: "channel" }),
		);
		expect(channel.final).toBe(true);
		expect(store.active()).toEqual([]);
	});

	it("同じ人が頼み直すと前の下書きを置き換え、ほかの人の分は残す", async () => {
		const { set, store, cancelNotice } = setup();
		const first = await set({ weekly_report: true });
		const bobs = await set({ weekly_report: true }, bob);

		const second = await set({ weekly_report: true, cron: "0 16 * * 5" });

		expect(second.replaced).toEqual([first.reminder.id]);
		expect(cancelNotice).toHaveBeenCalledWith("schedule-1");
		// Alice's new one is due at 16:00, before Bob's at 17:00.
		expect(store.active().map((notice) => notice.id)).toEqual([
			second.reminder.id,
			bobs.reminder.id,
		]);
	});

	it("list に出て、cancel で止まる", async () => {
		const { set, list, cancel, store } = setup();
		const { reminder } = await set({ weekly_report: true });

		const listed = await list();
		expect(listed.reminders).toMatchObject([
			{ id: reminder.id, kind: "weekly_report", text: "週報の下書き" },
		]);
		expect(listed.reply).toContain("週報の下書き");

		await cancel(reminder.id);

		expect(store.active()).toEqual([]);
		expect(store.get(reminder.id)?.cancelledAt).not.toBeNull();
	});

	it("下書きを出せないときは断る", async () => {
		const { set } = setup({ weeklyReports: false });

		const { final } = await told(set({ weekly_report: true }));

		expect(final).toBe(true);
	});

	it("週報の下書きでないものにチャンネルを渡すと断る", async () => {
		const { set } = setup();

		await told(
			set({ text: "週報を書く", cron: "0 17 * * 5", channel_ids: ["C0DEV"] }),
		);
	});

	it("「週報を促して」の文を届けるリマインダーは、今までどおり文面のリマインダーになる", async () => {
		const { set, store } = setup();

		const { reminder } = await set({ text: "週報を書く", cron: "0 17 * * 5" });

		expect(reminder.kind).toBe("reminder");
		expect(store.get(reminder.id)?.content).toBe("text");
	});
});

describe("reminder: set の agenda と meeting_prep", () => {
	it("Slack のスレッドでだけ meeting_prep を入力に持つ", () => {
		const [withPrep] = new ToolRegistry()
			.register(setup().tool)
			.definitions();
		expect(withPrep?.input_schema).toMatchObject({
			properties: { meeting_prep: { type: "boolean" } },
		});
		const [without] = new ToolRegistry()
			.register(setup({ meetingPrep: false }).tool)
			.definitions();
		const schema = without?.input_schema as {
			properties: Record<string, unknown>;
		};
		expect(schema.properties.meeting_prep).toBeUndefined();
	});

	it("準備メモを付けた予定まとめを記録し、返事にボタンのことを添える", async () => {
		const { set, store } = setup();

		const { reply, reminder } = await set({ agenda: true, meeting_prep: true });

		expect(store.get(reminder.id)).toMatchObject({
			content: "agenda",
			meetingPrep: true,
		});
		expect(reminder.meeting_prep).toBe(true);
		expect(reply).toContain("［準備メモ］ボタン");
	});

	it("準備メモを頼まなければ、今までどおりの予定まとめのまま", async () => {
		const { set, store } = setup();

		const { reply, reminder } = await set({ agenda: true });

		expect(store.get(reminder.id)?.meetingPrep).toBe(false);
		expect(reminder.meeting_prep).toBeUndefined();
		expect(reply).not.toContain("準備メモ");
	});

	it("Slack 以外・チャンネル宛て・予定まとめでないものの準備メモは断る", async () => {
		const offSlack = await told(
			setup({ meetingPrep: false }).set({ agenda: true, meeting_prep: true }),
		);
		expect(offSlack.final).toBe(true);
		const toChannel = await told(
			setup().set({
				agenda: true,
				meeting_prep: true,
				destination: "channel",
			}),
		);
		expect(toChannel.final).toBe(true);
		await told(
			setup().set({ text: "朝会", cron: "0 9 * * 1-5", meeting_prep: true }),
		);
	});
});
