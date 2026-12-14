import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import { NOTICE_KIND } from "../../notices/notices";
import { NoticeStore } from "../../notices/store";
import {
	alice,
	bob,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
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
	input: { channel?: ChatChannel | null; admins?: ChatUser[] } = {},
) {
	const store = new NoticeStore(threadDatabase(), () => NOW);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${scheduled.length}`;
	});
	const cancelNotice = vi.fn(async (_scheduleId: string) => true);
	const admins = input.admins ?? [];
	const tool = reminderTool({
		notices: {
			store,
			scheduleNotice,
			cancelNotice,
			channel: input.channel === undefined ? channel : input.channel,
			admins: async (user) =>
				admins.some(
					(admin) =>
						admin.platform === user.platform && admin.userId === user.userId,
				),
			agenda: false,
			now: () => NOW,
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

/**
 * The message of the {@link ToolError} `promise` rejects with, checking that it goes back to the model to fix the
 * call.
 */
async function refusal(promise: Promise<unknown>): Promise<string> {
	return told(promise, false);
}

/** The message of the {@link ToolError} `promise` rejects with, checking that it is posted to the thread as is. */
async function posted(promise: Promise<unknown>): Promise<string> {
	return told(promise, true);
}

async function told(
	promise: Promise<unknown>,
	final: boolean,
): Promise<string> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	const { message, ...rest } = toolErrorMessage(error, "ja");
	expect(rest).toEqual({ expected: true, final });
	return message;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("reminder: set", () => {
	it("operation だけを必須の入力とする tool として登録でき、set・list・cancel の入力を持つ", () => {
		const { tool } = setup();
		const definitions = new ToolRegistry().register(tool).definitions();
		expect(definitions.map((definition) => definition.name)).toEqual([
			"reminder",
		]);
		expect(definitions[0]).toMatchObject({
			input_schema: {
				properties: {
					operation: {
						enum: ["set", "list", "cancel", "pause_request", "resume_request"],
					},
					text: { type: "string" },
					at: { type: "string" },
					cron: { type: "string" },
					destination: { enum: ["thread", "channel"] },
					recipient_user_ids: { type: "array" },
					id: { type: "integer" },
				},
				required: ["operation"],
				additionalProperties: false,
			},
		});
	});

	it("一度きりのものを JST の日時で記録して予約し、その日時を返事に出す", async () => {
		const { set, context, store, scheduled } = setup();
		const output = await set.run(
			{ text: "経費の締め", at: "2026-12-11T17:00" },
			context(),
		);

		const [notice] = store.active();
		expect(notice).toMatchObject({
			createdBy: alice,
			text: "経費の締め",
			destination: "thread",
			onceAt: jst(2026, 12, 11, 17),
			rule: null,
			nextAt: jst(2026, 12, 11, 17),
			scheduleId: "schedule-1",
		});
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 11, 17),
				payload: { kind: NOTICE_KIND, id: notice?.id },
			},
		]);
		expect(output.reply).toBe(
			`リマインダー #${notice?.id}: 2026年12月11日(金) 17:00 にこのスレッドでお知らせします`,
		);
		expect(output.reminder).toEqual({
			id: notice?.id,
			kind: "reminder",
			text: "経費の締め",
			destination: "thread",
			cron: null,
			next_at: "2026年12月11日(金) 17:00",
			created_by: "U1",
			recipients: ["U1"],
		});
		expect(notice?.recipients).toEqual([alice]);
	});

	it("相手を言われたら、その人たちを相手に記録し、返事に相手を出す", async () => {
		const { set, context, store } = setup();
		const output = await set.run(
			{
				text: "資料を送る",
				at: "2026-12-08T10:02",
				recipient_user_ids: ["U2", "<@U9>", "U2"],
			},
			context(),
		);

		const [notice] = store.active();
		expect(notice).toMatchObject({
			createdBy: alice,
			recipients: [bob, mallory],
		});
		expect(output.reply).toBe(
			`リマインダー #${notice?.id}: 2026年12月8日(火) 10:02 にこのスレッドで<@U2> <@U9> にお知らせします`,
		);
		expect(output.reminder).toMatchObject({
			created_by: "U1",
			recipients: ["U2", "U9"],
		});
	});

	it("相手が空の配列なら頼んだ本人に知らせる", async () => {
		const { set, context, store } = setup();
		const output = await set.run(
			{ text: "週報", cron: "0 17 * * 5", recipient_user_ids: [] },
			context(alice, "en"),
		);
		expect(store.active()[0]?.recipients).toEqual([alice]);
		expect(output.reply).not.toContain(" for ");
	});

	it("英語のスレッドでは、相手を英語の返事に出す", async () => {
		const { set, context } = setup();
		const output = await set.run(
			{ text: "Send the deck", cron: "0 17 * * 5", recipient_user_ids: ["U2"] },
			context(alice, "en"),
		);
		expect(output.reply).toContain("in this thread for <@U2> on `0 17 * * 5`");
	});

	it.each<[string, unknown, string]>([
		["配列でない相手", "U2", "ユーザー ID として読めません"],
		["ユーザー ID でない相手", ["bob さん"], "ユーザー ID として読めません"],
		[
			"多すぎる相手",
			Array.from({ length: 21 }, (_, index) => `U${100 + index}`),
			"20 人以内",
		],
	])("%s は断る", async (_, recipients, reason) => {
		const { set, context, store, scheduled } = setup();
		const message = await refusal(
			set.run(
				{
					text: "x",
					at: "2026-12-11T17:00",
					recipient_user_ids: recipients as string[],
				},
				context(),
			),
		);
		expect(message).toContain(reason);
		expect(store.active()).toEqual([]);
		expect(scheduled).toEqual([]);
	});

	it("定期のものは最初に送る日時を返事に出す", async () => {
		const { set, context, store, scheduled } = setup();
		const output = await set.run(
			{ text: "週報", cron: "0  17 * * 5" },
			context(alice, "en"),
		);

		expect(store.active()[0]).toMatchObject({
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: jst(2026, 12, 11, 17),
		});
		expect(scheduled.map((entry) => entry.at)).toEqual([jst(2026, 12, 11, 17)]);
		expect(output.reply).toContain("`0 17 * * 5`");
		expect(output.reply).toContain("Fri, Dec 11, 2026, 17:00 JST");
	});

	it("「チャンネルに」と頼まれたらチャンネル宛てに記録する", async () => {
		const { set, context, store } = setup();
		const output = await set.run(
			{ text: "経費の締め", at: "2026-12-11T17:00", destination: "channel" },
			context(),
		);
		expect(store.active()[0]?.destination).toBe("channel");
		expect(output.reply).toContain("チャンネルで");
	});

	it("チャンネルが repo に紐付いていなければ、チャンネル宛ては断る", async () => {
		const { set, context, store, scheduled } = setup({ channel: null });
		const message = await posted(
			set.run(
				{ text: "経費の締め", at: "2026-12-11T17:00", destination: "channel" },
				context(),
			),
		);
		expect(message).toBe(
			"このスレッドのチャンネルは repo に紐付いていないので、チャンネルには送れません。スレッドに送るなら送り先を指定せずに頼んでください",
		);
		expect(store.active()).toEqual([]);
		expect(scheduled).toEqual([]);
	});

	it.each<[string, SetReminderInput, string]>([
		["過ぎた日時", { text: "x", at: "2026-12-08T09:59" }, "過ぎています"],
		["今ちょうど", { text: "x", at: "2026-12-08T10:00" }, "過ぎています"],
		["読めない日時", { text: "x", at: "来週" }, "日時として読めません"],
		["1時間より短い間隔", { text: "x", cron: "*/30 * * * *" }, "1時間より短い"],
		[
			"読めない規則",
			{ text: "x", cron: "毎週金曜" },
			"cron の規則として読めません",
		],
		[
			"一度も来ない規則",
			{ text: "x", cron: "0 9 31 2 *" },
			"当てはまる日時がありません",
		],
		["時刻が無い", { text: "x" }, "いつ知らせるか"],
		[
			"日時と規則の両方",
			{ text: "x", at: "2026-12-11T17:00", cron: "0 17 * * 5" },
			"両方",
		],
		["空の内容", { text: "  ", at: "2026-12-11T17:00" }, "空です"],
		[
			"長すぎる内容",
			{ text: "あ".repeat(1001), at: "2026-12-11T17:00" },
			"長すぎます",
		],
		[
			"知らない送り先",
			{ text: "x", at: "2026-12-11T17:00", destination: "dm" as "thread" },
			"送り先",
		],
	])("%s は理由を返して断る", async (_, input, reason) => {
		const { set, context, store, scheduled } = setup();
		expect(await refusal(set.run(input, context()))).toContain(reason);
		expect(store.active()).toEqual([]);
		expect(scheduled).toEqual([]);
	});

	it("ちょうど1時間おきの定期は受ける", async () => {
		const { set, context, store } = setup();
		await set.run({ text: "水を飲む", cron: "0 9-18 * * 1-5" }, context());
		expect(store.active()[0]?.nextAt).toBe(jst(2026, 12, 8, 11));
	});

	it("予約できなかったら記録を消して投げる", async () => {
		const { set, context, store, scheduleNotice } = setup();
		const failure = new Error("storage is down");
		scheduleNotice.mockRejectedValueOnce(failure);
		await expect(
			set.run({ text: "週報", cron: "0 17 * * 5" }, context()),
		).rejects.toBe(failure);
		expect(store.active()).toEqual([]);
	});
});

describe("reminder: list", () => {
	it("スレッドの有効なものを次の時刻の早い順に返す", async () => {
		const { set, list, cancel, context } = setup();
		await set.run({ text: "週報", cron: "0 17 * * 5" }, context());
		const once = await set.run(
			{ text: "経費の締め", at: "2026-12-09T09:00" },
			context(bob),
		);
		const gone = await set.run(
			{ text: "消すもの", at: "2026-12-10T09:00" },
			context(),
		);
		await cancel.run({ id: gone.reminder.id }, context());

		const output = await list.run({}, context());

		expect(output.reminders.map((reminder) => reminder.text)).toEqual([
			"経費の締め",
			"週報",
		]);
		expect(output.reminders[0]).toEqual(once.reminder);
		expect(output.reply).toBe(
			[
				"このスレッドの有効なリマインダーは 2 件です",
				`- #${once.reminder.id} 経費の締め: 次は 2026年12月9日(水) 9:00、このスレッドの <@U2> へ`,
				`- #${output.reminders[1]?.id} 週報: 次は 2026年12月11日(金) 17:00（\`0 17 * * 5\` ごと）、このスレッドの <@U1> へ`,
			].join("\n"),
		);
	});

	it("相手を選んだものは、その相手を返す", async () => {
		const { set, list, context } = setup();
		await set.run(
			{
				text: "資料を送る",
				at: "2026-12-08T10:02",
				destination: "channel",
				recipient_user_ids: ["U2", "U9"],
			},
			context(),
		);

		const output = await list.run({}, context(alice, "en"));

		expect(output.reminders[0]).toMatchObject({
			created_by: "U1",
			recipients: ["U2", "U9"],
		});
		expect(output.reply).toContain(
			"資料を送る: next Tue, Dec 8, 2026, 10:02 JST, for <@U2> <@U9> in the channel",
		);
	});

	it("無ければそう返す", async () => {
		const { list, context } = setup();
		expect(await list.run({}, context(alice, "en"))).toEqual({
			reply: "This thread has no active reminders",
			reminders: [],
		});
	});
});

describe("reminder: cancel", () => {
	it("作った人は取り消せて、予約も取り消す", async () => {
		const { set, cancel, context, store, cancelNotice } = setup();
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);

		const output = await cancel.run({ id: reminder.id }, context());

		expect(output.reply).toBe(
			`リマインダー #${reminder.id}「週報」を取り消しました`,
		);
		expect(cancelNotice).toHaveBeenCalledWith("schedule-1");
		expect(store.get(reminder.id)).toMatchObject({
			cancelledAt: NOW,
			nextAt: null,
			scheduleId: null,
		});
		expect(store.active()).toEqual([]);
	});

	it("管理者は他の人のものも取り消せる", async () => {
		const { set, cancel, context, store } = setup({ admins: [bob] });
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);
		await cancel.run({ id: reminder.id }, context(bob));
		expect(store.active()).toEqual([]);
	});

	it("作った人でも管理者でもない人は取り消せない", async () => {
		const { set, cancel, context, store, cancelNotice } = setup({
			admins: [bob],
		});
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);

		const message = await posted(
			cancel.run({ id: reminder.id }, context(mallory)),
		);

		expect(message).toBe(
			`リマインダー #${reminder.id} を取り消せるのは、作った人と agent の管理者だけです`,
		);
		expect(cancelNotice).not.toHaveBeenCalled();
		expect(store.active()).toHaveLength(1);
	});

	it("知らせる相手でも、作った人でも管理者でもなければ取り消せない", async () => {
		const { set, cancel, context, store } = setup();
		const { reminder } = await set.run(
			{
				text: "資料を送る",
				at: "2026-12-11T17:00",
				recipient_user_ids: ["U2"],
			},
			context(),
		);

		const message = await posted(cancel.run({ id: reminder.id }, context(bob)));

		expect(message).toContain("作った人と agent の管理者だけ");
		expect(store.active()).toHaveLength(1);
		await cancel.run({ id: reminder.id }, context());
		expect(store.active()).toEqual([]);
	});

	it("無いものや取り消し済みのものは断る", async () => {
		const { set, cancel, context } = setup();
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);
		await cancel.run({ id: reminder.id }, context());

		expect(await posted(cancel.run({ id: reminder.id }, context()))).toBe(
			`このスレッドに取り消せるリマインダー #${reminder.id} はありません`,
		);
		expect(await posted(cancel.run({ id: 99 }, context()))).toBe(
			"このスレッドに取り消せるリマインダー #99 はありません",
		);
		expect(
			await refusal(cancel.run({ id: "1" as unknown as number }, context())),
		).toContain("番号として読めません");
	});

	it("取り消す間に他で取り消されていれば、無いと伝える", async () => {
		const { set, cancel, context, store, cancelNotice } = setup();
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);
		vi.spyOn(store, "cancel").mockReturnValueOnce(null);

		expect(await posted(cancel.run({ id: reminder.id }, context()))).toBe(
			`このスレッドに取り消せるリマインダー #${reminder.id} はありません`,
		);
		expect(cancelNotice).not.toHaveBeenCalled();
	});

	it("予約の取り消しに失敗しても、記録は取り消したままにする", async () => {
		const { set, cancel, context, store, cancelNotice } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { reminder } = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			context(),
		);
		cancelNotice.mockRejectedValueOnce(new Error("storage is down"));

		await cancel.run({ id: reminder.id }, context());

		expect(store.active()).toEqual([]);
	});
});
