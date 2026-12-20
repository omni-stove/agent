import { describe, expect, it, vi } from "vitest";
import {
	GOOGLE_TASKS_API,
	GoogleTasks,
	GoogleTasksError,
	TASKS_SCOPE,
} from "../../google/tasks";
import { ReferenceReadError } from "../../references/types";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	type ListTasksOutput,
	type TaskInput,
	type TaskWriteOutput,
	taskTool,
} from "./tasks";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const context = (user: ChatUser = alice, locale: "ja" | "en" = "ja") =>
	({
		timeZone: "Asia/Tokyo",
		threadId: "slack:C0DEV:1.0",
		user,
		locale,
		files: [],
	}) as unknown as ToolContext;

interface Call {
	url: URL;
	method: string;
	body: unknown;
}

const LISTS = {
	items: [
		{ id: "TGlzdDE", title: "マイタスク" },
		{ id: "TGlzdDI", title: "Shopping" },
	],
};

/**
 * The tool `task` over a Tasks API, and a runner of each of its operations, over a Tasks API that answers with `answer`. Alice has linked Google with `scopes`; Bob has not.
 * Task lists are answered with {@link LISTS} unless `answer` answers them.
 */
function setup(
	answer: (call: Call) => Response | object | undefined,
	scopes = `openid email ${TASKS_SCOPE}`,
) {
	const calls: Call[] = [];
	const tasks = new GoogleTasks({
		links: {
			find: async (user) => (user.userId === alice.userId ? { scopes } : null),
			accessToken: async (user) =>
				user.userId === alice.userId ? "ya29.alice" : null,
		},
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const call: Call = {
				url: new URL(String(input)),
				method: init?.method ?? "GET",
				body:
					typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
			};
			calls.push(call);
			const body =
				answer(call) ??
				(call.url.pathname.endsWith("/users/@me/lists") ? LISTS : {});
			return body instanceof Response ? body : Response.json(body);
		}) as typeof fetch,
	});
	const tool = taskTool({ tasks });
	const operation =
		<Output>(name: TaskInput["operation"]) =>
		async (input: Omit<TaskInput, "operation">, at: ToolContext) =>
			(await tool.run({ operation: name, ...input }, at)) as Output;
	return {
		calls,
		tool,
		list: { run: operation<ListTasksOutput>("list") },
		add: { run: operation<TaskWriteOutput>("add") },
		update: { run: operation<TaskWriteOutput>("update") },
		remove: { run: operation("delete") },
	};
}

const echo = (call: Call) =>
	call.method === "GET"
		? undefined
		: { id: "dGFzazE", status: "needsAction", ...(call.body as object) };

/** What a {@link ToolError} `promise` rejects with tells, and whether it is posted as is. */
const refused = async (promise: Promise<unknown>) => {
	const error = await promise.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
};

describe("task: list", () => {
	it("既定のリストの未完了の ToDo を、ToDo を指す id・メモ・期限付きで返す", async () => {
		const { list, calls } = setup((call) =>
			call.url.pathname.endsWith("/tasks")
				? {
						items: [
							{
								id: "dGFzazE",
								title: "請求書を送る",
								notes: "A 社宛て",
								status: "needsAction",
								due: "2026-12-11T00:00:00.000Z",
							},
							{ id: "dGFzazI", title: "", status: "needsAction" },
						],
					}
				: undefined,
		);
		await expect(list.run({}, context())).resolves.toEqual({
			tasks: [
				{
					id: "@default:dGFzazE",
					title: "請求書を送る",
					notes: "A 社宛て",
					due: "2026-12-11",
				},
				{ id: "@default:dGFzazI", title: "（タイトルなし）" },
			],
			truncated: false,
		});
		expect(calls.map((call) => call.url.pathname)).toEqual([
			"/tasks/v1/lists/@default/tasks",
		]);
		expect(calls[0].url.searchParams.get("showCompleted")).toBe("false");
	});

	it("リストの名前を言えば、その名前のリストを読む", async () => {
		const { list, calls } = setup((call) =>
			call.url.pathname.endsWith("/tasks") ? { items: [] } : undefined,
		);
		await expect(list.run({ list: " shopping " }, context())).resolves.toEqual({
			list: "Shopping",
			tasks: [],
			truncated: false,
		});
		expect(`${calls[1].url.origin}${calls[1].url.pathname}`).toBe(
			`${GOOGLE_TASKS_API}/lists/TGlzdDI/tasks`,
		);
	});

	it("無いリストの名前は、あるリストを挙げて断る", async () => {
		const { list } = setup(() => undefined);
		await expect(
			refused(list.run({ list: "仕事" }, context())),
		).resolves.toEqual({
			message:
				"ToDo のリスト「仕事」が見つかりません。あるのは「マイタスク」「Shopping」です",
			expected: true,
			final: false,
		});
	});
});

describe("task: add", () => {
	it("タイトル・メモ・期限を送り、結果を一行で返す", async () => {
		const { add, calls } = setup(echo);
		await expect(
			add.run(
				{ title: " 請求書を送る ", notes: "A 社宛て", due: "2026-12-11" },
				context(),
			),
		).resolves.toEqual({
			reply: "ToDo「請求書を送る」を期限 2026-12-11 で追加しました",
			id: "@default:dGFzazE",
			title: "請求書を送る",
			notes: "A 社宛て",
			due: "2026-12-11",
			completed: false,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("POST");
		expect(calls[0].url.pathname).toBe("/tasks/v1/lists/@default/tasks");
		expect(calls[0].body).toEqual({
			title: "請求書を送る",
			notes: "A 社宛て",
			due: "2026-12-11T00:00:00.000Z",
		});
	});

	it("英語のスレッドでは英語で返す", async () => {
		const { add } = setup(echo);
		const output = await add.run({ title: "Buy milk" }, context(alice, "en"));
		expect(output.reply).toBe('Added the to-do "Buy milk"');
	});

	it.each([
		["タイトルが空", { title: "  " }, "ToDo のタイトルを指定してください"],
		[
			"日付でない期限",
			{ title: "x", due: "12/11" },
			'期限は YYYY-MM-DD で指定してください: "12/11"',
		],
		[
			"無い日の期限",
			{ title: "x", due: "2026-02-30" },
			'期限は YYYY-MM-DD で指定してください: "2026-02-30"',
		],
	])("%s は断り、Google を呼ばない", async (_, input, message) => {
		const { add, calls } = setup(echo);
		await expect(refused(add.run(input, context()))).resolves.toEqual({
			message,
			expected: true,
			final: false,
		});
		expect(calls).toEqual([]);
	});
});

describe("task: update", () => {
	it("期限を変えて PATCH し、結果を一行で返す", async () => {
		const { update, calls } = setup((call) => ({
			id: "dGFzazE",
			title: "請求書を送る",
			status: "needsAction",
			...(call.body as object),
		}));
		await expect(
			update.run({ id: "@default:dGFzazE", due: "2026-12-18" }, context()),
		).resolves.toMatchObject({
			reply: "ToDo「請求書を送る」を変更しました（期限 2026-12-18）",
			due: "2026-12-18",
		});
		expect(calls[0].method).toBe("PATCH");
		expect(calls[0].url.pathname).toBe(
			"/tasks/v1/lists/@default/tasks/dGFzazE",
		);
		expect(calls[0].body).toEqual({ due: "2026-12-18T00:00:00.000Z" });
	});

	it("完了にする", async () => {
		const { update, calls } = setup((call) => ({
			id: "dGFzazE",
			title: "請求書を送る",
			...(call.body as object),
		}));
		await expect(
			update.run({ id: "TGlzdDI:dGFzazE", completed: true }, context()),
		).resolves.toMatchObject({
			reply: "ToDo「請求書を送る」を完了にしました",
			id: "TGlzdDI:dGFzazE",
			completed: true,
		});
		expect(calls[0].url.pathname).toBe("/tasks/v1/lists/TGlzdDI/tasks/dGFzazE");
		expect(calls[0].body).toEqual({ status: "completed" });
	});

	it("期限を外す", async () => {
		const { update, calls } = setup(() => ({ id: "dGFzazE", title: "x" }));
		await update.run({ id: "@default:dGFzazE", remove_due: true }, context());
		expect(calls[0].body).toEqual({ due: null });
	});

	it.each([
		[
			"id の形でない",
			{ id: "dGFzazE", completed: true },
			'ToDo の id "dGFzazE" が正しくありません。operation list が返す id で指定してください',
		],
		[
			"変える項目が無い",
			{ id: "@default:dGFzazE" },
			"変更する項目（タイトル・メモ・期限・完了）を指定してください",
		],
		[
			"期限を変えつつ外す",
			{ id: "@default:dGFzazE", due: "2026-12-18", remove_due: true },
			"期限の指定と期限を外す指定は同時にできません",
		],
	])("%s は断り、Google を呼ばない", async (_, input, message) => {
		const { update, calls } = setup(echo);
		await expect(refused(update.run(input, context()))).resolves.toEqual({
			message,
			expected: true,
			final: false,
		});
		expect(calls).toEqual([]);
	});

	it("無い ToDo は、一覧を取り直すよう model に返す", async () => {
		const { update } = setup(() =>
			Response.json({ error: { code: 404 } }, { status: 404 }),
		);
		await expect(
			refused(
				update.run({ id: "@default:dGFzazE", completed: true }, context()),
			),
		).resolves.toEqual({
			message:
				"その ToDo が見つかりません。消されたかもしれないので、operation list で一覧を取り直してください",
			expected: true,
			final: false,
		});
	});
});

describe("task: operation", () => {
	it("知らない operation は断り、Google を呼ばない", async () => {
		const { tool, calls } = setup(echo);
		await expect(
			refused(
				tool.run(
					{ operation: "complete", id: "@default:dGFzazE" } as never,
					context(),
				),
			),
		).resolves.toEqual({
			message:
				'operation は list・add・update・delete のどれかで指定してください: "complete"',
			expected: true,
			final: false,
		});
		expect(calls).toEqual([]);
	});

	it("読むだけなのは list だけ", () => {
		const { tool } = setup(echo);
		const readOnly = tool.readOnly;
		if (typeof readOnly !== "function") {
			throw new Error("readOnly は入力で決める関数のはず");
		}
		expect(readOnly({ operation: "list" })).toBe(true);
		for (const operation of ["add", "update", "delete"] as const) {
			expect(readOnly({ operation, title: "x" })).toBe(false);
		}
		expect(readOnly({ operation: "complete" } as never)).toBe(false);
	});

	it("list は list のほかの項目を読まない", async () => {
		const { list, calls } = setup((call) =>
			call.url.pathname.endsWith("/tasks") ? { items: [] } : undefined,
		);
		await expect(
			list.run({ title: "x", id: "bad", due: "12/11" }, context()),
		).resolves.toEqual({ tasks: [], truncated: false });
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});
});

describe("task: delete", () => {
	it("DELETE して、結果を一行で返す", async () => {
		const { remove, calls } = setup(() => new Response(null, { status: 204 }));
		await expect(
			remove.run({ id: "TGlzdDE:dGFzazE" }, context()),
		).resolves.toEqual({ reply: "ToDo を削除しました" });
		expect(calls[0].method).toBe("DELETE");
		expect(calls[0].url.pathname).toBe("/tasks/v1/lists/TGlzdDE/tasks/dGFzazE");
	});

	it("もう無い ToDo は、一覧を取り直すよう model に返す", async () => {
		const { remove } = setup(() =>
			Response.json({ error: { code: 404 } }, { status: 404 }),
		);
		const told = await refused(
			remove.run({ id: "TGlzdDE:dGFzazE" }, context()),
		);
		expect(told.final).toBe(false);
	});
});

describe("ToDo の tool: 連携と失敗", () => {
	const NOT_LINKED =
		"Google の ToDo を使えません。ToDo を使うには、Google との連携をやり直して ToDo の許可を付けてから、もう一度頼んでください";

	it("Tasks の scope が無い連携には、連携のやり直しを案内してそのまま投稿する", async () => {
		const { list, add, update, remove, calls } = setup(
			echo,
			"openid email https://www.googleapis.com/auth/calendar.events",
		);
		for (const run of [
			() => list.run({}, context()),
			() => add.run({ title: "x" }, context()),
			() => update.run({ id: "@default:dGFzazE", completed: true }, context()),
			() => remove.run({ id: "@default:dGFzazE" }, context()),
		]) {
			await expect(refused(run())).resolves.toEqual({
				message: NOT_LINKED,
				expected: true,
				final: true,
			});
		}
		expect(calls).toEqual([]);
	});

	it("Google が scope 不足と答えても、連携のやり直しを案内する", async () => {
		const { list } = setup(() =>
			Response.json(
				{
					error: {
						code: 403,
						details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
					},
				},
				{ status: 403 },
			),
		);
		await expect(refused(list.run({}, context()))).resolves.toMatchObject({
			message: NOT_LINKED,
			final: true,
		});
	});

	it("連携していない人には英語でも案内する", async () => {
		const { list } = setup(echo);
		const error = await list
			.run({}, context(bob, "en"))
			.catch((caught: unknown) => caught);
		expect(toolErrorMessage(error, "en")).toEqual({
			message:
				"Can't use your Google to-dos. To use them, connect Google again with permission for Tasks, then ask again",
			expected: true,
			final: true,
		});
	});

	it("Google が失敗すれば、待ってから頼み直すよう伝える", async () => {
		const { add } = setup(() => new Response("oops", { status: 503 }));
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(refused(add.run({ title: "x" }, context()))).resolves.toEqual({
			message:
				"Google の ToDo を使えませんでした。少し待ってからもう一度頼んでください",
			expected: true,
			final: true,
		});
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
	});

	it("連携が切れたときは、その理由をそのまま伝える", async () => {
		const lost = new ReferenceReadError("Google の連携が切れました");
		const unused = async () => {
			throw new Error("not called");
		};
		const tool = taskTool({
			tasks: {
				listTaskLists: async () => null,
				listTasks: async () => {
					throw new GoogleTasksError("failed", "cannot be used", {
						cause: lost,
					});
				},
				addTask: unused,
				updateTask: unused,
				deleteTask: unused,
			},
		});
		const error = await tool
			.run({ operation: "list" }, context())
			.catch((caught: unknown) => caught);
		expect(error).toBe(lost);
	});
});
