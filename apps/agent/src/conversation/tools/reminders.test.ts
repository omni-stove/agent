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
import type { ChatUser, ToolContext, UnattendedRun } from "../../types";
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
	input: {
		channel?: ChatChannel | null;
		admins?: ChatUser[];
		unattendedRun?: UnattendedRun;
		now?: number;
	} = {},
) {
	const now = input.now ?? NOW;
	const store = new NoticeStore(threadDatabase(), () => now);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${scheduled.length}`;
	});
	const cancelNotice = vi.fn(async (_scheduleId: string) => true);
	const admins = input.admins ?? [];
	const tool = reminderTool({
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
		unattendedRun: input.unattendedRun,
		now: () => now,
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
		({
			threadId: "slack:C1:1.0",
			user,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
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
						enum: ["set", "list", "cancel"],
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

	it("頼んだ人のタイムゾーンで日時と規則を読み、そのタイムゾーンを残す", async () => {
		const { set, context, store } = setup();
		const inNewYork = { ...context(), timeZone: "America/New_York" };
		const once = await set.run(
			{ text: "経費の締め", at: "2026-12-11T17:00" },
			inNewYork,
		);
		expect(store.get(once.reminder.id)?.nextAt).toBe(
			Date.parse("2026-12-11T17:00-05:00"),
		);
		expect(once.reply).toContain("17:00（America/New_York）");
		const weekly = await set.run(
			{ text: "週報", cron: "0 17 * * 5" },
			inNewYork,
		);
		const kept = store.get(weekly.reminder.id);
		expect(kept?.timeZone).toBe("America/New_York");
		expect(new Date(kept?.nextAt ?? 0).getUTCHours()).toBe(22);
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
			skip_holidays: false,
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

describe("reminder: set の skip_holidays", () => {
	// Monday, December 28, 2026, 18:00 JST: the year-end break runs from the 29th to January 3.
	const YEAR_END = jst(2026, 12, 28, 18);

	it("true なら最初の回を休日でない日にし、返事と一覧に休日は送らないと出す", async () => {
		const { set, list, context, store, scheduled } = setup({ now: YEAR_END });
		const output = await set.run(
			{ text: "日報を書く", cron: "0 17 * * 1-5", skip_holidays: true },
			context(),
		);

		expect(store.active()[0]).toMatchObject({
			skipHolidays: true,
			nextAt: jst(2027, 1, 4, 17),
		});
		expect(scheduled.map((entry) => entry.at)).toEqual([jst(2027, 1, 4, 17)]);
		expect(output.reply).toBe(
			`リマインダー #${output.reminder.id}: \`0 17 * * 1-5\`（JST、日本の休日を除く）ごとにこのスレッドでお知らせします。次は 2027年1月4日(月) 17:00 です。休日には送りません`,
		);
		expect(output.reminder.skip_holidays).toBe(true);
		expect((await list.run({}, context())).reply).toContain(
			"（`0 17 * * 1-5` ごと、休日は送らない）",
		);
	});

	it("省くと今までどおり休日にも送る", async () => {
		const { set, context, store } = setup({ now: YEAR_END });
		const output = await set.run(
			{ text: "日報を書く", cron: "0 17 * * 1-5" },
			context(),
		);
		expect(store.active()[0]).toMatchObject({
			skipHolidays: false,
			nextAt: jst(2026, 12, 29, 17),
		});
		expect(output.reply).not.toContain("休日");
	});

	it("一度きりのものには付けられない", async () => {
		const { set, context, store } = setup();
		expect(
			await refusal(
				set.run(
					{ text: "x", at: "2026-12-11T17:00", skip_holidays: true },
					context(),
				),
			),
		).toContain("cron の規則で繰り返すものにだけ");
		expect(store.active()).toEqual([]);
	});
});

describe("reminder: set の prompt", () => {
	const run: UnattendedRun = async () => null;

	it("実行する関数が無ければ prompt を出さず、渡されても文として扱わない", async () => {
		const { tool, set, context } = setup();
		const definitions = new ToolRegistry().register(tool).definitions();
		const schema = definitions[0]?.input_schema as
			| { properties: Record<string, unknown> }
			| undefined;
		expect(schema?.properties.prompt).toBeUndefined();
		expect(
			await refusal(
				set.run({ prompt: "調べる", at: "2026-12-11T17:00" }, context()),
			),
		).toContain("空です");
	});

	it("プロンプトを記録して予約し、要約・次の実行・番号・権限・投稿しないことを返事に出す", async () => {
		const { tool, set, list, context, store, scheduled } = setup({
			unattendedRun: run,
		});
		const definitions = new ToolRegistry().register(tool).definitions();
		expect(definitions[0]).toMatchObject({
			input_schema: { properties: { prompt: { type: "string" } } },
		});

		const output = await set.run(
			{
				prompt:
					"acme/app の未レビューの PR を調べ、前回から増えたものだけを箇条書きで伝える。増えていなければ何も伝えない",
				cron: "0 9 * * 1-5",
				skip_holidays: true,
			},
			context(),
		);

		const [notice] = store.active();
		expect(notice).toMatchObject({
			content: "prompt",
			recipients: [],
			skipHolidays: true,
			nextAt: jst(2026, 12, 9, 9),
		});
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 9, 9),
				payload: { kind: NOTICE_KIND, id: notice?.id },
			},
		]);
		expect(output.reply).toBe(
			`プロンプト #${notice?.id}「acme/app の未レビューの PR を調べ、前回から増えたものだけを箇条書きで伝える。増えていなければ何も伝えない」: \`0 9 * * 1-5\`（JST、日本の休日を除く）ごとに、頼んだ人の権限で読んで実行し、伝えることがあるときだけこのスレッドに投稿します。伝えることが無ければ投稿しません。次の実行は 2026年12月9日(水) 9:00 です。休日には実行しません。止めるときは #${notice?.id} の取り消しを頼んでください`,
		);
		expect(output.reminder).toMatchObject({
			kind: "prompt",
			prompt: notice?.text,
			recipients: [],
		});
		expect((await list.run({}, context())).reply).toContain(
			`- #${notice?.id} プロンプト「acme/app の未レビューの PR を調べ、前回から増えたものだけを箇条書きで伝える。増えていなければ何も伝えない」: 次は 2026年12月9日(水) 9:00（\`0 9 * * 1-5\` ごと、休日は送らない）、このスレッドへ`,
		);
	});

	it("一度きりでもよく、挙げた人だけをメンションの相手にする", async () => {
		const { set, context, store } = setup({ unattendedRun: run });
		const output = await set.run(
			{
				prompt: "明日の会議の資料が共有されているか確かめる",
				at: "2026-12-11T17:00",
				recipient_user_ids: ["U2"],
			},
			context(),
		);
		expect(store.active()[0]).toMatchObject({
			content: "prompt",
			onceAt: jst(2026, 12, 11, 17),
			recipients: [bob],
		});
		expect(output.reply).toContain("2026年12月11日(金) 17:00 に");
		expect(output.reply).toContain("<@U2> へのメンション付きで");
	});

	it.each<[string, SetReminderInput, string]>([
		[
			"長すぎるプロンプト",
			{ prompt: "あ".repeat(4001), at: "2026-12-11T17:00" },
			"4000 文字以内",
		],
		[
			"文とプロンプトの両方",
			{ text: "x", prompt: "y", at: "2026-12-11T17:00" },
			"両方",
		],
	])("%s は断る", async (_, input, reason) => {
		const { set, context, store } = setup({ unattendedRun: run });
		expect(await refusal(set.run(input, context()))).toContain(reason);
		expect(store.active()).toEqual([]);
	});

	it("スレッドで動いているものが 5 件あれば断り、取り消せばまた受ける", async () => {
		const { set, cancel, context, store } = setup({ unattendedRun: run });
		const made = [];
		for (let index = 0; index < 5; index++) {
			made.push(
				await set.run(
					{ prompt: `調べもの ${index}`, cron: `${index} 9 * * *` },
					context(),
				),
			);
		}
		await set.run(
			{ text: "文のリマインダーは数えない", cron: "0 17 * * 5" },
			context(),
		);

		expect(
			await posted(set.run({ prompt: "6件目", cron: "0 10 * * *" }, context())),
		).toBe(
			"このスレッドで動いているプロンプトが 5 件あります。どれかを取り消してから頼んでください",
		);
		await cancel.run({ id: made[0]?.reminder.id ?? 0 }, context());
		await set.run({ prompt: "6件目", cron: "0 10 * * *" }, context());
		expect(store.activePrompts()).toBe(5);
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
