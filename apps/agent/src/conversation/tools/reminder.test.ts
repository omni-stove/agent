import { describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import { fakeD1 } from "../../d1.test-helper";
import type { Locale } from "../../i18n/locale";
import { NoticeStore } from "../../notices/store";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	bob,
	fakeUsers,
	insertRequest,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { RelayChannelVerdict } from "../../relays/channels";
import { D1RelayStore } from "../../relays/store";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { postedRejection } from "../posted-error.test-helper";
import type { RequestRemindersDeps } from "./pause-reminders";
import { type ReminderNoticeDeps, reminderTool } from "./reminder";
import type { SetReminderOutput } from "./reminders";
import type { SendRelayDeps, SendRelayOutput } from "./send-relay";

// Tuesday, December 8, 2026, 10:00 JST.
const NOW = Date.parse("2026-12-08T10:00+09:00");
const REASON = "この操作には GitHub との連携が要ります";

const context = (user: ChatUser = alice, locale: Locale = "ja") =>
	({ threadId: "slack:C1:1.0", user, locale }) as unknown as ToolContext;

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

function requests(): RequestRemindersDeps {
	const run = threadDatabase();
	insertRequest(run, "waiting");
	return {
		store: new ThreadStore(
			run,
			() => NOW,
			() => "ja",
		),
		users: fakeUsers(),
		schedule: async () => {},
		now: () => NOW,
	};
}

describe("reminder の入力 schema", () => {
	it("notices が無ければ operation を pause_request と resume_request に絞り、set・list・cancel の入力を出さない", () => {
		const tool = reminderTool({ requests: requests() });
		const schema = tool.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual([
			"pause_request",
			"resume_request",
		]);
		expect(Object.keys(schema.properties).sort()).toEqual(
			["issue_number", "operation", "until"].sort(),
		);
		expect(tool.description).not.toMatch(/\bset\b|\blist\b|\bcancel\b/);
	});

	it("notices があれば5つの operation を出す", () => {
		const tool = reminderTool({ notices: notices(), requests: REASON });
		const schema = tool.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual([
			"set",
			"list",
			"cancel",
			"pause_request",
			"resume_request",
		]);
		expect(schema.properties).toHaveProperty("text");
		expect(schema.properties).toHaveProperty("id");
		expect(schema.properties).not.toHaveProperty("agenda");
	});

	it("agenda があるときだけ agenda を出す", () => {
		const tool = reminderTool({
			notices: notices({ agenda: true }),
			requests: REASON,
		});
		expect(tool.inputSchema.properties).toHaveProperty("agenda");
	});

	it("説明はほかのツールの名前を出さない", () => {
		const tool = reminderTool({
			notices: notices({ agenda: true }),
			requests: REASON,
		});
		expect(tool.description).not.toMatch(
			/set_reminder|list_reminders|cancel_reminder|pause_request_reminders/,
		);
	});
});

describe("reminder の operation の振り分け", () => {
	it("依頼側が理由のとき、pause_request と resume_request はその理由を reply に返し、何もしない", async () => {
		const tool = reminderTool({ notices: notices(), requests: REASON });
		await expect(
			tool.run({ operation: "pause_request", until: "2026-12-10" }, context()),
		).resolves.toEqual({ reply: REASON });
		await expect(
			tool.run({ operation: "resume_request" }, context()),
		).resolves.toEqual({ reply: REASON });
	});

	it("notices が無いのに来た set・list・cancel は、モデルに直させる理由で断る", async () => {
		const tool = reminderTool({ requests: requests() });
		for (const operation of ["set", "list", "cancel"] as const) {
			const run = tool.run(
				{ operation, text: "週報", cron: "0 17 * * 5", id: 1 },
				context(),
			);
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toBeNull();
			await expect(run).rejects.toThrow(
				"operation は pause_request・resume_request のどれかで指定してください",
			);
		}
	});

	it("知らない operation は、出している operation を挙げて断る", async () => {
		const tool = reminderTool({ notices: notices(), requests: REASON });
		const run = tool.run(
			{ operation: "snooze" as "set" },
			context(alice, "en"),
		);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(run).rejects.toThrow(
			'Give the operation as one of set, list, cancel, pause_request, resume_request: "snooze"',
		);
	});

	it("依頼側があれば pause_request で依頼のリマインダーを止め、resume_request で再開する", async () => {
		const deps = requests();
		const tool = reminderTool({ requests: deps });
		await expect(
			tool.run({ operation: "pause_request" }, context()),
		).resolves.toMatchObject({ state: "stopped" });
		await expect(
			tool.run({ operation: "resume_request" }, context()),
		).resolves.toMatchObject({ state: "resumed" });
	});
});

describe("reminder の権限", () => {
	it("cancel は設定した人と管理者だけができ、ほかの人は断ってそのまま伝える", async () => {
		const deps = notices({ admins: [bob] });
		const tool = reminderTool({ notices: deps, requests: REASON });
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

	it("pause_request と resume_request は登録済みのユーザーだけが使え、ほかの人は断ってそのまま伝える", async () => {
		const deps = requests();
		const tool = reminderTool({ requests: deps });
		await expect(
			postedRejection(
				tool.run({ operation: "pause_request" }, context(mallory)),
			),
		).resolves.toMatch(/GitHub との連携が要ります/);
		await expect(
			postedRejection(
				tool.run({ operation: "resume_request" }, context(mallory)),
			),
		).resolves.toMatch(/GitHub との連携が要ります/);
	});

	it("cancel の読めない id は、reminder の list の id を渡すよう返す", async () => {
		const tool = reminderTool({ notices: notices(), requests: REASON });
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

const RELAYED = "slack:C0DST:1700000100.000200";

function relays(verdict: RelayChannelVerdict = { ok: true }) {
	const store = new D1RelayStore(fakeD1().db, () => NOW);
	const post = vi.fn(async (_channel: ChatChannel, _markdown: string) => {
		return RELAYED;
	});
	const check = vi.fn(async (_channel: ChatChannel) => verdict);
	const deps: SendRelayDeps = { check, post, store };
	return { deps, store, post, check };
}

describe("reminder の send", () => {
	it("relays があるときだけ send と channel_id を出す", () => {
		const without = reminderTool({ notices: notices(), requests: REASON });
		expect(without.inputSchema.properties).not.toHaveProperty("channel_id");
		expect(without.description).not.toMatch(/\bsend\b/);

		const tool = reminderTool({ relays: relays().deps, requests: REASON });
		const schema = tool.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual([
			"send",
			"pause_request",
			"resume_request",
		]);
		expect(Object.keys(schema.properties).sort()).toEqual(
			[
				"channel_id",
				"issue_number",
				"operation",
				"recipient_user_ids",
				"text",
				"until",
			].sort(),
		);
	});

	it("公開チャンネルの直下に、頼んだ人と元スレッドのリンクつきで届け、元スレッドと対応づける", async () => {
		const { deps, store, post, check } = relays();
		const tool = reminderTool({
			notices: notices(),
			relays: deps,
			requests: REASON,
		});

		const output = (await tool.run(
			{
				operation: "send",
				text: "リリースは来週の火曜に決まりました",
				channel_id: "<#C0DST|release>",
				recipient_user_ids: ["<@U2>", "U2"],
			},
			context(),
		)) as SendRelayOutput;

		const channel = { platform: "slack", channelId: "C0DST" };
		expect(check).toHaveBeenCalledWith(channel);
		expect(post).toHaveBeenCalledWith(
			channel,
			[
				"<@U2>",
				"リリースは来週の火曜に決まりました",
				"",
				"（<@U1> さんの依頼で agent が届けました: [元のスレッド](https://slack.com/archives/C1/p10)）",
			].join("\n"),
		);
		expect(output).toEqual({
			reply:
				"<#C0DST> に[届けました](https://slack.com/archives/C0DST/p1700000100000200)。返信が付いたらこのスレッドでお知らせします",
			channel_id: "C0DST",
			url: "https://slack.com/archives/C0DST/p1700000100000200",
		});
		await expect(store.findByThread(RELAYED)).resolves.toMatchObject({
			sourceThreadId: "slack:C1:1.0",
			requestedBy: alice,
			locale: "ja",
		});
	});

	it("非公開チャンネルは理由を返して届けず、そのままスレッドに伝える", async () => {
		const { deps, store, post } = relays({ ok: false, reason: "private" });
		const tool = reminderTool({ relays: deps, requests: REASON });

		await expect(
			postedRejection(
				tool.run(
					{ operation: "send", text: "テストです", channel_id: "C0SECRET" },
					context(),
				),
			),
		).resolves.toBe(
			"<#C0SECRET> は非公開のチャンネルなので届けません。届けられるのは公開チャンネルだけです",
		);
		expect(post).not.toHaveBeenCalled();
		await expect(store.findByThread(RELAYED)).resolves.toBeNull();
	});

	it("チャンネルの名前や空の内容は、モデルに直させる理由で断る", async () => {
		const { deps, check, post } = relays();
		const tool = reminderTool({ relays: deps, requests: REASON });

		const named = tool.run(
			{ operation: "send", text: "テストです", channel_id: "#general" },
			context(),
		);
		await expect(postedRejection(named)).resolves.toBeNull();
		await expect(named).rejects.toThrow("チャンネルのメンションから ID");

		const empty = tool.run(
			{ operation: "send", text: " ", channel_id: "C0DST" },
			context(),
		);
		await expect(postedRejection(empty)).resolves.toBeNull();
		await expect(empty).rejects.toThrow("届ける内容が空です");

		expect(check).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
	});

	it("記録に失敗しても、届けたことは伝える", async () => {
		const { deps, post } = relays();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const tool = reminderTool({
			relays: {
				...deps,
				store: {
					record: async () => {
						throw new Error("D1 is down");
					},
				},
			},
			requests: REASON,
		});

		await expect(
			tool.run(
				{ operation: "send", text: "テストです", channel_id: "C0DST" },
				context(),
			),
		).resolves.toMatchObject({ channel_id: "C0DST" });
		expect(post).toHaveBeenCalledTimes(1);
		expect(errors).toHaveBeenCalledTimes(1);
		errors.mockRestore();
	});
});
