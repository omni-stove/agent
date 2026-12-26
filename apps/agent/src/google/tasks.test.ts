import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	GOOGLE_TASKS_API,
	GoogleTasks,
	GoogleTasksError,
	googleTasksFor,
	TASKS_SCOPE,
} from "./tasks";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const FREEBUSY = "https://www.googleapis.com/auth/calendar.freebusy";

interface Call {
	url: URL;
	method: string;
	authorization: string | null;
	contentType: string | null;
	body: unknown;
}

const scopeInsufficient = () =>
	Response.json(
		{
			error: {
				code: 403,
				status: "PERMISSION_DENIED",
				details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
			},
		},
		{ status: 403 },
	);

const notFound = () =>
	Response.json(
		{ error: { code: 404, errors: [{ reason: "notFound" }] } },
		{ status: 404 },
	);

/**
 * A Tasks API that answers with `answer`, recording the requests. Alice has linked a Google account with `scopes`
 * and the token `ya29.alice`; Bob has not.
 */
function fakeTasks(
	answer: (call: Call) => Response | object,
	scopes = `openid email ${FREEBUSY} ${TASKS_SCOPE}`,
) {
	const calls: Call[] = [];
	const fetcher = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const headers = new Headers(init?.headers);
			const call: Call = {
				url: new URL(String(input)),
				method: init?.method ?? "GET",
				authorization: headers.get("Authorization"),
				contentType: headers.get("Content-Type"),
				body:
					typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
			};
			calls.push(call);
			const body = answer(call);
			return body instanceof Response ? body : Response.json(body);
		},
	) as unknown as typeof fetch;
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? { scopes } : null,
		),
		accessToken: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
		),
	};
	return { calls, links, tasks: new GoogleTasks({ links, fetch: fetcher }) };
}

const path = (call: Call) => `${call.url.origin}${call.url.pathname}`;

describe("GoogleTasks.listTaskLists", () => {
	it("ToDo のリストを順に読み、次のページも読む", async () => {
		const { tasks, calls } = fakeTasks((call) =>
			call.url.searchParams.get("pageToken") === "p2"
				? { items: [{ id: "TGlzdDI", title: "買い物" }] }
				: {
						items: [{ id: "TGlzdDE", title: "マイタスク" }, { title: "no id" }],
						nextPageToken: "p2",
					},
		);
		await expect(tasks.listTaskLists(alice)).resolves.toEqual([
			{ id: "TGlzdDE", title: "マイタスク" },
			{ id: "TGlzdDI", title: "買い物" },
		]);
		expect(calls.map(path)).toEqual([
			`${GOOGLE_TASKS_API}/users/@me/lists`,
			`${GOOGLE_TASKS_API}/users/@me/lists`,
		]);
		expect(calls[0].authorization).toBe("Bearer ya29.alice");
		expect(calls[0].url.searchParams.get("maxResults")).toBe("100");
	});
});

describe("GoogleTasks.listTasks", () => {
	const ITEMS = {
		kind: "tasks#tasks",
		items: [
			{
				id: "dGFzazE",
				title: "請求書を送る",
				notes: "A 社宛て",
				status: "needsAction",
				due: "2026-12-11T00:00:00.000Z",
			},
			{ id: "dGFzazI", title: "名刺を発注", status: "needsAction" },
			{ id: "dGFzazM", title: "済み", status: "completed" },
			{ id: "dGFzazQ", title: "消した", status: "needsAction", deleted: true },
		],
	};

	it("リストを言わなければ既定のリストの未完了の ToDo を、期限つきで読む", async () => {
		const { tasks, calls } = fakeTasks(() => ITEMS);
		await expect(tasks.listTasks(alice, { limit: 100 })).resolves.toEqual({
			tasks: [
				{
					id: "dGFzazE",
					taskListId: "@default",
					title: "請求書を送る",
					notes: "A 社宛て",
					due: "2026-12-11",
					completed: false,
				},
				{
					id: "dGFzazI",
					taskListId: "@default",
					title: "名刺を発注",
					completed: false,
				},
			],
			truncated: false,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("GET");
		expect(path(calls[0])).toBe(`${GOOGLE_TASKS_API}/lists/@default/tasks`);
		expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({
			showCompleted: "false",
			showHidden: "false",
			maxResults: "100",
		});
	});

	it("リストの id を渡せばそのリストを読む", async () => {
		const { tasks, calls } = fakeTasks(() => ({ items: [] }));
		await tasks.listTasks(alice, { taskListId: "TGlzdDI", limit: 10 });
		expect(path(calls[0])).toBe(`${GOOGLE_TASKS_API}/lists/TGlzdDI/tasks`);
		expect(calls[0].url.searchParams.get("maxResults")).toBe("11");
	});

	it("limit を超える ToDo は切り、truncated にする", async () => {
		const { tasks } = fakeTasks(() => ITEMS);
		const read = await tasks.listTasks(alice, { limit: 1 });
		expect(read?.tasks.map((task) => task.id)).toEqual(["dGFzazE"]);
		expect(read?.truncated).toBe(true);
	});

	it("無いリストは notFound の GoogleTasksError", async () => {
		const { tasks } = fakeTasks(notFound);
		const error = await tasks
			.listTasks(alice, { taskListId: "Z29uZQ", limit: 10 })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleTasksError);
		expect((error as GoogleTasksError).kind).toBe("notFound");
	});

	it("id でないリストや 0 件は RangeError で、Google を呼ばない", async () => {
		const { tasks, calls } = fakeTasks(() => ITEMS);
		await expect(
			tasks.listTasks(alice, { taskListId: "../x", limit: 10 }),
		).rejects.toBeInstanceOf(RangeError);
		await expect(tasks.listTasks(alice, { limit: 0 })).rejects.toBeInstanceOf(
			RangeError,
		);
		expect(calls).toEqual([]);
	});

	it("tasks.readonly でも読める", async () => {
		const { tasks } = fakeTasks(
			() => ITEMS,
			"openid https://www.googleapis.com/auth/tasks.readonly",
		);
		await expect(tasks.listTasks(alice, { limit: 10 })).resolves.not.toBeNull();
	});
});

describe("GoogleTasks.dueTasks", () => {
	it("全リストから、期限がその日以前で未完了の ToDo を期限順に返す", async () => {
		const { tasks, calls } = fakeTasks((call) => {
			if (call.url.pathname.endsWith("/users/@me/lists")) {
				return {
					items: [
						{ id: "TGlzdDE", title: "マイタスク" },
						{ id: "TGlzdDI", title: "買い物" },
					],
				};
			}
			if (call.url.pathname.includes("/lists/TGlzdDE/")) {
				return {
					items: [
						{
							id: "dG9kYXk",
							title: "今日まで",
							status: "needsAction",
							due: "2026-12-11T00:00:00.000Z",
						},
						{
							id: "bGF0ZXI",
							title: "明日まで",
							status: "needsAction",
							due: "2026-12-12T00:00:00.000Z",
						},
						{ id: "bm9kdWU", title: "期限なし", status: "needsAction" },
					],
				};
			}
			return {
				items: [
					{
						id: "b3ZlcmR1ZQ",
						title: "期限切れ",
						status: "needsAction",
						due: "2026-12-09T00:00:00.000Z",
					},
					{
						id: "ZG9uZQ",
						title: "済み",
						status: "completed",
						due: "2026-12-10T00:00:00.000Z",
					},
				],
			};
		});

		const due = await tasks.dueTasks(alice, "2026-12-11");
		expect(due).toEqual([
			{
				id: "b3ZlcmR1ZQ",
				taskListId: "TGlzdDI",
				title: "期限切れ",
				due: "2026-12-09",
				completed: false,
			},
			{
				id: "dG9kYXk",
				taskListId: "TGlzdDE",
				title: "今日まで",
				due: "2026-12-11",
				completed: false,
			},
		]);
		const reads = calls.filter((call) => call.url.pathname.endsWith("/tasks"));
		expect(reads.map(path)).toEqual([
			`${GOOGLE_TASKS_API}/lists/TGlzdDE/tasks`,
			`${GOOGLE_TASKS_API}/lists/TGlzdDI/tasks`,
		]);
		for (const read of reads) {
			expect(read.url.searchParams.get("showCompleted")).toBe("false");
			expect(read.url.searchParams.get("dueMax")).toBe(
				"2026-12-12T00:00:00.000Z",
			);
		}
	});

	it("日でない日付は RangeError", async () => {
		const { tasks, calls } = fakeTasks(() => ({}));
		await expect(tasks.dueTasks(alice, "2026-02-30")).rejects.toBeInstanceOf(
			RangeError,
		);
		expect(calls).toEqual([]);
	});

	it("連携していない人は null", async () => {
		const { tasks } = fakeTasks(() => ({}));
		await expect(tasks.dueTasks(bob, "2026-12-11")).resolves.toBeNull();
	});
});

describe("GoogleTasks.completedTasks", () => {
	const FROM = Date.parse("2026-12-14T00:00:00+09:00");
	const TO = Date.parse("2026-12-21T00:00:00+09:00");

	it("全リストから、期間内に完了した ToDo を、消したものも含めて完了順に返す", async () => {
		const { tasks, calls } = fakeTasks((call) => {
			if (call.url.pathname.endsWith("/users/@me/lists")) {
				return {
					items: [
						{ id: "TGlzdDE", title: "マイタスク" },
						{ id: "TGlzdDI", title: "買い物" },
						{ id: "Z29uZQ", title: "消えたリスト" },
					],
				};
			}
			if (call.url.pathname.includes("/lists/Z29uZQ/")) {
				return notFound();
			}
			if (call.url.pathname.includes("/lists/TGlzdDE/")) {
				return {
					items: [
						{
							id: "bGF0ZQ",
							title: "見積もりを送る",
							notes: "A 社",
							status: "completed",
							completed: "2026-12-17T09:00:00.000Z",
							hidden: true,
							webViewLink: "https://tasks.google.com/task/bGF0ZQ",
						},
						{ id: "b3Blbg", title: "未完了", status: "needsAction" },
						{
							id: "ZGVs",
							title: "消した",
							status: "completed",
							completed: "2026-12-16T09:00:00.000Z",
							deleted: true,
						},
						{
							id: "YmVmb3Jl",
							title: "前の週",
							status: "completed",
							completed: "2026-12-13T09:00:00.000Z",
						},
					],
				};
			}
			return {
				items: [
					{
						id: "ZWFybHk",
						title: "牛乳",
						status: "completed",
						completed: "2026-12-15T09:00:00.000Z",
						webViewLink: "javascript:alert(1)",
					},
				],
			};
		});

		await expect(
			tasks.completedTasks(alice, { from: FROM, to: TO }, 100),
		).resolves.toEqual({
			tasks: [
				{
					id: "ZWFybHk",
					taskListId: "TGlzdDI",
					taskListTitle: "買い物",
					title: "牛乳",
					completedAt: Date.parse("2026-12-15T09:00:00.000Z"),
				},
				{
					id: "bGF0ZQ",
					taskListId: "TGlzdDE",
					taskListTitle: "マイタスク",
					title: "見積もりを送る",
					notes: "A 社",
					completedAt: Date.parse("2026-12-17T09:00:00.000Z"),
					link: "https://tasks.google.com/task/bGF0ZQ",
				},
			],
			truncated: false,
		});
		const reads = calls.filter((call) => call.url.pathname.endsWith("/tasks"));
		for (const read of reads) {
			expect(read.url.searchParams.get("showCompleted")).toBe("true");
			expect(read.url.searchParams.get("showHidden")).toBe("true");
			expect(read.url.searchParams.get("completedMin")).toBe(
				new Date(FROM).toISOString(),
			);
			expect(read.url.searchParams.get("completedMax")).toBe(
				new Date(TO).toISOString(),
			);
		}
	});

	it("limit を超えた分は切って truncated にする", async () => {
		const { tasks } = fakeTasks((call) =>
			call.url.pathname.endsWith("/users/@me/lists")
				? { items: [{ id: "TGlzdDE", title: "マイタスク" }] }
				: {
						items: [1, 2].map((day) => ({
							id: `dGFzaw${day}`,
							title: `ToDo ${day}`,
							status: "completed",
							completed: `2026-12-1${4 + day}T00:00:00.000Z`,
						})),
					},
		);
		await expect(
			tasks.completedTasks(alice, { from: FROM, to: TO }, 1),
		).resolves.toMatchObject({
			tasks: [{ title: "ToDo 1" }],
			truncated: true,
		});
	});

	it("連携していない人は null、期間が逆さなら RangeError", async () => {
		const { tasks, calls } = fakeTasks(() => ({}));
		await expect(
			tasks.completedTasks(bob, { from: FROM, to: TO }, 10),
		).resolves.toBeNull();
		await expect(
			tasks.completedTasks(alice, { from: TO, to: FROM }, 10),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});
});

describe("GoogleTasks.addTask", () => {
	it("タイトル・メモ・期限日を既定のリストに POST する", async () => {
		const { tasks, calls } = fakeTasks((call) => ({
			id: "bmV3",
			status: "needsAction",
			...(call.body as object),
		}));
		await expect(
			tasks.addTask(alice, {
				title: "請求書を送る",
				notes: "A 社宛て",
				due: "2026-12-11",
			}),
		).resolves.toEqual({
			id: "bmV3",
			taskListId: "@default",
			title: "請求書を送る",
			notes: "A 社宛て",
			due: "2026-12-11",
			completed: false,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("POST");
		expect(path(calls[0])).toBe(`${GOOGLE_TASKS_API}/lists/@default/tasks`);
		expect(calls[0].contentType).toBe("application/json");
		expect(calls[0].body).toEqual({
			title: "請求書を送る",
			notes: "A 社宛て",
			due: "2026-12-11T00:00:00.000Z",
		});
	});

	it("メモも期限もなければタイトルだけ送る", async () => {
		const { tasks, calls } = fakeTasks((call) => ({
			id: "bmV3",
			...(call.body as object),
		}));
		await tasks.addTask(alice, { title: "名刺を発注" }, "TGlzdDI");
		expect(path(calls[0])).toBe(`${GOOGLE_TASKS_API}/lists/TGlzdDI/tasks`);
		expect(calls[0].body).toEqual({ title: "名刺を発注" });
	});

	it("tasks.readonly だけの連携では書けないので null で、Google を呼ばない", async () => {
		const { tasks, calls } = fakeTasks(
			() => ({}),
			"openid https://www.googleapis.com/auth/tasks.readonly",
		);
		await expect(tasks.addTask(alice, { title: "x" })).resolves.toBeNull();
		expect(calls).toEqual([]);
	});
});

describe("GoogleTasks.updateTask", () => {
	const REF = { taskListId: "@default", taskId: "dGFzazE" };

	it("期限の変更を PATCH する", async () => {
		const { tasks, calls } = fakeTasks((call) => ({
			id: "dGFzazE",
			title: "請求書を送る",
			status: "needsAction",
			...(call.body as object),
		}));
		await expect(
			tasks.updateTask(alice, REF, { due: "2026-12-18" }),
		).resolves.toMatchObject({ due: "2026-12-18", completed: false });
		expect(calls[0].method).toBe("PATCH");
		expect(path(calls[0])).toBe(
			`${GOOGLE_TASKS_API}/lists/@default/tasks/dGFzazE`,
		);
		expect(calls[0].body).toEqual({ due: "2026-12-18T00:00:00.000Z" });
	});

	it("完了は status を completed にし、未完了に戻すときは完了時刻も消す", async () => {
		const { tasks, calls } = fakeTasks((call) => ({
			id: "dGFzazE",
			title: "請求書を送る",
			...(call.body as object),
		}));
		await expect(
			tasks.updateTask(alice, REF, { completed: true }),
		).resolves.toMatchObject({ completed: true });
		await expect(
			tasks.updateTask(alice, REF, { completed: false }),
		).resolves.toMatchObject({ completed: false });
		expect(calls.map((call) => call.body)).toEqual([
			{ status: "completed" },
			{ status: "needsAction", completed: null },
		]);
	});

	it("期限を外すときは due を null で送る", async () => {
		const { tasks, calls } = fakeTasks(() => ({ id: "dGFzazE", title: "x" }));
		await tasks.updateTask(alice, REF, { title: "y", notes: "", due: null });
		expect(calls[0].body).toEqual({ title: "y", notes: "", due: null });
	});

	it("無い ToDo は notFound の GoogleTasksError", async () => {
		const { tasks } = fakeTasks(notFound);
		const error = await tasks
			.updateTask(alice, REF, { completed: true })
			.catch((caught: unknown) => caught);
		expect((error as GoogleTasksError).kind).toBe("notFound");
	});

	it("変更が無いか id でなければ RangeError で、Google を呼ばない", async () => {
		const { tasks, calls } = fakeTasks(() => ({}));
		await expect(tasks.updateTask(alice, REF, {})).rejects.toBeInstanceOf(
			RangeError,
		);
		await expect(
			tasks.updateTask(
				alice,
				{ taskListId: "@default", taskId: "a/b" },
				{ completed: true },
			),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});
});

describe("GoogleTasks.deleteTask", () => {
	it("DELETE して true、もう無ければ false", async () => {
		let gone = false;
		const { tasks, calls } = fakeTasks(() => {
			if (gone) {
				return notFound();
			}
			gone = true;
			return new Response(null, { status: 204 });
		});
		const ref = { taskListId: "TGlzdDE", taskId: "dGFzazE" };
		await expect(tasks.deleteTask(alice, ref)).resolves.toBe(true);
		await expect(tasks.deleteTask(alice, ref)).resolves.toBe(false);
		expect(calls[0].method).toBe("DELETE");
		expect(path(calls[0])).toBe(
			`${GOOGLE_TASKS_API}/lists/TGlzdDE/tasks/dGFzazE`,
		);
	});
});

describe("GoogleTasks: 連携と失敗", () => {
	it("連携していない人は null で、Google を呼ばない", async () => {
		const { tasks, calls, links } = fakeTasks(() => ({}));
		await expect(tasks.listTasks(bob, { limit: 10 })).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("Tasks の scope が無い連携は null で、token も取らず Google を呼ばない", async () => {
		const { tasks, calls, links } = fakeTasks(
			() => ({}),
			`openid email ${FREEBUSY}`,
		);
		await expect(tasks.listTasks(alice, { limit: 10 })).resolves.toBeNull();
		await expect(tasks.addTask(alice, { title: "x" })).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { tasks } = fakeTasks(scopeInsufficient);
		await expect(tasks.listTasks(alice, { limit: 10 })).resolves.toBeNull();
		await expect(
			tasks.deleteTask(alice, { taskListId: "@default", taskId: "dGFzazE" }),
		).resolves.toBeNull();
	});

	it("token を更新できなければ、元の例外を cause にした GoogleTasksError", async () => {
		const { tasks, links } = fakeTasks(() => ({}));
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await tasks
			.listTasks(alice, { limit: 10 })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleTasksError);
		expect((error as GoogleTasksError).kind).toBe("failed");
		expect((error as GoogleTasksError).cause).toBe(lost);
	});

	it.each<[string, () => Response | object]>([
		["5xx", () => new Response("oops", { status: 503 })],
		[
			"API が無効",
			() =>
				Response.json(
					{ error: { code: 403, errors: [{ reason: "accessNotConfigured" }] } },
					{ status: 403 },
				),
		],
		["JSON でない応答", () => new Response("<html></html>", { status: 200 })],
		["items が配列でない応答", () => ({ items: "none" })],
	])("%s は failed の GoogleTasksError", async (_, answer) => {
		const { tasks } = fakeTasks(answer);
		const error = await tasks
			.listTasks(alice, { limit: 10 })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleTasksError);
		expect((error as GoogleTasksError).kind).toBe("failed");
	});

	it("Google に接続できなければ GoogleTasksError", async () => {
		const tasks = new GoogleTasks({
			links: {
				find: async () => ({ scopes: TASKS_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(tasks.addTask(alice, { title: "x" })).rejects.toBeInstanceOf(
			GoogleTasksError,
		);
	});
});

describe("googleTasksFor", () => {
	it("Google の secret が無ければ誰も紐付けていないので null", async () => {
		const tasks = googleTasksFor({} as Env, {
			fetch: (async () => {
				throw new Error("Google must not be called");
			}) as typeof fetch,
			locale: () => "ja",
		});
		await expect(tasks.listTasks(alice, { limit: 10 })).resolves.toBeNull();
	});
});
