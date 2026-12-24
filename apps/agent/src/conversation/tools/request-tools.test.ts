import { describe, expect, it } from "vitest";
import type { Locale } from "../../i18n/locale";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { handoverCard } from "../../progress/card";
import { HandoverStore } from "../../progress/store";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	bob,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	insertRequest,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger } from "../../references/types";
import type { ReminderTarget } from "../../reminders/reminders";
import { timeLabel } from "../../reminders/schedule";
import { ToolRegistry } from "../../tools";
import type { ChatUser, RepoName, ToolContext } from "../../types";
import { postedRejection } from "../posted-error.test-helper";
import {
	type HandOverRequestInput,
	handOverComment,
} from "./hand-over-request";
import { requestTool } from "./request";
import { OPEN_DEPS } from "./request-open.test-helper";

const context = (user: ChatUser = alice, locale: Locale = "ja") =>
	({
		threadId: "slack:C1:1.0",
		user,
		locale,
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

// 2026-12-04 is a Friday.
const NOW = Date.parse("2026-12-04T10:00+09:00");
const MONDAY = Date.parse("2026-12-07T09:00+09:00");
const REQUEST = "依頼 omni-stove/agent#42 ";
const NOT_REGISTERED = /GitHub との連携が要ります/;

/**
 * What `requestTool` needs besides the thread, offering every operation; `read` finds no runs or materials, and
 * `change` finds no request for an issue and no decisions.
 */
const OFFER_ALL = {
	runs: { activeOn: async () => [] },
	ledger: { list: async () => [] } as unknown as ReferenceLedger,
	links: { find: async () => null, unlink: async () => {} },
	decisions: {
		open: () => [],
		answer: async () => ({ kind: "unregistered" as const }),
	},
	repo: "omni-stove/agent" as RepoName,
	...OPEN_DEPS,
	questions: null,
	blocked: null,
	unfiled: null,
	unasked: null,
};

/** The fields of `open`, in every `request` schema. */
const OPEN_FIELDS = [
	"title",
	"request",
	"delegate_all",
	"reference_urls",
	"reference_files",
	"related_checked",
	"related_issue_urls",
	"follow_up",
];

const NOTHING_TO_ANSWER =
	"このスレッドには答えを待っている質問も判断もありません";

function setup(status: "waiting" | "filed" | "cancelled" = "waiting") {
	const run = threadDatabase();
	const store = new ThreadStore(
		run,
		() => NOW,
		() => "ja",
	);
	const requestId = insertRequest(run, status);
	const scheduled: { at: Date; target: ReminderTarget }[] = [];
	const fake = fakeGitHubOperations();
	const request = requestTool({
		store,
		users: fakeUsers(),
		github: fake.github,
		events: fakeMetrics().eventLog,
		schedule: async (at, target) => {
			scheduled.push({ at, target });
		},
		...OFFER_ALL,
		now: () => NOW,
	});
	const pause = request;
	const handOver = {
		run: (input: HandOverRequestInput, at: ToolContext) =>
			request.run({ operation: "hand_over", ...input }, at),
	};
	return {
		run,
		store,
		requestId,
		scheduled,
		pause,
		request,
		handOver,
		...fake,
	};
}

describe("request: pause_reminders・resume_reminders", () => {
	it("tool として登録でき、operation に督促の停止と再開を出す", () => {
		const { request } = setup();
		const registry = new ToolRegistry().register(request);
		const names = registry.definitions().map((tool) => tool.name);
		expect(names).toEqual(["request"]);
		const schema = request.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual([
			"open",
			"change",
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
			"read",
			"answer",
		]);
		expect(schema.properties).toHaveProperty("until");
	});

	it("期限なしで止め、何も予約しない", async () => {
		const { pause, store, requestId, scheduled } = setup();
		const output = await pause.run({ operation: "pause_reminders" }, context());
		expect(output).toEqual({
			reply: "依頼 omni-stove/agent#42 のリマインダーを止めました",
			state: "stopped",
			request: "omni-stove/agent#42",
			until: null,
		});
		const paused = store.reminderPause(requestId);
		expect(paused).toEqual({ since: NOW, until: null });
		expect(scheduled).toEqual([]);
	});

	it("延期は期限を平日の業務時間に寄せ、その時刻に1回だけの送り直しを予約する", async () => {
		const { pause, store, requestId, scheduled } = setup();
		const input = {
			operation: "pause_reminders",
			until: "2026-12-05",
		} as const;
		const output = await pause.run(input, context());
		expect(output).toEqual({
			reply:
				"依頼 omni-stove/agent#42 のリマインダーを 2026年12月7日(月) 9:00 まで止めました",
			state: "postponed",
			request: "omni-stove/agent#42",
			until: "2026年12月7日(月) 9:00",
		});
		const paused = store.reminderPause(requestId);
		expect(paused).toEqual({ since: NOW, until: MONDAY });
		expect(scheduled).toEqual([
			{
				at: new Date(MONDAY),
				target: { kind: "postponed", requestId, until: MONDAY },
			},
		]);
	});

	it("止めているリマインダーを解除し、止まっていなければ断る", async () => {
		const { pause, store, requestId } = setup();
		await pause.run({ operation: "pause_reminders" }, context());
		const output = await pause.run(
			{ operation: "resume_reminders" },
			context(),
		);
		expect(output).toMatchObject({ state: "resumed", until: null });
		expect(store.reminderPause(requestId)).toBe(null);
		const again = pause.run({ operation: "resume_reminders" }, context());
		await expect(postedRejection(again)).resolves.toBe(
			`${REQUEST}のリマインダーは止まっていません`,
		);
	});

	const refused: [string, string][] = [
		["来週", '期限 "来週" を日時として読めませんでした'],
		["2026-12-01", "期限 2026年12月1日(火) 9:00 はもう過ぎています"],
	];
	it.each(refused)("期限 %s は断り、何も止めない", async (until, reason) => {
		const { pause, store, requestId, scheduled } = setup();
		const paused = pause.run(
			{ operation: "pause_reminders", until },
			context(),
		);
		await expect(paused).rejects.toThrow(reason);
		await expect(postedRejection(paused)).resolves.toBeNull();
		expect(store.reminderPause(requestId)).toBe(null);
		expect(scheduled).toEqual([]);
	});

	it("未登録のユーザー・取り消された依頼・無い親 Issue は断り、理由をそのまま投稿する", async () => {
		const byMallory = setup().pause.run(
			{ operation: "pause_reminders" },
			context(mallory),
		);
		await expect(postedRejection(byMallory)).resolves.toMatch(NOT_REGISTERED);
		const resumedByMallory = setup().pause.run(
			{ operation: "resume_reminders" },
			context(mallory),
		);
		await expect(postedRejection(resumedByMallory)).resolves.toMatch(
			NOT_REGISTERED,
		);
		const cancelled = setup("cancelled").pause;
		await expect(
			postedRejection(
				cancelled.run({ operation: "pause_reminders" }, context()),
			),
		).resolves.toBe(`${REQUEST}は取り消されています`);
		const missing = { operation: "pause_reminders", issue_number: 7 } as const;
		await expect(
			postedRejection(setup().pause.run(missing, context())),
		).resolves.toBe("#7 を親 Issue とする依頼はこのスレッドにありません");
	});

	it("読めない親 Issue の番号は、理由をモデルに返す", async () => {
		const unreadable = {
			operation: "pause_reminders",
			issue_number: 0,
		} as const;
		await expect(
			postedRejection(setup().pause.run(unreadable, context())),
		).resolves.toBeNull();
	});

	it("依頼の無いスレッドでは断り、理由をそのまま投稿する", async () => {
		const tool = requestTool({
			store: new ThreadStore(threadDatabase(), undefined, () => "ja"),
			users: fakeUsers(),
			github: fakeGitHubOperations().github,
			events: fakeMetrics().eventLog,
			schedule: async () => {},
			...OFFER_ALL,
		});
		await expect(
			postedRejection(tool.run({ operation: "pause_reminders" }, context())),
		).resolves.toBe("このスレッドにはまだ依頼がありません");
	});

	it("出せない操作は enum と description から外し、呼ばれたらその理由をそのまま投稿する", async () => {
		const build = (
			blocked: string | null,
			unfiled: string | null,
			unasked: string | null = NOTHING_TO_ANSWER,
		) =>
			requestTool({
				store: new ThreadStore(threadDatabase(), undefined, () => "ja"),
				users: fakeUsers(),
				github: fakeGitHubOperations().github,
				events: fakeMetrics().eventLog,
				schedule: async () => {},
				...OFFER_ALL,
				blocked,
				unfiled,
				unasked,
			});
		const operations = (tool: ReturnType<typeof build>) =>
			(
				tool.inputSchema as {
					properties: { operation: { enum: string[] } };
				}
			).properties.operation.enum;

		const readOnly = build("取り消されています", null);
		expect(operations(readOnly)).toEqual(["open", "change", "read"]);
		expect(readOnly.description).not.toMatch(/cancel|hand_over/);
		for (const operation of [
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
		] as const) {
			await expect(
				postedRejection(readOnly.run({ operation }, context())),
				operation,
			).resolves.toBe("取り消されています");
		}

		const unfiled = build(null, "起票した依頼がありません");
		expect(operations(unfiled)).toEqual([
			"open",
			"change",
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
		]);
		expect(unfiled.description).not.toMatch(/\bread\b/);
		await expect(
			postedRejection(unfiled.run({ operation: "read" }, context())),
		).resolves.toBe("起票した依頼がありません");

		const none = build("依頼がありません", "起票した依頼がありません");
		expect(operations(none)).toEqual(["open", "change"]);
		expect(none.description).toMatch(/\bopen\b/);
		expect(none.description).toMatch(/\bchange\b/);
		expect(none.description).not.toMatch(/cancel|hand_over|\bread\b/);
		const properties = Object.keys(
			(none.inputSchema as { properties: Record<string, unknown> }).properties,
		);
		expect(properties).toEqual([
			"operation",
			...OPEN_FIELDS,
			"target",
			"instruction",
		]);
		expect(none.description).not.toMatch(/question_id|decision_id/);
		await expect(
			postedRejection(
				none.run(
					{ operation: "answer", question_id: "screen", option_id: "keep" },
					context(),
				),
			),
		).resolves.toBe(NOTHING_TO_ANSWER);

		const asked = build("依頼がありません", "起票した依頼がありません", null);
		expect(operations(asked)).toEqual(["open", "change", "answer"]);
		expect(
			Object.keys(
				(asked.inputSchema as { properties: Record<string, unknown> })
					.properties,
			),
		).toEqual([
			"operation",
			...OPEN_FIELDS,
			"target",
			"instruction",
			"question_id",
			"decision_id",
			"option_id",
			"custom_text",
		]);

		expect(operations(build(null, null))).toEqual([
			"open",
			"change",
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
			"read",
		]);
		expect(operations(build(null, null, null))).toEqual([
			"open",
			"change",
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
			"read",
			"answer",
		]);
	});

	it("英語のスレッドでは返事も断る理由も英語で書く", async () => {
		const { pause } = setup();
		const english = context(alice, "en");
		await expect(
			pause.run({ operation: "pause_reminders" }, english),
		).resolves.toEqual({
			reply: "Stopped the reminders of request omni-stove/agent#42",
			state: "stopped",
			request: "omni-stove/agent#42",
			until: null,
		});
		await expect(
			pause.run({ operation: "resume_reminders" }, english),
		).resolves.toEqual({
			reply: "Restarted the reminders of request omni-stove/agent#42",
			state: "resumed",
			request: "omni-stove/agent#42",
			until: null,
		});
		await expect(
			pause.run({ operation: "resume_reminders" }, english),
		).rejects.toThrow(
			"The reminders of request omni-stove/agent#42 are not paused",
		);
		await expect(
			pause.run({ operation: "pause_reminders", until: "next week" }, english),
		).rejects.toThrow(
			'Could not read "next week" as a date or time. Give the date, or the date and time, to hold them until',
		);
		const postponed = await pause.run(
			{ operation: "pause_reminders", until: "2026-12-05" },
			english,
		);
		expect(postponed).toMatchObject({
			reply: `Held the reminders of request omni-stove/agent#42 until ${timeLabel(MONDAY, "en", "Asia/Tokyo")}`,
			until: timeLabel(MONDAY, "en", "Asia/Tokyo"),
		});
		await expect(
			setup("cancelled").pause.run({ operation: "pause_reminders" }, english),
		).rejects.toThrow("Request omni-stove/agent#42 was cancelled");
	});
});

describe("request", () => {
	it("知らない operation は断り、理由をモデルに返す", async () => {
		const { request, calls } = setup();
		const unknown = { operation: "reopen" } as unknown as Parameters<
			typeof request.run
		>[0];
		const run = request.run(unknown, context());
		await expect(run).rejects.toThrow(
			'operation は open・change・cancel・hand_over・pause_reminders・resume_reminders・read・answer のどれかで指定してください: "reopen"',
		);
		await expect(postedRejection(run)).resolves.toBeNull();
		expect(calls).toEqual([]);
	});
});

describe("request: hand_over", () => {
	it("登録済みの別ユーザーに依頼者を替え、親 Issue にコメントする", async () => {
		const { handOver, store, requestId, calls } = setup("filed");
		const output = await handOver.run({ user_id: "<@U2|bob>" }, context());
		expect(output).toEqual({
			reply: "依頼 omni-stove/agent#42 を <@U2> に引き継ぎました",
			request: "omni-stove/agent#42",
			previous_user_id: "U1",
			user_id: "U2",
			github_login: "bob-gh",
			comment_url:
				"https://github.com/omni-stove/agent/issues/42#issuecomment-1",
		});
		expect(store.request(requestId)?.requestedBy).toEqual(bob);
		const body = handOverComment({
			from: "alice-gh",
			to: "bob-gh",
			by: "alice-gh",
		});
		expect(body).toContain("依頼者を alice-gh から bob-gh に替えました");
		expect(calls).toEqual([
			{
				method: "commentOnIssue",
				input: { repo: "omni-stove/agent", issue: 42, body },
			},
		]);
	});

	it("未登録の相手への引き継ぎは断り、何も変えない", async () => {
		const { handOver, store, requestId, calls } = setup();
		const handed = handOver.run({ user_id: "U9" }, context());
		await expect(postedRejection(handed)).resolves.toMatch(
			/^<@U9> は登録されていないため、依頼を引き継げません/,
		);
		expect(store.request(requestId)?.requestedBy).toEqual(alice);
		expect(calls).toEqual([]);
	});

	it("今の依頼者への引き継ぎ・未登録の人からの引き継ぎは断り、理由をそのまま投稿する", async () => {
		const { handOver } = setup();
		await expect(
			postedRejection(handOver.run({ user_id: "U1" }, context())),
		).resolves.toBe(`<@U1> はすでに${REQUEST}の依頼者です`);
		const byMallory = handOver.run({ user_id: "U2" }, context(mallory));
		await expect(postedRejection(byMallory)).resolves.toMatch(NOT_REGISTERED);
	});

	it("分からない相手への引き継ぎは断り、理由はモデルに返す", async () => {
		const { handOver } = setup();
		const handed = handOver.run({ user_id: "" }, context());
		await expect(handed).rejects.toThrow("引き継ぐ相手が分かりませんでした");
		await expect(postedRejection(handed)).resolves.toBeNull();
	});

	it("親 Issue にコメントできなければ依頼者を替えず、理由をそのまま投稿する", async () => {
		const { handOver, store, requestId, failComment } = setup();
		failComment.push(forbidden());
		const handed = handOver.run({ user_id: "U2" }, context());
		await expect(postedRejection(handed)).resolves.toBe(
			`親 Issue にコメントできなかったため、依頼者は替えていません: ${forbidden().reason}`,
		);
		expect(store.request(requestId)?.requestedBy).toEqual(alice);
	});

	it("引き継ぐ間に依頼者が替わっていれば、理由をそのまま投稿する", async () => {
		const { handOver, store, requestId, github } = setup();
		const comment = github.commentOnIssue.bind(github);
		github.commentOnIssue = async (input) => {
			const posted = await comment(input);
			store.changeRequester(requestId, alice, mallory);
			return posted;
		};
		const handed = handOver.run({ user_id: "U2" }, context());
		await expect(postedRejection(handed)).resolves.toMatch(
			/^引き継いでいる間に依頼 omni-stove\/agent#42 の依頼者がほかの操作で替わった/,
		);
	});

	it("英語のスレッドでは返事も断る理由も英語で書き、親 Issue のコメントは日本語のまま", async () => {
		const { handOver, calls } = setup("filed");
		const english = context(alice, "en");
		await expect(handOver.run({ user_id: "U9" }, english)).rejects.toThrow(
			"<@U9> is not registered, so the request cannot be handed over to them. Have them register first, then ask again",
		);
		await expect(handOver.run({ user_id: "U1" }, english)).rejects.toThrow(
			"<@U1> is already the requester of request omni-stove/agent#42",
		);
		const output = await handOver.run({ user_id: "<@U2|bob>" }, english);
		expect(output).toMatchObject({
			reply: "Handed request omni-stove/agent#42 over to <@U2>",
		});
		expect(calls[0]?.input).toMatchObject({
			body: handOverComment({ from: "alice-gh", to: "bob-gh", by: "alice-gh" }),
		});
	});

	it("英語のスレッドでは GitHub の失敗も英語の理由で返す", async () => {
		const { handOver, failComment } = setup();
		failComment.push(forbidden());
		await expect(
			handOver.run({ user_id: "U2" }, context(alice, "en")),
		).rejects.toThrow(
			"Could not comment on the parent issue, so the requester was not changed: ",
		);
	});

	it("引き継いだ後の完了の受け渡しカードは新しい依頼者宛てになる", async () => {
		const { handOver, run } = setup("filed");
		const handovers = new HandoverStore(run, () => NOW);
		const offered = handovers.offer({
			repo: "omni-stove/agent",
			parentIssueNumber: 42,
			manualIssueNumber: null,
			completed: false,
		});
		expect(offered?.requestedBy).toEqual(alice);

		await handOver.run({ user_id: "U2" }, context());

		const handover = handovers.find(offered?.id ?? 0);
		if (handover === null) {
			throw new Error("the handover is missing");
		}
		expect(handover.requestedBy).toEqual(bob);
		const card = JSON.stringify(handoverCard(handover, "slack:C1:1.0", "ja"));
		expect(card).toContain("✅ <@U2> 子 Issue がすべて完了");
	});
});
