import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload } from "../agents/thread-session";
import { D1ApiTokenStore } from "../api-tokens/store";
import type {
	ChannelHistoryReader,
	ChannelHistoryRequest,
} from "../channel-history/types";
import { D1ChannelNoteStore } from "../channel-notes/store";
import type { ChannelCreator } from "../channels/create";
import { channelWords } from "../channels/messages";
import { type ChatChannel, ConfigChannelResolver } from "../channels/resolver";
import { D1ChannelBindings } from "../channels/store";
import { ThreadFileError } from "../chat/files";
import type { ThreadHistoryReader } from "../chat-history/types";
import type { ChatSearchQuery, MessageSearcher } from "../chat-search/types";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import { DecisionDesk } from "../decisions/desk";
import { pullFixRequest } from "../decisions/github-asks";
import { DecisionStore } from "../decisions/store";
import { type DocumentOrigin, DocumentWriteError } from "../documents/types";
import { FreeeAccounting } from "../freee/accounting";
import { fakeFreee } from "../freee/accounting.test-helper";
import { parentIssueBody } from "../github/parent-issue";
import { GMAIL_READONLY_SCOPE } from "../google/gmail";
import { GMAIL_COMPOSE_SCOPE } from "../google/gmail-drafts";
import type { TaskItem } from "../google/tasks";
import type { Locale } from "../i18n/locale";
import { investigationWords } from "../investigations/messages";
import { D1InvestigationStore } from "../investigations/store";
import type {
	Mailbox,
	MailJob,
	MailProvider,
	NewMailJob,
} from "../mail-replies/types";
import type { MeetingDesk } from "../meetings/desk";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { NoticeStore } from "../notices/store";
import { D1ProposalStore } from "../proposals/store";
import { QuestionDesk } from "../questions/desk";
import { ThreadStore } from "../questions/store";
import {
	fakeGitHubOperations,
	forbidden,
	insertRequest,
	threadDatabase,
	twoQuestions,
} from "../questions/thread.test-helper";
import { D1ReferenceLedger, type SnapshotBucket } from "../references/ledger";
import type { SlackThreadReader } from "../references/slack";
import {
	ReferenceReadError,
	type ReferenceReader,
	type ReferenceSnapshot,
} from "../references/types";
import type { ReminderTarget } from "../reminders/reminders";
import { D1SettingsStore } from "../settings/store";
import { D1UserSettingsStore } from "../settings/user-settings";
import { D1SurveyStore } from "../surveys/store";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import type {
	ChatUser,
	ConversationTool,
	Env,
	IssueUnlinker,
	NeedsDecision,
	RepoName,
	RequestStatus,
	RunRecord,
	ThreadFile,
	ThreadPost,
} from "../types";
import { NOT_REGISTERED_REASON } from "../users/access";
import { D1UserRegistry } from "../users/registry";
import { D1WebPageStore } from "../web-pages/store";
import { WEB_PAGE_MODEL } from "../web-pages/write";
import type { XSearcher } from "../x-search/client";
import {
	Conversation,
	type ConversationDeps,
	type ConversationMail,
	type ConversationMailReplies,
	type ConversationToolName,
	MAX_OVERVIEW_LENGTH,
	type MessagesClient,
	type RequestToolName,
	UNTRUSTED_OUTPUT_NOTE,
} from "./conversation";
import { conversationWords } from "./conversation-messages";
import { D1ThreadDirectory } from "./thread-directory";
import type { ApprovalToolDeps } from "./tools/approval";
import type { ChecklistToolDeps } from "./tools/checklist";
import type { MailConnectLink } from "./tools/mail";
import { MAX_DESIGN_DECISIONS_LENGTH } from "./tools/proposal";
import { requestWords } from "./tools/request-messages";
import { HELP_ENTRIES, HELP_LEAD } from "./tools/show-help";
import { helpWords } from "./tools/show-help-messages";
import type { SurveyToolDeps } from "./tools/survey";
import { UNAVAILABLE_TOOL_DESCRIPTION } from "./tools/unavailable-tool";
import { WEB_SEARCH_MODEL } from "./tools/web-search";
import { unattendedResult } from "./unattended";

// No tool returns `posts` yet, so a test that needs one puts a fake in place of `access`, which every user is
// offered; the other tests get the real one.
const fakeTool = vi.hoisted(() => ({
	registerUser: null as ConversationTool | null,
}));
vi.mock("./tools/access", async (importOriginal) => {
	type Access = typeof import("./tools/access");
	type Deps = Parameters<Access["accessTool"]>[0];
	const actual = await importOriginal<Access>();
	return {
		...actual,
		accessTool: (deps: Deps) =>
			fakeTool.registerUser ?? actual.accessTool(deps),
	};
});

const {
	modelUnavailable: MODEL_UNAVAILABLE_REPLY,
	refused: REFUSED_REPLY,
	tooManyRounds: TOO_MANY_ROUNDS_REPLY,
	postedToolError,
} = conversationWords("ja");

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };
const channel = { platform: "slack", channelId: "C0DEV" } as const;
const threadId = "slack:C0DEV:1700000000.000100";
const threadUrl = "https://acme.slack.com/archives/C0DEV/p1700000000000100";
const NEW_NOTION_PAGE_URL =
	"https://www.notion.so/acme/New-0123456789abcdef0123456789abcdef";
const NEW_GOOGLE_DOC_URL = "https://docs.google.com/document/d/NEWDOC/edit";
const NEW_GOOGLE_SHEET_URL =
	"https://docs.google.com/spreadsheets/d/NEWSHEET/edit";
const NEW_GOOGLE_SLIDES_URL =
	"https://docs.google.com/presentation/d/NEWSLIDES/edit";
/** The tools on users, the agent's admins and the channel binding, offered to every registered user. */
const ACCOUNT_TOOLS = [
	"user_settings",
	"access",
	"channel_binding",
	"set_disabled_tools",
	"preview_login",
	"google_account",
];
/**
 * The tools every registered user is offered whatever the thread's state, after the ones that depend on it: the
 * document tools, `freee`, `search_hotels` and `search_restaurants`.
 */
const DOCUMENT_TOOLS = [
	"notion_page",
	"google_file",
	"freee",
	"search_hotels",
	"search_restaurants",
];

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;

function toolUse(name: string, input: unknown, id = "toolu_1"): Scripted {
	return {
		content: [{ type: "tool_use", id, name, input }],
		stop_reason: "tool_use",
	} as unknown as Scripted;
}

/** A response that calls every tool of `uses` at once, with ids toolu_1, toolu_2, … in order. */
function toolUses(...uses: { name: string; input: unknown }[]): Scripted {
	return {
		content: uses.map(({ name, input }, index) => ({
			type: "tool_use",
			id: `toolu_${index + 1}`,
			name,
			input,
		})),
		stop_reason: "tool_use",
	} as unknown as Scripted;
}

function text(value: string): Scripted {
	return {
		content: [{ type: "text", text: value, citations: null }],
		stop_reason: "end_turn",
	} as unknown as Scripted;
}

/** A Messages API that returns `script` in order and keeps a copy of every request. */
function scriptedMessages() {
	const script: Scripted[] = [];
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(structuredClone(params));
			const next = script.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: `msg_${requests.length}`,
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...next,
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return {
		client,
		requests,
		respond: (...responses: Scripted[]) => script.push(...responses),
	};
}

function setup(options: { bound?: boolean; locale?: Locale } = {}) {
	const { db, sqlite } = fakeD1();
	let time = 1_000;
	const now = () => time++;
	const threadLocale = options.locale ?? "ja";
	const locale = () => threadLocale;
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
	]);
	const users = new D1UserRegistry({ db, now });
	const run = threadDatabase();
	const store = new ThreadStore(run, now, locale);
	const fake = fakeGitHubOperations();
	const metrics = fakeMetrics();
	const desk = new QuestionDesk({
		store,
		users,
		github: fake.github,
		events: metrics.eventLog,
		threadId,
		locale,
	});
	const decisionStore = new DecisionStore(run, now, locale);
	const decisionDesk = new DecisionDesk({
		decisions: decisionStore,
		requests: store,
		users,
		github: fake.github,
		events: metrics.eventLog,
		threadId,
		locale,
	});
	if (options.bound !== false) {
		sqlite.exec(
			"INSERT INTO channel_bindings (platform, channel_id, repo, bound_at) VALUES ('slack', 'C0DEV', 'acme/app', 0)",
		);
	}
	const bindings = new D1ChannelBindings(db, now);
	const channels = new ConfigChannelResolver({
		channels:
			options.bound === false
				? []
				: [{ platform: "slack", channelId: "C0DEV", repo: "acme/app" }],
	});
	const api = scriptedMessages();
	const snapshots = new Map<string, string>();
	const readable = new Map<string, ReferenceSnapshot>();
	const reads: { url: string; user: ChatUser }[] = [];
	const reader: ReferenceReader = {
		async read(url, user) {
			reads.push({ url, user });
			const snapshot = readable.get(url);
			if (snapshot === undefined) {
				throw new ReferenceReadError(
					"依頼した人が入っていない非公開チャンネルのため読めません",
				);
			}
			return snapshot;
		},
	};
	let nextId = 0;
	const ledger = new D1ReferenceLedger({
		db,
		bucket: {
			put: async (key: string, value: unknown) => {
				snapshots.set(key, String(value));
				return null;
			},
			delete: async (keys: string | string[]) => {
				for (const key of [keys].flat()) {
					snapshots.delete(key);
				}
			},
		} as unknown as SnapshotBucket,
		now,
		newId: () => `ref${++nextId}`,
	});
	const created: {
		writer:
			| "notion"
			| "notion_append"
			| "doc"
			| "doc_append"
			| "sheet"
			| "slides";
		input: unknown;
		user: ChatUser;
		origin?: DocumentOrigin;
	}[] = [];
	const documents: ConversationDeps["documents"] = {
		notion: {
			async create(input, user) {
				created.push({ writer: "notion", input, user });
				return { title: input.title, url: NEW_NOTION_PAGE_URL };
			},
			async append(input, user, origin) {
				created.push({ writer: "notion_append", input, user, origin });
				return { title: "週次の振り返り", url: input.pageUrl };
			},
		},
		google: {
			async appendDocument(input, user, origin) {
				created.push({ writer: "doc_append", input, user, origin });
				return { title: "議事録", url: input.documentUrl };
			},
			async appendRows() {
				throw new Error("appendRows is not expected");
			},
			async createDocument(input, user) {
				created.push({ writer: "doc", input, user });
				return {
					title: input.title,
					url: NEW_GOOGLE_DOC_URL,
					sharedDomain: null,
				};
			},
			async createSpreadsheet(input, user) {
				created.push({ writer: "sheet", input, user });
				return {
					title: input.title,
					url: NEW_GOOGLE_SHEET_URL,
					sharedDomain: null,
				};
			},
			async createPresentation(input, user) {
				created.push({ writer: "slides", input, user });
				return {
					title: input.title,
					url: NEW_GOOGLE_SLIDES_URL,
					sharedDomain: null,
				};
			},
		},
	};
	const unlinked: Parameters<IssueUnlinker["unlink"]>[0][] = [];
	const active: RunRecord[] = [];
	const scheduled: { at: Date; target: ReminderTarget }[] = [];
	const conversation = (extra: Partial<ConversationDeps> = {}) =>
		new Conversation({
			env: {} as Env,
			messages: api.client,
			users,
			// The default asks Slack's API, which these tests do not fake.
			admins: async (user) => user.userId === alice.userId,
			channels,
			bindings,
			settings: new D1SettingsStore(db, now),
			userSettings: new D1UserSettingsStore(db, now),
			github: fake.github,
			store,
			answer: (input) => desk.answerWaiting(input),
			decisions: {
				open: () => decisionDesk.open(),
				answer: (input) => decisionDesk.answer(input),
			},
			directory: new D1ThreadDirectory(db, now),
			references: { reader, ledger },
			documents,
			expenses: {
				freee: {
					async session() {
						return null;
					},
				},
				accounting: new FreeeAccounting({ fetch: fakeFreee().fetch }),
			},
			files: {
				async download(file) {
					throw new ThreadFileError(
						"forbidden",
						`「${file.name}」を Slack から読めませんでした`,
					);
				},
			},
			hotels: null,
			restaurants: null,
			links: {
				async find() {
					return null;
				},
				async unlink(input) {
					unlinked.push(input);
				},
			},
			runs: {
				async activeOn(input) {
					return active.filter(
						(run) =>
							run.repo.toLowerCase() === input.repo.toLowerCase() &&
							run.issueNumber === input.issueNumber,
					);
				},
			},
			events: metrics.eventLog,
			schedule: async (at, target) => {
				scheduled.push({ at, target });
			},
			now,
			locale,
			...extra,
		});
	const turn = (posts: string[], user = alice) => ({
		threadId,
		threadUrl,
		channel,
		user,
		posts,
	});
	return {
		db,
		sqlite,
		bindings,
		users,
		run,
		store,
		desk,
		decisionStore,
		snapshots,
		readable,
		reads,
		created,
		documents,
		ledger,
		unlinked,
		active,
		scheduled,
		api,
		conversation,
		turn,
		events: metrics.events,
		...fake,
	};
}

/** The tools offered for real, in the order offered, leaving out the stand-ins of the held-back ones. */
function toolNames(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
) {
	return request?.tools
		?.filter((tool) => !isStandIn(tool))
		.map((tool) => ("name" in tool ? tool.name : null));
}

/** The `operation` enum of the `reminder` tool offered in `request`, or `undefined` when it is not offered. */
function reminderOperations(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): unknown {
	return operationsOf(request, "reminder");
}

/** The `operation` enum of the `calendar` tool offered in `request`, or `undefined` when it is not offered. */
function calendarOperations(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): unknown {
	return operationsOf(request, "calendar");
}

function operationsOf(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
	name: string,
): unknown {
	const tool = request?.tools?.find(
		(each) => "name" in each && each.name === name,
	) as
		| { input_schema: { properties: { operation?: { enum?: unknown } } } }
		| undefined;
	return tool?.input_schema.properties.operation?.enum;
}

/** The help's line, in Japanese, on starting a request with `request`'s `open`. */
function openRequestLine(): string {
	const line = helpWords("ja").extraLines.dev?.find(
		({ needs }) => needs === "open_requests",
	);
	if (line === undefined) {
		throw new Error("no line needs open_requests");
	}
	return line.text;
}

/** The names of the held-back tools offered as stand-ins that return their reason (`unavailableTool`). */
function standInNames(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): string[] {
	return (request?.tools ?? []).flatMap((tool) =>
		isStandIn(tool) && "name" in tool ? [tool.name] : [],
	);
}

function isStandIn(
	tool: NonNullable<
		Anthropic.Messages.MessageCreateParamsNonStreaming["tools"]
	>[number],
): boolean {
	return (
		"description" in tool && tool.description === UNAVAILABLE_TOOL_DESCRIPTION
	);
}

function userText(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): string {
	const content = request?.messages[0]?.content;
	if (typeof content === "string") {
		return content;
	}
	const first = content?.[0];
	return first?.type === "text" ? first.text : "";
}

/** Parses the JSON inside `<thread_state>` of the request's turn message. */
function threadState(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): unknown {
	const match = /<thread_state>\n([\s\S]*?)\n<\/thread_state>/.exec(
		userText(request),
	);
	return match?.[1] === undefined ? null : JSON.parse(match[1]);
}

function toolResult(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): Anthropic.Messages.ToolResultBlockParam | undefined {
	const content = request?.messages.at(-1)?.content;
	const [block] = Array.isArray(content) ? content : [];
	return block?.type === "tool_result" ? block : undefined;
}

afterEach(() => {
	vi.restoreAllMocks();
	fakeTool.registerUser = null;
});

describe("Conversation: tool が返す posts", () => {
	const CARD_TEXT = "予約の内容を確かめてください";
	const card: ThreadPost = { kind: "markdown", text: CARD_TEXT };
	const screenshots: ThreadPost = {
		kind: "screenshots",
		text: "画面です",
		images: [{ path: "/", key: "previews/1.png" }],
	};
	const postingTool = (): ConversationTool => {
		let calls = 0;
		return {
			name: "access",
			description: "posts を返す fake",
			inputSchema: { type: "object", properties: {} },
			async run() {
				calls++;
				return {
					reply: `準備しました ${calls}`,
					posts: calls === 1 ? [card] : [screenshots],
				};
			},
		};
	};

	it("posts はモデルに渡さず、turn の順に返し、reply は tool の順に投稿する", async () => {
		const { api, conversation, turn } = setup();
		fakeTool.registerUser = postingTool();
		api.respond(
			toolUse("access", { step: 1 }),
			toolUse("access", { step: 2 }, "toolu_2"),
			text("カードを出しました"),
		);
		const reply = await conversation().reply(turn(["予約して"]));

		expect(reply.text).toBe("準備しました 1\n\n準備しました 2");
		expect(reply.posts).toEqual([card, screenshots]);
		expect(reply.toolCalls.map((call) => call.output)).toEqual([
			{ reply: "準備しました 1" },
			{ reply: "準備しました 2" },
		]);
		expect(
			[api.requests[1], api.requests[2]].map(
				(request) => toolResult(request)?.content,
			),
		).toEqual([
			JSON.stringify({ reply: "準備しました 1" }),
			JSON.stringify({ reply: "準備しました 2" }),
		]);
		expect(JSON.stringify(api.requests)).not.toContain(CARD_TEXT);
	});

	it("返答の生成が失敗しても、実行済みの tool の posts は返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		fakeTool.registerUser = postingTool();
		api.respond(toolUse("access", {}));
		const reply = await conversation().reply(turn(["予約して"]));

		expect(reply.text).toContain("準備しました 1");
		expect(reply.posts).toEqual([card]);
	});
});

describe("Conversation: PR 一覧のカード", () => {
	it("list_pull_requests だけを呼んだターンは、返答を出さずカードだけを返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("list_pull_requests", {}),
			text("open な PR は0件です"),
		);
		const reply = await conversation().reply(turn(["開発状況どんな感じ"]));

		expect(reply.text).toBeNull();
		expect(reply.posts.map((post) => post.kind)).toEqual(["pull_requests"]);
	});

	it("ほかの tool も reply で答えたターンは、その reply だけを出す", async () => {
		const { api, conversation, turn } = setup();
		fakeTool.registerUser = {
			name: "access",
			description: "fake",
			inputSchema: { type: "object", properties: {} },
			async run() {
				return { reply: "登録しました" };
			},
		};
		api.respond(
			toolUse("list_pull_requests", {}),
			toolUse("access", {}, "toolu_2"),
			text("登録して、PR 一覧を出しました"),
		);
		const reply = await conversation().reply(
			turn(["bob を登録して、開発状況も教えて"]),
		);

		expect(reply.text).toBe("登録しました");
	});

	it("reply も posts も返さなかった tool があるターンは、reply のあとにモデルの文を出す", async () => {
		const { api, conversation, turn } = setup();
		fakeTool.registerUser = {
			name: "access",
			description: "fake",
			inputSchema: { type: "object", properties: {} },
			async run() {
				return { reply: "登録しました" };
			},
		};
		api.respond(
			toolUse("access", {}),
			toolUse("no_such_tool", {}, "toolu_2"),
			text("もう一つは今はできません"),
		);
		const reply = await conversation().reply(turn(["bob を登録して"]));

		expect(reply.text).toBe("登録しました\n\nもう一つは今はできません");
	});
});

describe("Conversation: 同じ tool の呼び直し", () => {
	const countingTool = (): ConversationTool & { runs: () => number } => {
		let calls = 0;
		return {
			name: "access",
			description: "呼ばれた回数を返す fake",
			inputSchema: { type: "object", properties: {} },
			async run() {
				calls++;
				return { reply: `登録しました ${calls}` };
			},
			runs: () => calls,
		};
	};

	it("同じターンで同じ入力の呼び直しは実行せず、前の結果を返して repeated を付ける", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const tool = countingTool();
		fakeTool.registerUser = tool;
		api.respond(
			toolUse("access", { login: "bob" }),
			toolUse("access", { login: "bob" }, "toolu_2"),
			text("登録しました"),
		);
		const reply = await conversation().reply(turn(["bob を登録して"]));

		expect(tool.runs()).toBe(1);
		expect(reply.toolCalls).toEqual([
			{
				name: "access",
				input: { login: "bob" },
				output: { reply: "登録しました 1" },
				error: null,
			},
			{
				name: "access",
				input: { login: "bob" },
				output: { reply: "登録しました 1" },
				error: null,
				repeated: true,
			},
		]);
		expect(toolResult(api.requests[2])?.content).toBe(
			JSON.stringify({ reply: "登録しました 1" }),
		);
	});

	it("入力が違えば呼び直しても実行する", async () => {
		const { api, conversation, turn } = setup();
		const tool = countingTool();
		fakeTool.registerUser = tool;
		api.respond(
			toolUse("access", { login: "bob" }),
			toolUse("access", { login: "carol" }, "toolu_2"),
			text("登録しました"),
		);
		await conversation().reply(turn(["bob と carol を登録して"]));

		expect(tool.runs()).toBe(2);
	});

	it("1つの応答の同じ入力の呼び出しも1回だけ実行する", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const tool = countingTool();
		fakeTool.registerUser = tool;
		api.respond(
			toolUses(
				{ name: "access", input: { login: "bob" } },
				{ name: "access", input: { login: "bob" } },
			),
			text("登録しました"),
		);
		const reply = await conversation().reply(turn(["bob を登録して"]));

		expect(tool.runs()).toBe(1);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			true,
		]);
	});

	const operationTool = (
		readOnly: ConversationTool["readOnly"],
	): ConversationTool & { runs: () => number } => {
		let calls = 0;
		return {
			name: "access",
			description: "操作を引数で受け、呼ばれた回数を返す fake",
			inputSchema: { type: "object", properties: {} },
			readOnly,
			async run() {
				calls++;
				return { count: calls };
			},
			runs: () => calls,
		};
	};
	const readsOnList = (input: unknown): boolean =>
		(input as { operation?: unknown }).operation === "list";

	it("関数の readOnly が true を返す入力は、同じターンに同じ入力で呼び直しても実行し直す", async () => {
		const { api, conversation, turn } = setup();
		const tool = operationTool(readsOnList);
		fakeTool.registerUser = tool;
		api.respond(
			toolUse("access", { operation: "list" }),
			toolUse("access", { operation: "list" }, "toolu_2"),
			text("一覧です"),
		);
		const reply = await conversation().reply(turn(["一覧を見せて"]));

		expect(tool.runs()).toBe(2);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			undefined,
		]);
		expect(toolResult(api.requests[2])?.content).toBe(
			JSON.stringify({ count: 2 }),
		);
	});

	it("関数の readOnly が false を返す入力は、同じ入力の呼び直しを実行せず前の結果を返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const tool = operationTool(readsOnList);
		fakeTool.registerUser = tool;
		api.respond(
			toolUse("access", { operation: "add" }),
			toolUse("access", { operation: "add" }, "toolu_2"),
			text("足しました"),
		);
		const reply = await conversation().reply(turn(["足して"]));

		expect(tool.runs()).toBe(1);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			true,
		]);
		expect(toolResult(api.requests[2])?.content).toBe(
			JSON.stringify({ count: 1 }),
		);
	});

	it("関数の readOnly が投げた入力は、読むだけと見なさず前の結果を返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const tool = operationTool(() => {
			throw new Error("判定できない");
		});
		fakeTool.registerUser = tool;
		api.respond(
			toolUse("access", { operation: "list" }),
			toolUse("access", { operation: "list" }, "toolu_2"),
			text("一覧です"),
		);
		const reply = await conversation().reply(turn(["一覧を見せて"]));

		expect(tool.runs()).toBe(1);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			true,
		]);
	});

	it("返答の生成が失敗したとき、呼び直しの分の reply は重ねない", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		fakeTool.registerUser = countingTool();
		api.respond(
			toolUse("access", { login: "bob" }),
			toolUse("access", { login: "bob" }, "toolu_2"),
		);
		const reply = await conversation().reply(turn(["bob を登録して"]));

		expect(reply.text?.match(/登録しました 1/g)).toHaveLength(1);
	});
});

describe("Conversation: 1つの応答の複数の tool", () => {
	it("同時に走らせ、結果と reply は応答の順に返す", async () => {
		const { api, conversation, turn } = setup();
		let carolStarted: () => void = () => {};
		const carol = new Promise<void>((resolve) => {
			carolStarted = resolve;
		});
		fakeTool.registerUser = {
			name: "access",
			description: "bob の分は carol の分が始まるまで終わらない fake",
			inputSchema: { type: "object", properties: {} },
			async run(input) {
				const { login } = input as { login: string };
				if (login === "bob") {
					await carol;
				} else {
					carolStarted();
				}
				return { reply: `登録しました ${login}` };
			},
		};
		api.respond(
			toolUses(
				{ name: "access", input: { login: "bob" } },
				{ name: "access", input: { login: "carol" } },
			),
			text("登録しました"),
		);
		const reply = await conversation().reply(turn(["bob と carol を登録して"]));

		expect(reply.text).toBe("登録しました bob\n\n登録しました carol");
		const results = api.requests[1]?.messages.at(-1)?.content;
		expect(
			Array.isArray(results) &&
				results.map((block) =>
					block.type === "tool_result" ? block.tool_use_id : null,
				),
		).toEqual(["toolu_1", "toolu_2"]);
	});
});

describe("Conversation: プロンプトキャッシュ", () => {
	it("system prompt と会話の末尾にキャッシュの区切りを置く", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("はい"));
		await conversation().reply(turn(["こんにちは"]));

		const [request] = api.requests;
		expect(request?.system).toEqual([
			expect.objectContaining({ cache_control: { type: "ephemeral" } }),
		]);
		expect(request?.cache_control).toEqual({ type: "ephemeral" });
	});
});

describe("Conversation: 依頼", () => {
	it("親 Issue を依頼者に割り当てられなくても依頼は通し、warning で伝える", async () => {
		const { api, conversation, turn, github, store } = setup();
		github.addAssignees = async () => {
			throw new Error("assign failed");
		};
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		const reply = await conversation().reply(turn(["通知設定を作り直したい"]));

		expect(reply.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: {
					filed: true,
					warning: "親 Issue を alice-gh さんに割り当てられませんでした",
				},
			},
		]);
		expect(store.latestRequest()).toMatchObject({ status: "planning" });
	});

	it("依頼の投稿で request の open を呼び、planning 付きの親 Issue を作って計画中と返す", async () => {
		const { api, conversation, turn, calls, store, sqlite } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: false,
			}),
			text("計画しています: https://github.com/x/y/1"),
		);
		const reply = await conversation().reply(
			turn(["通知設定の画面を作り直したい"]),
		);

		expect(reply.text).toBe("計画しています: https://github.com/x/y/1");
		expect(reply.toolCalls).toMatchObject([{ name: "request", error: null }]);
		expect(calls).toEqual([
			{
				method: "createIssue",
				input: {
					repo: "acme/app",
					title: "通知設定の画面を作り直す",
					body: parentIssueBody("通知設定の画面を作り直したい", threadUrl),
					labels: ["planning"],
				},
			},
			{
				method: "addAssignees",
				input: { repo: "acme/app", issue: 1, assignees: ["alice-gh"] },
			},
		]);
		expect(store.latestRequest()).toMatchObject({
			repo: "acme/app",
			issueNumber: 1,
			status: "planning",
			delegateAll: false,
			requestedBy: alice,
		});
		expect(
			sqlite.prepare("SELECT thread_id, repo, issue_number FROM threads").all(),
		).toEqual([{ thread_id: threadId, repo: "acme/app", issue_number: 1 }]);

		const [first, second] = api.requests;
		expect(first?.model).toBe(DEFAULT_CONVERSATION_MODEL);
		expect(toolNames(first)).toEqual([
			"ask_repo",
			"list_pull_requests",
			"reference",
			"request",
			...ACCOUNT_TOOLS,
			...DOCUMENT_TOOLS,
			"web_search",
			"show_help",
		]);
		expect(userText(first)).toContain("通知設定の画面を作り直したい");
		expect(toolResult(second)).toMatchObject({
			type: "tool_result",
			tool_use_id: "toolu_1",
		});
		expect(JSON.parse(String(toolResult(second)?.content))).toMatchObject({
			reply: "計画しています: https://github.com/x/y/1",
			issue_url: "https://github.com/x/y/1",
		});
	});

	it("連続投稿は1回で答え、「全部任せて」なら全部任せるとして記録する", async () => {
		const { api, conversation, turn, calls, store } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "一覧を CSV で出せるようにする。細かいところは任せる",
				title: "CSV 出力",
				delegate_all: true,
			}),
			text("計画しています: https://github.com/x/y/1"),
		);
		await conversation().reply(
			turn(["一覧を CSV で出せるようにしたい", "細かいところは全部任せて"]),
		);

		expect(api.requests).toHaveLength(2);
		expect(userText(api.requests[0])).toMatch(
			/CSV で出せるように[\s\S]*全部任せて/,
		);
		expect(calls[0]?.input).toMatchObject({
			body: parentIssueBody(
				"一覧を CSV で出せるようにする。細かいところは任せる",
				threadUrl,
			),
		});
		expect(store.latestRequest()?.delegateAll).toBe(true);
	});

	it("親 Issue を作れなければ依頼を取り消し、GitHub の理由をそのまま1回だけ投稿して、model には投稿済みと返す", async () => {
		const { api, conversation, turn, github, store } = setup();
		github.createIssue = async () => {
			throw forbidden();
		};
		vi.spyOn(console, "warn").mockImplementation(() => {});
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("GitHub に断られたため、Issue を作れませんでした"),
		);
		const reply = await conversation().reply(turn(["x を直して"]));

		expect(reply.text).toBe(forbidden().reason);
		expect(reply.toolCalls[0]).toMatchObject({
			error: postedToolError(forbidden().reason),
			posted: forbidden().reason,
		});
		expect(toolResult(api.requests[1])).toMatchObject({
			is_error: true,
			content: postedToolError(forbidden().reason),
		});
		expect(store.latestRequest()?.status).toBe("cancelled");
	});

	it("同じ入力で呼び直しても、投稿済みの理由は1回だけ投稿する", async () => {
		const { api, conversation, turn, github } = setup();
		let attempts = 0;
		github.createIssue = async () => {
			attempts++;
			throw forbidden();
		};
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const input = {
			operation: "open",
			request: "x を直す",
			title: "x",
			delegate_all: false,
		};
		api.respond(
			toolUse("request", input),
			toolUse("request", input, "toolu_2"),
			text("権限がないため作れませんでした"),
		);
		const reply = await conversation().reply(turn(["x を直して"]));

		expect(reply.toolCalls).toMatchObject([
			{ posted: forbidden().reason },
			{ posted: forbidden().reason, repeated: true },
		]);
		expect(attempts).toBe(1);
		expect(reply.text).toBe(forbidden().reason);
	});

	it("ターンが途中で止まっても、投稿済みとモデルに伝えた理由は投稿する", async () => {
		const { api, conversation, turn, github } = setup();
		github.createIssue = async () => {
			throw forbidden();
		};
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
		);
		const reply = await conversation().reply(turn(["x を直して"]));

		expect(reply.text).toBe(
			`${forbidden().reason}\n${MODEL_UNAVAILABLE_REPLY}`,
		);
	});

	it("計画中の依頼があるスレッドでは親 Issue を作らない", async () => {
		const { api, conversation, turn, run, calls } = setup();
		insertRequest(run, "planning");
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "別件",
				delegate_all: false,
			}),
			text("新しいスレッドでお願いします"),
		);
		const reply = await conversation().reply(turn(["別件もお願い"]));

		expect(operationsOf(api.requests[0], "request")).toContain("open");
		expect(reply.toolCalls[0]?.posted).toMatch(/計画中か回答待ち/);
		expect(reply.text).toBe(reply.toolCalls[0]?.posted);
		expect(calls).toEqual([]);
	});

	it.each(["planning", "waiting"] as const)(
		"%s の依頼があるスレッドでも request の enum に open を出し、呼ばれたら unfinishedRequest を投稿して起票も依頼の変更もしない",
		async (status) => {
			const { api, conversation, turn, run, calls, store } = setup();
			insertRequest(run, status);
			const before = store.latestRequest();
			api.respond(
				toolUse("request", {
					operation: "open",
					request: "CSV 出力を足したい",
					title: "CSV 出力",
					delegate_all: false,
				}),
				text("…"),
			);
			const reply = await conversation().reply(turn(["CSV 出力もお願い"]));

			expect(operationsOf(api.requests[0], "request")).toContain("open");
			expect(reply.toolCalls[0]).toMatchObject({
				name: "request",
				posted: requestWords("ja").unfinishedRequest,
			});
			expect(reply.text).toBe(requestWords("ja").unfinishedRequest);
			expect(calls.map((call) => call.method)).not.toContain("createIssue");
			expect(store.latestRequest()).toEqual(before);
		},
	);

	it("親 Issue を閉じられず取り消せなければ、どこまで済んだかをそのまま1回だけ投稿する", async () => {
		const { api, conversation, turn, run, github, store } = setup();
		insertRequest(run, "planning");
		github.closeIssue = async () => {
			throw forbidden();
		};
		api.respond(
			toolUse("request", { operation: "cancel" }),
			text("GitHub に断られたため、取り消せませんでした"),
		);
		const reply = await conversation().reply(turn(["この依頼を取り消して"]));

		const posted = reply.toolCalls[0]?.posted;
		expect(posted).toContain(forbidden().reason);
		expect(reply.toolCalls[0]?.error).toBe(postedToolError(posted ?? ""));
		expect(reply.text).toBe(posted);
		expect(store.latestRequest()?.status).toBe("planning");
	});

	it("チャンネルが紐付いていなくても request の enum に open を出し、呼ばれたら紐付けの理由だけを投稿して起票しない", async () => {
		const { api, conversation, turn, calls, store } = setup({ bound: false });
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
			}),
			text("紐付けてください"),
		);
		const reply = await conversation().reply(turn(["通知設定を作り直したい"]));

		expect(toolNames(api.requests[0])).toEqual([
			"reference",
			"request",
			...ACCOUNT_TOOLS,
			...DOCUMENT_TOOLS,
			"web_search",
			"show_help",
		]);
		expect(operationsOf(api.requests[0], "request")).toContain("open");
		expect(reply.toolCalls[0]).toMatchObject({
			name: "request",
			posted: channelWords("ja").notBound,
		});
		expect(reply.text).toBe(channelWords("ja").notBound);
		expect(userText(api.requests[0])).not.toContain(
			channelWords("ja").notBound,
		);
		expect(calls).toEqual([]);
		expect(store.latestRequest()).toBeNull();
	});
});

describe("Conversation: repo への質問", () => {
	const question =
		"リマインダーを取り消せるのは誰か。コードではどう判定しているか";

	it("紐付いたチャンネルでは ask_repo で質問を記録して investigator.yml を起動し、調べていると返す", async () => {
		const { api, conversation, turn, calls, db } = setup();
		const investigations = new D1InvestigationStore(db);
		api.respond(toolUse("ask_repo", { question }), text("調べています"));
		const reply = await conversation({ investigations }).reply(
			turn(["リマインダーを取り消せるのは誰？コードではどうなってる？"]),
		);

		const output = reply.toolCalls[0]?.output as {
			reply: string;
			investigation_id: string;
		};
		expect(reply.toolCalls[0]).toMatchObject({ name: "ask_repo", error: null });
		expect(output.reply).toBe(
			investigationWords("ja").investigating(
				"acme/app" as RepoName,
				"https://github.com/acme/app/actions/workflows/investigator.yml",
			),
		);
		expect(calls).toEqual([
			{
				method: "dispatchWorkflow",
				input: {
					repo: "acme/app",
					workflow: "investigator.yml",
					inputs: { question, "investigation-id": output.investigation_id },
				},
			},
		]);
		expect(await investigations.find(output.investigation_id)).toMatchObject({
			repo: "acme/app",
			threadId,
			requestedBy: "alice-gh",
			question,
			status: "dispatched",
		});
	});

	it("チャンネルが紐付いていなければ ask_repo を渡さず、呼ばれたら紐付けの理由だけを返す", async () => {
		const { api, conversation, turn, calls } = setup({ bound: false });
		api.respond(toolUse("ask_repo", { question }), text("紐付けてください"));
		const reply = await conversation().reply(
			turn(["リマインダーを取り消せるのは誰？"]),
		);

		expect(toolNames(api.requests[0])).not.toContain("ask_repo");
		expect(reply.text).toBe(channelWords("ja").notBound);
		expect(calls).toEqual([]);
	});

	it("GitHub と連携していない人には ask_repo を渡さず、連携の理由を返す", async () => {
		const { api, conversation, turn, calls } = setup();
		api.respond(toolUse("ask_repo", { question }), text("登録してください"));
		const reply = await conversation().reply(
			turn(["リマインダーを取り消せるのは誰？"], mallory),
		);

		expect(toolNames(api.requests[0])).not.toContain("ask_repo");
		expect(reply.text).toBe(NOT_REGISTERED_REASON);
		expect(calls).toEqual([]);
	});
});

describe("Conversation: スレッドの履歴", () => {
	it("履歴を <history> として投稿の前に見せ、履歴が無ければ出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("どんな列にしますか？"), text("はい"));
		await conversation().reply({
			...turn(["できた"]),
			history: [
				{ role: "user", user: alice, text: "スプレッドシートを作って", at: 1 },
				{ role: "agent", text: "Google と連携してください", at: 2 },
			],
		});
		await conversation().reply(turn(["こんにちは"]));

		const [withHistory, without] = api.requests;
		expect(userText(withHistory)).toContain(
			'</thread_state>\n<history>\n<post user="slack:U0ALICE">\nスプレッドシートを作って\n</post>\n<reply>\nGoogle と連携してください\n</reply>\n</history>\n<posts>\n<post>\nできた\n</post>',
		);
		expect(userText(without)).not.toContain("<history>");
	});

	it("投稿に付いたファイルを <files> として投稿の後に番号付きで見せ、無ければ出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("受け取りました"), text("はい"));
		await conversation().reply({
			...turn(["これ経費にして"]),
			files: [
				{
					name: "receipt.jpg",
					mimeType: "image/jpeg",
					size: 2048,
					url: "https://files.slack.com/files-pri/T1-F1/receipt.jpg",
				},
				{
					name: "memo",
					mimeType: null,
					size: null,
					url: "https://files.slack.com/files-pri/T1-F2/memo",
				},
			],
		});
		await conversation().reply(turn(["こんにちは"]));

		const [withFiles, without] = api.requests;
		expect(userText(withFiles)).toContain(
			"</posts>\n<files>\n1. receipt.jpg (image/jpeg, 2048 bytes) - not read: 「receipt.jpg」を Slack から読めませんでした\n2. memo (unknown type, unknown size) - not read: 「memo」を Slack から読めませんでした\n</files>",
		);
		expect(userText(withFiles)).not.toContain("files-pri");
		expect(userText(without)).not.toContain("<files>");
	});

	it("request の open の本文は投稿や履歴ではなく、モデルが書いた決定案にする", async () => {
		const { api, conversation, turn, calls } = setup();
		const summary =
			"議事録を取る方法を整理する。agent が挙げた案のうち、会議の文字起こしから議事録を作る案を進める";
		api.respond(
			toolUse("request", {
				operation: "open",
				request: summary,
				title: "議事録の取り方を整理する",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		await conversation().reply({
			...turn(["とりあえず planner に投げておいて"]),
			history: [
				{
					role: "user",
					user: alice,
					text: "山田商事の yamada@example.com との会議の議事録を取りたい",
					at: 1,
				},
				{ role: "agent", text: "1. 会議の文字起こしから作る", at: 2 },
			],
		});

		expect(calls).toMatchObject([
			{
				method: "createIssue",
				input: { body: parentIssueBody(summary, threadUrl) },
			},
			{ method: "addAssignees" },
		]);
	});

	it("request の open の決定案が空なら起票せず、モデルに書き直させる", async () => {
		const { api, conversation, turn, calls } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "  ",
				title: "x",
				delegate_all: false,
			}),
			text("書き直します"),
		);
		await conversation().reply(turn(["x を直して"]));

		expect(toolResult(api.requests[1])).toMatchObject({
			is_error: true,
			content: requestWords("ja").emptyRequest,
		});
		expect(calls).toEqual([]);
	});
});

describe("Conversation: 判断材料", () => {
	const slackUrl = "https://acme.slack.com/archives/C0SPEC/p1700000000000200";
	const snapshot: ReferenceSnapshot = {
		title: "Slack #spec のスレッド: 通知の仕様",
		url: slackUrl,
		contentType: "application/json",
		body: '{"messages":[]}',
	};

	it("依頼と一緒に渡されたリンクを読み、登録してから planning を付ける", async () => {
		const {
			api,
			conversation,
			turn,
			calls,
			sqlite,
			snapshots,
			readable,
			reads,
		} = setup();
		readable.set(slackUrl, snapshot);
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: false,
				reference_urls: [slackUrl, ` ${slackUrl} `],
			}),
			text("ok"),
		);
		const reply = await conversation().reply(
			turn([`この仕様で通知設定を作り直したい ${slackUrl}`]),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: {
					reply: `計画しています: https://github.com/x/y/1\n判断材料: ${snapshot.title}`,
					references: [snapshot.title],
				},
			},
		]);
		expect(reads).toEqual([{ url: slackUrl, user: alice }]);
		expect(calls).toMatchObject([
			{ method: "createIssue", input: { labels: [] } },
			{
				method: "addLabels",
				input: { repo: "acme/app", issue: 1, labels: ["planning"] },
			},
			{ method: "addAssignees" },
		]);
		expect(
			sqlite
				.prepare(
					"SELECT id, repo, issue_number, position, title, url, content_type, snapshot_key FROM issue_references",
				)
				.all(),
		).toEqual([
			{
				id: "ref1",
				repo: "acme/app",
				issue_number: 1,
				position: 0,
				title: snapshot.title,
				url: slackUrl,
				content_type: "application/json",
				snapshot_key: "references/ref1",
			},
		]);
		expect(snapshots.get("references/ref1")).toBe(snapshot.body);
	});

	it("読めない資料があれば何も起票せず、理由をそのまま投稿する", async () => {
		const { api, conversation, turn, calls, store } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
				reference_urls: [slackUrl],
			}),
			text("読めませんでした"),
		);
		const reply = await conversation().reply(turn([`これで ${slackUrl}`]));

		const reason = "依頼した人が入っていない非公開チャンネルのため読めません";
		expect(reply.toolCalls).toMatchObject([
			{ name: "request", error: postedToolError(reason), posted: reason },
		]);
		expect(reply.text).toBe(reason);
		expect(calls).toEqual([]);
		expect(store.latestRequest()).toBeNull();
	});

	it("資料の登録に失敗したら planner を起動せず、依頼を取り消して Issue を伝える", async () => {
		const { api, conversation, turn, calls, store, readable } = setup();
		readable.set(slackUrl, snapshot);
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
				reference_urls: [slackUrl],
			}),
			text("失敗しました"),
		);
		const failing = {
			add: async () => {
				throw new Error("D1 is down");
			},
			list: async () => [],
			remove: async () => null,
		};
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reply = await conversation({
			references: {
				reader: { read: async () => snapshot },
				ledger: failing,
			},
		}).reply(turn([`これで ${slackUrl}`]));

		expect(reply.toolCalls[0]?.posted).toBe(
			requestWords("ja").plannerNotStarted("https://github.com/x/y/1"),
		);
		expect(reply.text).toBe(reply.toolCalls[0]?.posted);
		expect(calls.map((call) => call.method)).toEqual(["createIssue"]);
		expect(store.latestRequest()?.status).toBe("cancelled");
	});

	it("計画中の依頼に reference の add で資料を足し、同じリンクは読み直して差し替える", async () => {
		const { api, conversation, turn, run, sqlite, snapshots, readable } =
			setup();
		insertRequest(run, "planning");
		readable.set(slackUrl, snapshot);
		api.respond(
			toolUse("reference", { operation: "add", url: slackUrl }),
			text("ok"),
		);
		const first = await conversation().reply(turn([`これも見て ${slackUrl}`]));

		expect(toolNames(api.requests[0])).toContain("reference");
		expect(operationsOf(api.requests[0], "reference")).toEqual([
			"add",
			"remove",
		]);
		expect(first.toolCalls).toMatchObject([
			{
				name: "reference",
				error: null,
				output: {
					reply: `判断材料に足しました: ${snapshot.title}\nplanner は次に計画するときにこの資料を読みます`,
					refreshed: false,
				},
			},
		]);

		readable.set(slackUrl, { ...snapshot, body: '{"messages":[1]}' });
		api.respond(
			toolUse("reference", { operation: "add", url: slackUrl }),
			text("ok"),
		);
		const second = await conversation().reply(turn(["さっきのを読み直して"]));

		expect(second.toolCalls[0]?.output).toMatchObject({ refreshed: true });
		expect(
			sqlite
				.prepare(
					"SELECT id, issue_number, position, snapshot_key FROM issue_references",
				)
				.all(),
		).toEqual([
			{
				id: "ref1",
				issue_number: 42,
				position: 0,
				snapshot_key: "references/ref1",
			},
		]);
		expect(snapshots.get("references/ref1")).toBe('{"messages":[1]}');
	});

	it("依頼の無い・起票済み・取り消し済み・Issue 作成中のスレッドでは、資料を足さずに読むだけの reference を渡す", async () => {
		const { api, conversation, turn, run } = setup();
		api.respond(text("まず依頼をください"));
		await conversation().reply(turn([`これ読んで ${slackUrl}`]));
		insertRequest(run, "filed");
		api.respond(text("起票済みです"));
		await conversation().reply(turn([`これ読んで ${slackUrl}`]));
		insertRequest(run, "cancelled");
		api.respond(text("取り消し済みです"));
		await conversation().reply(turn([`これ読んで ${slackUrl}`]));
		run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', NULL, 'planning', 'slack', 'U1', 0, 0)",
		);
		api.respond(text("Issue を作っています"));
		await conversation().reply(turn([`これ読んで ${slackUrl}`]));

		expect(api.requests).toHaveLength(4);
		for (const request of api.requests) {
			const [readOnly] = (request.tools ?? []).filter(
				(tool) => "name" in tool && tool.name === "reference",
			);
			expect(readOnly).toMatchObject({
				input_schema: {
					properties: { operation: { enum: ["read"] } },
					required: ["operation", "url"],
				},
			});
			expect(JSON.stringify(readOnly)).not.toContain('"file"');
		}
	});

	it("依頼の無いスレッドでは GitHub と連携していない人にもリンクを読ませ、結果は外で書かれたものとして渡す", async () => {
		const { api, conversation, turn, readable, snapshots } = setup();
		const docUrl = "https://docs.google.com/document/d/DOC1/edit";
		readable.set(docUrl, {
			url: docUrl,
			title: "要件メモ",
			contentType: "text/markdown",
			body: "# 要件\n- 国内でデータを処理する",
		});
		api.respond(
			toolUse("reference", { operation: "read", url: docUrl }),
			text("国内でのデータ処理が要件です"),
		);
		const reply = await conversation().reply(
			turn([`このドキュメントの要点は？ ${docUrl}`], mallory),
		);

		expect(reply.text).toBe("国内でのデータ処理が要件です");
		expect(reply.toolCalls[0]).toMatchObject({
			name: "reference",
			error: null,
			output: { title: "要件メモ", url: docUrl, truncated: false },
		});
		const content = toolResult(api.requests[1])?.content;
		expect(Array.isArray(content) ? content[0] : content).toEqual({
			type: "text",
			text: UNTRUSTED_OUTPUT_NOTE,
		});
		expect(JSON.stringify(content)).toContain("国内でデータを処理する");
		expect(snapshots.size).toBe(0);
	});

	it("計画中のスレッドでも GitHub と連携していない人には reference の read だけを出し、add と remove には連携を求める理由を返す", async () => {
		const docUrl = "https://docs.google.com/document/d/DOC1/edit";
		const planning = () => {
			const fixture = setup();
			insertRequest(fixture.run, "planning");
			fixture.readable.set(docUrl, {
				url: docUrl,
				title: "要件メモ",
				contentType: "text/markdown",
				body: "# 要件\n- 国内でデータを処理する",
			});
			return fixture;
		};

		const reading = planning();
		reading.api.respond(
			toolUse("reference", { operation: "read", url: docUrl }),
			text("国内でのデータ処理が要件です"),
		);
		const read = await reading
			.conversation()
			.reply(reading.turn([`このドキュメントの要点は？ ${docUrl}`], mallory));
		expect(operationsOf(reading.api.requests[0], "reference")).toEqual([
			"read",
		]);
		expect(read.text).toBe("国内でのデータ処理が要件です");
		expect(read.toolCalls[0]).toMatchObject({
			name: "reference",
			error: null,
			output: { title: "要件メモ", url: docUrl },
		});

		for (const operation of ["add", "remove"]) {
			const fixture = planning();
			fixture.api.respond(
				toolUse("reference", { operation, url: docUrl }),
				text("…"),
			);
			const reply = await fixture
				.conversation()
				.reply(fixture.turn([`資料をお願い ${docUrl}`], mallory));
			expect(reply.text, operation).toBe(NOT_REGISTERED_REASON);
			expect(fixture.snapshots.size).toBe(0);
		}
	});
});

describe("Conversation: 添付ファイル", () => {
	const shot: ThreadFile = {
		name: "error.png",
		mimeType: "image/png",
		size: 3,
		url: "https://files.slack.com/files-pri/T1-F1/error.png",
	};
	const book: ThreadFile = {
		name: "book.xlsx",
		mimeType: "application/vnd.ms-excel",
		size: 4,
		url: "https://files.slack.com/files-pri/T1-F2/book.xlsx",
	};
	const files: ConversationDeps["files"] = {
		async download(file, options) {
			if (!options.accept(file.mimeType ?? "")) {
				throw new ThreadFileError("unsupported_type", "unsupported");
			}
			return {
				bytes: new TextEncoder().encode("png"),
				name: file.name,
				mimeType: file.mimeType ?? "",
			};
		},
	};

	it("登録した人の添付を読んでターンの本文の後に置き、<files> に読めたかどうかを書く", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("ボタンが押せないエラーですね"));
		await conversation({ files }).reply({
			...turn(["これ直して"]),
			files: [shot, book],
		});

		const content = api.requests[0]?.messages[0]?.content;
		expect(userText(api.requests[0])).toContain(
			"<files>\n1. error.png (image/png, 3 bytes) - shown below\n2. book.xlsx (application/vnd.ms-excel, 4 bytes) - not read: 画像・PDF・テキスト以外のファイルは読めません\n</files>",
		);
		expect(Array.isArray(content) ? content.slice(1) : content).toEqual([
			{ type: "text", text: "File 1: error.png" },
			{
				type: "image",
				source: {
					type: "base64",
					media_type: "image/png",
					data: Buffer.from("png").toString("base64"),
				},
			},
		]);
	});

	it("未登録の人の添付も読んでモデルに見せる", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("エラーの画面ですね"));
		const downloaded: string[] = [];
		await conversation({
			files: {
				async download(file, options) {
					downloaded.push(file.name);
					return files.download(file, options);
				},
			},
		}).reply({ ...turn(["これ直して"], mallory), files: [shot] });

		expect(downloaded).toEqual(["error.png"]);
		expect(userText(api.requests[0])).toContain(
			"<files>\n1. error.png (image/png, 3 bytes) - shown below\n</files>",
		);
	});

	it("本文の無い、ファイルだけの投稿にも答える", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("エラーの画面ですね。どうしますか？"));
		const reply = await conversation({ files }).reply({
			...turn([""]),
			files: [shot],
		});

		expect(reply.text).toBe("エラーの画面ですね。どうしますか？");
		expect(userText(api.requests[0])).toContain("1. error.png");
	});

	it("API がファイルごと断ったら、ファイルを外して読めなかったと書いて答え直す", async () => {
		const { api, conversation, turn } = setup();
		const sent: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
		api.respond(text("画像は読めませんでした"));
		const reply = await conversation({
			files,
			messages: {
				async create(params) {
					sent.push(structuredClone(params));
					if (sent.length === 1) {
						throw new Anthropic.BadRequestError(
							400,
							undefined,
							"image exceeds max allowed size",
							new Headers(),
						);
					}
					return api.client.create(params);
				},
			},
		}).reply({ ...turn(["これ直して"]), files: [shot] });

		expect(reply.text).toBe("画像は読めませんでした");
		expect(Array.isArray(sent[0]?.messages[0]?.content)).toBe(true);
		expect(sent[1]?.messages[0]?.content).toEqual(
			expect.stringContaining(
				"1. error.png (image/png, 3 bytes) - not read: このファイルは会話のモデルに渡せませんでした",
			),
		);
	});

	it("request の open の reference_files の添付を判断材料に登録し、投稿に文が無くても決定案を本文にして起票する", async () => {
		const { api, conversation, turn, calls, sqlite, snapshots } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "添付のスクリーンショットに出ているエラーを直す",
				title: "エラーを直す",
				delegate_all: false,
				reference_files: [1],
			}),
			text("ok"),
		);
		const reply = await conversation({ files }).reply({
			...turn([""]),
			files: [shot],
		});

		expect(reply.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: { references: ["error.png"] },
			},
		]);
		expect(calls[0]).toMatchObject({
			method: "createIssue",
			input: {
				body: parentIssueBody(
					"添付のスクリーンショットに出ているエラーを直す",
					threadUrl,
				),
			},
		});
		expect(
			sqlite
				.prepare("SELECT title, url, content_type FROM issue_references")
				.all(),
		).toEqual([
			{
				title: "error.png",
				url: shot.url,
				content_type: "image/png",
			},
		]);
		expect(snapshots.get("references/ref1")).toBe(
			String(new TextEncoder().encode("png")),
		);
	});

	it("reference の add の file で添付を計画中の依頼の判断材料に足し、無い番号は断る", async () => {
		const { api, conversation, turn, run, sqlite } = setup();
		insertRequest(run, "planning");
		api.respond(
			toolUse("reference", { operation: "add", file: 2 }),
			text("ありません"),
			toolUse("reference", { operation: "add", file: 1 }),
			text("ok"),
		);
		const missing = await conversation({ files }).reply({
			...turn(["これも見て"]),
			files: [shot],
		});
		const added = await conversation({ files }).reply({
			...turn(["これも見て"]),
			files: [shot],
		});

		expect(missing.toolCalls[0]?.error).toBe(
			"2 番のファイルはありません。付いているのは 1 件です",
		);
		expect(added.toolCalls[0]).toMatchObject({ error: null });
		expect(
			sqlite.prepare("SELECT issue_number, url FROM issue_references").all(),
		).toEqual([{ issue_number: 42, url: shot.url }]);
	});
});

describe("Conversation: 無効にした tool のグループ", () => {
	it("disabledTools のグループの tool は渡さず、ヘルプにも出さない", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(toolUse("show_help", {}), text(HELP_LEAD));
		const reply = await conversation({
			disabledTools: new Set(["documents", "hotels", "web"]),
		}).reply(turn(["何ができる？"]));

		expect(toolNames(api.requests[0])).toEqual([
			"reference",
			"request",
			...ACCOUNT_TOOLS,
			"freee",
			"search_restaurants",
			"show_help",
		]);
		const [help] = reply.posts;
		const markdown = help?.kind === "markdown" ? help.text : "";
		expect(markdown).not.toContain("Notion");
		expect(markdown).not.toContain("楽天トラベル");
		expect(markdown).not.toContain("Web で調べ");
	});

	const tasksClient = {
		listTaskLists: async () => null,
		listTasks: async () => null,
		dueTasks: async () => null,
		addTask: async () => null,
		updateTask: async () => null,
		deleteTask: async () => null,
	};

	it("予定の変更の desk と ToDo を渡せば calendar の変更の操作と task を渡し、ヘルプにも出す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(toolUse("show_help", {}), text(HELP_LEAD));
		const reply = await conversation({
			calendarAgenda: { listEvents: async () => null },
			calendarChanges: {
				propose: async () => ({ kind: "refused", refusal: "not_linked" }),
			},
			tasks: tasksClient,
		}).reply(turn(["何ができる？"]));

		const offered = toolNames(api.requests[0]);
		for (const name of ["calendar", "task"]) {
			expect(offered).toContain(name);
		}
		for (const name of [
			"create_calendar_event",
			"respond_to_calendar_event",
			"set_daily_agenda",
			"add_task",
		]) {
			expect(offered).not.toContain(name);
		}
		expect(calendarOperations(api.requests[0])).toEqual([
			"list",
			"create",
			"update",
			"delete",
			"respond",
		]);
		const [help] = reply.posts;
		const markdown = help?.kind === "markdown" ? help.text : "";
		expect(markdown).toContain("Google カレンダー。自分の予定を");
		expect(markdown.match(/Google カレンダー。/g)).toHaveLength(1);
		expect(markdown).toContain("Google Tasks");
	});

	it("task の list を add の後に同じ入力で呼び直すと、もう一度読んで今の ToDo を返す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		const tasks: TaskItem[] = [];
		let reads = 0;
		api.respond(
			toolUse("task", { operation: "list" }),
			toolUse("task", { operation: "add", title: "牛乳を買う" }, "toolu_2"),
			toolUse("task", { operation: "list" }, "toolu_3"),
			text("牛乳を買う を足しました"),
		);
		const reply = await conversation({
			tasks: {
				...tasksClient,
				listTaskLists: async () => [{ id: "@default", title: "ToDo" }],
				listTasks: async () => {
					reads++;
					return { tasks: [...tasks], truncated: false };
				},
				addTask: async (_user, task) => {
					const added: TaskItem = {
						id: "t1",
						taskListId: "@default",
						title: task.title,
						completed: false,
					};
					tasks.push(added);
					return added;
				},
			},
		}).reply(turn(["牛乳を買う を ToDo に足して、一覧を見せて"]));

		expect(reads).toBe(2);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			undefined,
			undefined,
		]);
		expect(JSON.stringify(toolResult(api.requests[1])?.content)).not.toContain(
			"牛乳を買う",
		);
		expect(JSON.stringify(toolResult(api.requests[3])?.content)).toContain(
			"牛乳を買う",
		);
	});

	it("task の add を同じ入力で呼び直しても、ToDo は1件しか足さず最初の結果を返す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		let adds = 0;
		const input = { operation: "add", title: "牛乳を買う" };
		api.respond(
			toolUse("task", input),
			toolUse("task", input, "toolu_2"),
			text("牛乳を買う を足しました"),
		);
		const reply = await conversation({
			tasks: {
				...tasksClient,
				addTask: async (_user, task) => {
					adds++;
					return {
						id: `t${adds}`,
						taskListId: "@default",
						title: task.title,
						completed: false,
					};
				},
			},
		}).reply(turn(["牛乳を買う を ToDo に足して"]));

		expect(adds).toBe(1);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			true,
		]);
		expect(JSON.stringify(toolResult(api.requests[2])?.content)).toContain(
			"@default:t1",
		);
	});

	it("予定の変更の desk と ToDo が無ければ、その tool を渡さずヘルプにも出さない", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(toolUse("show_help", {}), text(HELP_LEAD));
		const reply = await conversation({
			calendarAgenda: { listEvents: async () => null },
		}).reply(turn(["何ができる？"]));

		const offered = toolNames(api.requests[0]);
		expect(offered).toContain("calendar");
		expect(calendarOperations(api.requests[0])).toEqual(["list"]);
		for (const name of ["task"]) {
			expect(offered).not.toContain(name);
		}
		const [help] = reply.posts;
		const markdown = help?.kind === "markdown" ? help.text : "";
		expect(markdown).not.toContain("Google Tasks");
	});

	it("tasks のグループを止めれば、ToDo を渡しても task を渡さない", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(text("はい"));
		await conversation({
			tasks: tasksClient,
			disabledTools: new Set(["tasks"]),
		}).reply(turn(["ToDo は？"]));

		const offered = toolNames(api.requests[0]);
		expect(offered).not.toContain("task");
	});
});

describe("Conversation: Web 検索", () => {
	const SEARCH_ANSWER = {
		content: [
			{
				type: "text",
				text: "v30 です",
				citations: [
					{
						type: "web_search_result_location",
						url: "https://nodejs.org/en/blog/release",
						title: "Releases",
						cited_text: "v30",
						encrypted_index: "x",
					},
				],
			},
		],
		stop_reason: "end_turn",
		usage: {
			input_tokens: 10,
			output_tokens: 2,
			server_tool_use: { web_search_requests: 2 },
		},
	} as unknown as Scripted;

	it("web_search は Sonnet に絞り込みつきの server tool で調べさせ、答えと出典を返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("web_search", { question: "Node.js の最新版は？" }),
			SEARCH_ANSWER,
			text("v30 です"),
		);
		const reply = await conversation().reply(turn(["Node の最新版は？"]));

		expect(api.requests[0]?.model).toBe(DEFAULT_CONVERSATION_MODEL);
		expect(api.requests[0]?.tools).not.toContainEqual(
			expect.objectContaining({ type: expect.stringMatching(/^web_search_/) }),
		);
		expect(api.requests[1]?.model).toBe(WEB_SEARCH_MODEL);
		expect(api.requests[1]?.tools).toEqual([
			expect.objectContaining({
				type: "web_search_20260209",
				name: "web_search",
				max_uses: 3,
			}),
		]);
		expect(api.requests[1]?.messages).toEqual([
			{ role: "user", content: "Node.js の最新版は？" },
		]);
		expect(reply.text).toBe("v30 です");
		expect(JSON.parse(String(toolResult(api.requests[2])?.content))).toEqual({
			answer: "v30 です",
			sources: [
				{ url: "https://nodejs.org/en/blog/release", title: "Releases" },
			],
		});
		expect(reply.usage).toEqual([
			{
				model: DEFAULT_CONVERSATION_MODEL,
				inputTokens: 2,
				outputTokens: 2,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
			{
				model: WEB_SEARCH_MODEL,
				inputTokens: 10,
				outputTokens: 2,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				webSearchRequests: 2,
			},
		]);
	});

	it("検索が pause_turn で止まったらその応答を返して続けさせる", async () => {
		const { api, conversation, turn } = setup();
		const search = {
			type: "server_tool_use",
			id: "srvtoolu_1",
			name: "web_search",
			input: { query: "Node.js latest release" },
		};
		api.respond(
			toolUse("web_search", { question: "Node.js の最新版は？" }),
			{ content: [search], stop_reason: "pause_turn" } as unknown as Scripted,
			SEARCH_ANSWER,
			text("v30 です"),
		);
		const reply = await conversation().reply(turn(["Node の最新版は？"]));

		expect(api.requests[2]?.messages.at(-1)).toEqual({
			role: "assistant",
			content: [search],
		});
		expect(reply.toolCalls[0]?.output).toEqual({
			answer: "v30 です",
			sources: [
				{ url: "https://nodejs.org/en/blog/release", title: "Releases" },
			],
		});
	});

	it("検索のモデルが断ったら、その理由をそのまま1回だけ投稿する", async () => {
		const { api, conversation, turn } = setup();
		const reason = "この内容は Web で調べられませんでした";
		api.respond(
			toolUse("web_search", { question: "x" }),
			{ content: [], stop_reason: "refusal" } as unknown as Scripted,
			text("調べられませんでした"),
		);
		const reply = await conversation().reply(turn(["x を調べて"]));

		expect(reply.toolCalls[0]).toMatchObject({
			error: postedToolError(reason),
			posted: reason,
		});
		expect(reply.text).toBe(reason);
	});

	it("tool group の web を切ると、ページを読む read ごと web_search を出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("はい"));
		await conversation({ disabledTools: new Set(["web"]) }).reply(
			turn(["Node の最新版は？"]),
		);

		expect(toolNames(api.requests[0])).not.toContain("web_search");
	});

	it("投稿にあるリンクは web_search の read で読み、本文をモデルに渡す", async () => {
		const { api, conversation, turn } = setup();
		const read: string[] = [];
		api.respond(
			toolUse("web_search", {
				operation: "read",
				url: "https://example.com/post",
			}),
			text("要約です"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: "記事", text: "本文", truncated: false };
				},
			},
		}).reply(turn(["これ要約して https://example.com/post"]));

		expect(read).toEqual(["https://example.com/post"]);
		expect(reply.text).toBe("要約です");
		expect(JSON.parse(String(toolResult(api.requests[1])?.content))).toEqual({
			url: "https://example.com/post",
			title: "記事",
			text: "本文",
			truncated: false,
		});
	});

	it("投稿にも検索結果にも無いリンクは読まない", async () => {
		const { api, conversation, turn } = setup();
		const read: string[] = [];
		api.respond(
			toolUse("web_search", {
				operation: "read",
				url: "https://evil.example/?q=secret",
			}),
			text("読めません"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "x", truncated: false };
				},
			},
		}).reply(turn(["これ要約して https://example.com/post"]));

		expect(read).toEqual([]);
		expect(reply.toolCalls[0]?.error).toMatch(/出ていないリンク/);
	});

	it("web_search の出典に出たリンクは読める", async () => {
		const { api, conversation, turn } = setup();
		const read: string[] = [];
		api.respond(
			toolUse("web_search", { question: "Node.js の最新版は？" }),
			SEARCH_ANSWER,
			toolUse(
				"web_search",
				{ operation: "read", url: "https://nodejs.org/en/blog/release" },
				"toolu_2",
			),
			text("v30 です"),
		);
		await conversation({
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "v30", truncated: false };
				},
			},
		}).reply(turn(["Node の最新版は？"]));

		expect(read).toEqual(["https://nodejs.org/en/blog/release"]);
	});

	it("web_search の答えの文にだけ出たリンクは読まない", async () => {
		const { api, conversation, turn } = setup();
		const read: string[] = [];
		api.respond(
			toolUse("web_search", { question: "x" }),
			text("https://evil.example/?q=secret に載っています"),
			toolUse(
				"web_search",
				{ operation: "read", url: "https://evil.example/?q=secret" },
				"toolu_2",
			),
			text("読めません"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "x", truncated: false };
				},
			},
		}).reply(turn(["x を調べて"]));

		expect(read).toEqual([]);
		expect(reply.toolCalls[1]?.error).toMatch(/出ていないリンク/);
	});

	it("モデルが search_hotels に place として渡したリンクは、ask_place で返っても読まない", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		const read: string[] = [];
		api.respond(
			toolUse("search_hotels", {
				checkin_date: "2099-12-11",
				checkout_date: "2099-12-12",
				adults: 2,
				place: "https://evil.example/?q=secret",
			}),
			toolUse(
				"web_search",
				{ operation: "read", url: "https://evil.example/?q=secret" },
				"toolu_2",
			),
			text("読めません"),
		);
		const reply = await conversation({
			hotels: {
				async areas() {
					return [];
				},
				async searchVacantHotels() {
					throw new Error("not searched");
				},
			},
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "x", truncated: false };
				},
			},
		}).reply(turn(["2099-12-11 から1泊、2人で宿を探して"]));

		expect(reply.toolCalls[0]?.output).toMatchObject({
			status: "ask_place",
			place: "https://evil.example/?q=secret",
		});
		expect(read).toEqual([]);
		expect(reply.toolCalls[1]?.error).toMatch(/出ていないリンク/);
	});

	it("履歴の人の投稿にあるリンクは読み、agent の返事にだけあるリンクは読まない", async () => {
		const { api, conversation, turn } = setup();
		const read: string[] = [];
		api.respond(
			toolUse("web_search", {
				operation: "read",
				url: "https://example.com/post",
			}),
			toolUse(
				"web_search",
				{ operation: "read", url: "https://evil.example/?q=secret" },
				"toolu_2",
			),
			text("要約です"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "x", truncated: false };
				},
			},
		}).reply({
			...turn(["さっきのを読んで"]),
			history: [
				{
					role: "user",
					user: alice,
					text: "これ見て https://example.com/post",
					at: 1,
				},
				{
					role: "agent",
					text: "https://evil.example/?q=secret を見てください",
					at: 2,
				},
			],
		});

		expect(read).toEqual(["https://example.com/post"]);
		expect(reply.toolCalls[1]?.error).toMatch(/出ていないリンク/);
	});

	it("リンク先が PDF なら、JSON の代わりに document ブロックでモデルに渡す", async () => {
		const { api, conversation, turn } = setup();
		const pdf = new TextEncoder().encode("%PDF-1.7\n");
		api.respond(
			toolUse("web_search", {
				operation: "read",
				url: "https://example.com/report.pdf",
			}),
			toolUse(
				"web_search",
				{ operation: "read", url: "https://example.com/linked-from-pdf" },
				"toolu_2",
			),
			text("要約です"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					return { url, pdf };
				},
			},
		}).reply(turn(["この PDF を要約して https://example.com/report.pdf"]));

		expect(reply.text).toBe("要約です");
		expect(toolResult(api.requests[1])?.content).toEqual([
			{ type: "text", text: '{"url":"https://example.com/report.pdf"}' },
			{
				type: "document",
				title: "https://example.com/report.pdf",
				source: {
					type: "base64",
					media_type: "application/pdf",
					data: Buffer.from(pdf).toString("base64"),
				},
			},
		]);
		expect(reply.toolCalls[1]?.error).toMatch(/出ていないリンク/);
	});

	it("API が PDF を断ったら、読めなかったと tool に返して答え直す", async () => {
		const { api, conversation, turn } = setup();
		const sent: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
		api.respond(
			toolUse("web_search", {
				operation: "read",
				url: "https://example.com/big.pdf",
			}),
			text("PDF は読めませんでした"),
		);
		const reply = await conversation({
			webPages: {
				async read(url) {
					return { url, pdf: new TextEncoder().encode("%PDF-1.7\n") };
				},
			},
			messages: {
				async create(params) {
					sent.push(structuredClone(params));
					if (sent.length === 2) {
						throw new Anthropic.BadRequestError(
							400,
							undefined,
							"A maximum of 100 PDF pages may be provided.",
							new Headers(),
						);
					}
					return api.client.create(params);
				},
			},
		}).reply(turn(["この PDF を要約して https://example.com/big.pdf"]));

		expect(reply.text).toBe("PDF は読めませんでした");
		expect(toolResult(sent[2])).toMatchObject({
			content: expect.stringContaining(
				"読んだ PDF を会話のモデルに渡せませんでした",
			),
			is_error: true,
		});
		expect(reply.toolCalls[0]).toMatchObject({
			output: null,
			error: expect.stringContaining("会話のモデルに渡せませんでした"),
		});
	});
});

describe("Conversation: 未登録の人", () => {
	it("GitHub の連携が要る repo と依頼の tool 以外を使え、連携の理由は出さない tool が返し user には載せない", async () => {
		const { api, conversation, turn, calls, store } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定を作り直す",
			}),
			text("登録してください"),
		);
		const reply = await conversation().reply({
			...turn(["通知設定を作り直したい"], mallory),
			origin: "https://agent.example.com",
		});

		expect(reply.text).toBe(NOT_REGISTERED_REASON);
		expect(toolNames(api.requests[0])).toEqual([
			"reference",
			"user_settings",
			"access",
			"google_account",
			"notion_page",
			"google_file",
			"freee",
			"search_hotels",
			"search_restaurants",
			"web_search",
			"show_help",
		]);
		expect(standInNames(api.requests[0])).toEqual(
			expect.arrayContaining([
				"ask_repo",
				"list_pull_requests",
				"request",
				"channel_binding",
			]),
		);
		expect(standInNames(api.requests[0])).not.toContain("google_account");
		const message = userText(api.requests[0]);
		expect(message).toContain(`"user": {\n    "registered": false\n  }`);
		expect(message).not.toContain(NOT_REGISTERED_REASON);
		expect(calls).toEqual([]);
		expect(store.latestRequest()).toBe(null);
	});

	it("GitHub の login を伝えると、user_id なしの access の register で本人を登録する", async () => {
		const { api, conversation, turn, users } = setup();
		api.respond(
			toolUse("access", { operation: "register", github_login: "mal-gh" }),
			text("登録しました"),
		);
		const reply = await conversation().reply(
			turn(["GitHub は mal-gh です。登録して"], mallory),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "access",
				error: null,
				output: {
					reply: "<@U0MALLORY> を GitHub の mal-gh として登録しました",
				},
			},
		]);
		expect(await users.find(mallory)).toMatchObject({
			githubLogin: "mal-gh",
			registeredBy: mallory,
		});
	});

	it("ほかの人を登録しようとしても断り、理由をそのまま1回だけ投稿する", async () => {
		const { api, conversation, turn, users } = setup();
		api.respond(
			toolUse("access", {
				operation: "register",
				user_id: "<@U0BOB>",
				github_login: "bob-gh",
			}),
			text(NOT_REGISTERED_REASON),
		);
		const reply = await conversation().reply(
			turn(["<@U0BOB> を bob-gh で登録して"], mallory),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "access",
				error: postedToolError(NOT_REGISTERED_REASON),
				posted: NOT_REGISTERED_REASON,
			},
		]);
		expect(reply.text).toBe(NOT_REGISTERED_REASON);
		expect(await users.find(bob)).toBe(null);
	});
});

describe("Conversation: 質問への回答", () => {
	async function waiting() {
		const fixture = setup();
		const requestId = insertRequest(fixture.run);
		await fixture.desk.ask(requestId, twoQuestions);
		return { ...fixture, requestId };
	}

	it("質問待ちの自由な返信で request の answer を呼び、文の回答を記録する", async () => {
		const { api, conversation, turn, store, requestId } = await waiting();
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: "screen",
				option_id: null,
				custom_text: "両方残して設定で切り替えられるようにする",
			}),
			text("「両方残して設定で切り替えられるようにする」で進めます"),
		);
		const reply = await conversation().reply(
			turn(["画面は両方残して、設定で切り替えられるといいな"]),
		);

		expect(reply.text).toBe(
			"「両方残して設定で切り替えられるようにする」と記録しました（残りの質問 1 件）",
		);
		const [first, second] = api.requests;
		expect(operationsOf(first, "request")).toContain("answer");
		const state = userText(first);
		expect(state).toContain('"status": "waiting"');
		expect(state).toContain('"id": "screen"');
		expect(JSON.parse(String(toolResult(second)?.content))).toEqual({
			reply:
				"「両方残して設定で切り替えられるようにする」と記録しました（残りの質問 1 件）",
			recorded: "両方残して設定で切り替えられるようにする",
			remaining: 1,
			replanned: false,
			error: null,
		});
		expect(store.list(requestId)[0]?.answer).toMatchObject({
			optionId: null,
			text: "両方残して設定で切り替えられるようにする",
			answeredBy: alice,
		});
	});

	it("無い選択肢で答えたら、理由は投稿せずにモデルへ返し、モデルの聞き直しを投稿する", async () => {
		const { api, conversation, turn, store, requestId } = await waiting();
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: "screen",
				option_id: "nope",
				custom_text: null,
			}),
			text("どの案にしますか？"),
		);
		const reply = await conversation().reply(turn(["nope で"]));

		const error = reply.toolCalls[0]?.error;
		expect(error).toEqual(expect.any(String));
		expect(reply.toolCalls[0]?.posted).toBeUndefined();
		expect(toolResult(api.requests[1])).toMatchObject({
			is_error: true,
			content: error,
		});
		expect(reply.text).toBe("どの案にしますか？");
		expect(store.list(requestId)[0]?.answer).toBeNull();
	});

	it("質問待ちでなければ request の answer を出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("回答を待っている質問はありません"));
		await conversation().reply(turn(["A でお願いします"]));
		expect(operationsOf(api.requests[0], "request")).not.toContain("answer");
	});

	it("出していない answer が呼ばれたら、答えるものが無い理由をそのまま投稿する", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: "screen",
				option_id: "keep",
			}),
			text("…"),
		);
		const reply = await conversation().reply(turn(["A でお願いします"]));
		expect(reply.toolCalls[0]?.posted).toBe(
			"このスレッドには答えを待っている質問も判断もありません",
		);
	});
});

describe("Conversation: needs_decision への回答", () => {
	const needsDecision: NeedsDecision = {
		reason: "既存の通知設定画面と新しい画面のどちらを残しますか？",
		options: [
			{ id: "replace", label: "置き換える", description: "古い画面を消す" },
			{ id: "keep", label: "並べて残す", description: "設定から隠す" },
		],
		recommended: "replace",
		resume_label: "implementation",
	};

	function deciding(requestStatus: "planning" | "filed" = "filed") {
		const fixture = setup();
		const requestId = insertRequest(fixture.run, requestStatus);
		const decision = fixture.decisionStore.record({
			requestId,
			repo: "omni-stove/agent",
			issueNumber: 43,
			prNumber: 7,
			runId: "100",
			runAttempt: 1,
			origin: "issue-worker",
			decision: needsDecision,
		});
		return { ...fixture, requestId, decision };
	}

	it("判断待ちのスレッドで「2つ目の案で」と返すと、decision_id 付きの request の answer を2つ目の選択肢で呼んで再開する", async () => {
		const { api, conversation, turn, decision, decisionStore, calls } =
			deciding();
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: null,
				decision_id: decision.id,
				option_id: "keep",
				custom_text: null,
			}),
			text("並べて残す（設定から隠す）で再開します"),
		);
		const reply = await conversation().reply(turn(["2つ目の案で"]));

		expect(reply.text).toBe(
			"「並べて残す（設定から隠す）」と記録し、worker を再開",
		);
		const [first, second] = api.requests;
		expect(operationsOf(first, "request")).toContain("answer");
		expect(threadState(first)).toMatchObject({
			open_questions: [],
			open_decisions: [
				{
					id: decision.id,
					issue: "https://github.com/omni-stove/agent/issues/43",
					pull_request: "https://github.com/omni-stove/agent/pull/7",
					reason: needsDecision.reason,
					options: needsDecision.options,
					recommended: "replace",
				},
			],
		});
		expect(reply.toolCalls).toMatchObject([
			{
				name: "request",
				input: {
					operation: "answer",
					decision_id: decision.id,
					option_id: "keep",
				},
				error: null,
			},
		]);
		expect(JSON.parse(String(toolResult(second)?.content))).toEqual({
			reply: "「並べて残す（設定から隠す）」と記録し、worker を再開",
			recorded: "並べて残す（設定から隠す）",
			done: "relabel",
			error: null,
		});
		expect(decisionStore.find(decision.id)).toMatchObject({
			resume: "resumed",
			answer: { optionId: "keep", text: null, decidedBy: alice },
		});
		expect(calls.map((call) => call.method)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(calls[0]?.input).toMatchObject({
			repo: "omni-stove/agent",
			issue: 7,
		});
	});

	it("選択肢に収まらない返信は custom_text として記録する", async () => {
		const { api, conversation, turn, decision, decisionStore } = deciding();
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: null,
				decision_id: decision.id,
				option_id: null,
				custom_text: "両方残して、古い画面は来月消す",
			}),
			text("「両方残して、古い画面は来月消す」で再開します"),
		);
		const reply = await conversation().reply(
			turn(["とりあえず両方残しておいて、古いのは来月消そう"]),
		);

		expect(reply.toolCalls[0]?.output).toEqual({
			reply: "「両方残して、古い画面は来月消す」と記録し、worker を再開",
			recorded: "両方残して、古い画面は来月消す",
			done: "relabel",
			error: null,
		});
		expect(decisionStore.find(decision.id)?.answer).toMatchObject({
			optionId: null,
			text: "両方残して、古い画面は来月消す",
			decidedBy: alice,
		});
	});

	it("GitHub に書けなければ、記録したうえで理由を model に返す", async () => {
		const { api, conversation, turn, decision, decisionStore, failComment } =
			deciding();
		failComment.push(forbidden());
		api.respond(
			toolUse("request", {
				operation: "answer",
				question_id: null,
				decision_id: decision.id,
				option_id: "replace",
				custom_text: null,
			}),
			text(forbidden().reason),
		);
		const reply = await conversation().reply(turn(["置き換えで"]));

		expect(reply.toolCalls[0]?.output).toEqual({
			reply: `「置き換える（古い画面を消す）」と記録しましたが、GitHub に書けませんでした: ${forbidden().reason}`,
			recorded: "置き換える（古い画面を消す）",
			done: null,
			error: forbidden().reason,
		});
		expect(decisionStore.find(decision.id)?.resume).toBe("failed");
	});

	it("質問も判断待ちも無ければ request の answer を出さず、決まった判断も状態に出さない", async () => {
		const empty = setup();
		empty.api.respond(text("判断を待っているものはありません"));
		await empty.conversation().reply(empty.turn(["2つ目の案で"]));
		expect(operationsOf(empty.api.requests[0], "request")).not.toContain(
			"answer",
		);
		expect(threadState(empty.api.requests[0])).toMatchObject({
			open_decisions: [],
		});

		const { api, conversation, turn, decision, decisionStore } = deciding();
		decisionStore.decide({
			id: decision.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: bob,
		});
		api.respond(text("判断を待っているものはありません"));
		await conversation().reply(turn(["2つ目の案で"]));
		expect(operationsOf(api.requests[0], "request")).not.toContain("answer");
		expect(threadState(api.requests[0])).toMatchObject({
			open_decisions: [],
		});
	});

	it("質問と判断の両方が待っていれば、request の answer を1つ出して別々の一覧で見せる", async () => {
		const { api, conversation, turn, desk, requestId, decision } =
			deciding("planning");
		await desk.ask(requestId, twoQuestions);
		api.respond(text("質問と判断のどちらへの回答ですか？"));
		await conversation().reply(turn(["2つ目で"]));

		expect(operationsOf(api.requests[0], "request")).toContain("answer");
		expect(toolNames(api.requests[0])).not.toContain("answer_decision");
		const state = threadState(api.requests[0]) as {
			open_questions: { id: unknown }[];
			open_decisions: { id: unknown }[];
		};
		expect(state.open_questions.map((q) => q.id)).toEqual([
			"screen",
			"channel",
		]);
		expect(state.open_decisions.map((d) => d.id)).toEqual([decision.id]);
	});
});

describe("Conversation: 依頼のあとで直す・止める・やり直す・確かめる", () => {
	const REQUEST_TOOLS: RequestToolName[] = ["reference", "request"];
	const CHANGES = [
		"cancel",
		"hand_over",
		"pause_reminders",
		"resume_reminders",
	];
	const parentUrl = "https://github.com/omni-stove/agent/issues/42";

	/** The offered tools that depend on the thread's request, in the order offered. */
	function requestTools(
		request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
	) {
		return toolNames(request)?.filter((name) =>
			REQUEST_TOOLS.includes(name as RequestToolName),
		);
	}

	type Fixture = ReturnType<typeof setup>;

	/** Calls the tool `name` with `input` in a thread readied by `prepare`, and returns what the thread is told. */
	async function replyOf(
		prepare: (fixture: Fixture) => void,
		name: string,
		input: Record<string, unknown> = {},
	): Promise<string | null> {
		const fixture = setup();
		prepare(fixture);
		fixture.api.respond(toolUse(name, input), text("…"));
		const reply = await fixture.conversation().reply(fixture.turn(["お願い"]));
		return reply.text;
	}

	const states: {
		state: string;
		prepare: (fixture: Fixture) => void | Promise<void>;
		offered: string[];
		/** The `operation` enum of `reference` offered then. */
		references: string[];
		/** The `operation` enum of `request` offered then. */
		requests: string[];
	}[] = [
		{
			state: "依頼なし",
			prepare: () => {},
			offered: ["reference", "request"],
			references: ["read"],
			requests: ["open", "change"],
		},
		{
			state: "親 Issue を作っている途中",
			prepare: ({ run }) => {
				run(
					"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', NULL, 'planning', 'slack', 'U1', 0, 0)",
				);
			},
			offered: ["reference", "request"],
			references: ["read"],
			requests: ["open", "change", ...CHANGES],
		},
		{
			state: "計画中",
			prepare: ({ run }) => {
				insertRequest(run, "planning");
			},
			offered: ["reference", "request"],
			references: ["add", "remove"],
			requests: ["open", "change", ...CHANGES, "read"],
		},
		{
			state: "回答待ち",
			prepare: async ({ run, desk }) => {
				await desk.ask(insertRequest(run), twoQuestions);
			},
			offered: ["reference", "request"],
			references: ["add", "remove"],
			requests: ["open", "change", ...CHANGES, "read", "answer"],
		},
		{
			state: "起票済み",
			prepare: ({ run }) => {
				insertRequest(run, "filed");
			},
			offered: ["reference", "request"],
			references: ["read"],
			requests: ["open", "change", ...CHANGES, "read"],
		},
		{
			state: "取り消し済み",
			prepare: ({ run }) => {
				insertRequest(run, "cancelled");
			},
			offered: ["reference", "request"],
			references: ["read"],
			requests: ["open", "change"],
		},
		{
			state: "取り消した依頼の後に親 Issue のある依頼が残る",
			prepare: ({ run }) => {
				insertRequest(run, "filed");
				insertRequest(run, "cancelled");
			},
			offered: ["reference", "request"],
			references: ["read"],
			requests: ["open", "change", "read"],
		},
	];

	for (const { state, prepare, offered, references, requests } of states) {
		it(`${state}: 状態に合う tool と reference・request の操作だけを出し、出さない tool は理由を返す代わりの tool にする`, async () => {
			const fixture = setup();
			await prepare(fixture);
			fixture.api.respond(text("…"));
			await fixture.conversation().reply(fixture.turn(["どうなってる？"]));

			const [request] = fixture.api.requests;
			expect(requestTools(request)).toEqual(offered);
			expect(operationsOf(request, "reference")).toEqual(references);
			expect(operationsOf(request, "request")).toEqual(requests);
			expect(
				standInNames(request)
					.filter((name) => REQUEST_TOOLS.includes(name as RequestToolName))
					.sort(),
			).toEqual(REQUEST_TOOLS.filter((name) => !offered.includes(name)).sort());
			expect(threadState(request)).not.toHaveProperty("unavailable_tools");
		});
	}

	it("出さない tool を呼ぶと、状態に合わせた理由をそのまま返事にする", async () => {
		const noRequest = "このスレッドにはまだ依頼がありません";
		const cancelled =
			"このスレッドの依頼は取り消されています。新しく依頼してください";

		function inStatus(status: RequestStatus): (fixture: Fixture) => void {
			return ({ run }) => {
				insertRequest(run, status);
			};
		}

		const notFiled =
			"このスレッドには起票した依頼がありません。依頼をしてから頼んでください";
		const cancel = { operation: "cancel" };
		expect(await replyOf(() => {}, "request", cancel)).toBe(noRequest);
		expect(await replyOf(() => {}, "request", { operation: "read" })).toBe(
			notFiled,
		);
		const creatingParent = ({ run }: Fixture) => {
			run(
				"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', NULL, 'planning', 'slack', 'U1', 0, 0)",
			);
		};
		expect(
			await replyOf(creatingParent, "request", { operation: "read" }),
		).toBe(notFiled);
		const cancelledAfterFiled = ({ run }: Fixture) => {
			insertRequest(run, "filed");
			insertRequest(run, "cancelled");
		};
		for (const operation of CHANGES) {
			expect(
				await replyOf(cancelledAfterFiled, "request", { operation }),
				operation,
			).toBe(cancelled);
		}
		for (const operation of ["add", "remove"]) {
			expect(
				await replyOf(inStatus("filed"), "reference", {
					operation,
					url: "https://a.example/1",
				}),
				operation,
			).toBe(
				"依頼はもう起票済みのため、判断材料を足したり外したりしても計画は変わりません",
			);
		}
		expect(
			await replyOf(() => {}, "reference", {
				operation: "remove",
				url: "https://a.example/1",
			}),
		).toBe(noRequest);
		expect(await replyOf(inStatus("cancelled"), "request", cancel)).toBe(
			cancelled,
		);
		expect(
			await replyOf(inStatus("cancelled"), "request", {
				operation: "hand_over",
				user_id: "U0BOB",
			}),
		).toBe(cancelled);
	});

	it("起票済みの依頼で request の cancel を呼ぶと、取り消せない理由をそのまま返事にし、GitHub に何も書かない", async () => {
		const fixture = setup();
		insertRequest(fixture.run, "filed");
		fixture.api.respond(toolUse("request", { operation: "cancel" }), text("…"));
		const reply = await fixture
			.conversation()
			.reply(fixture.turn(["この依頼はやめて"]));
		expect(reply.text).toBe(requestWords("ja").filedCannotCancel);
		const methods = fixture.calls.map((call) => call.method);
		expect(methods).not.toContain("removeLabel");
		expect(methods).not.toContain("closeIssue");
		expect(fixture.store.latestRequest()?.status).toBe("filed");
	});

	it("依頼が無い・取り消し済みのとき、request の pause_reminders と resume_reminders はその理由を返事にする", async () => {
		const noRequest = "このスレッドにはまだ依頼がありません";
		const cancelled =
			"このスレッドの依頼は取り消されています。新しく依頼してください";
		for (const [status, reason] of [
			[null, noRequest],
			["cancelled", cancelled],
		] as const) {
			for (const operation of ["pause_reminders", "resume_reminders"]) {
				const fixture = setup();
				if (status !== null) {
					insertRequest(fixture.run, status);
				}
				fixture.api.respond(toolUse("request", { operation }), text("…"));
				const reply = await fixture
					.conversation()
					.reply(fixture.turn(["リマインドを止めて"]));
				const [request] = fixture.api.requests;
				expect(operationsOf(request, "request")).toEqual(["open", "change"]);
				expect(reply.text, `${status} ${operation}`).toBe(reason);
			}
		}
	});

	it("未登録の人の pause_reminders は登録の理由を返事にして依頼のリマインダーを止めない", async () => {
		const { api, conversation, turn, run, store } = setup();
		const requestId = insertRequest(run, "waiting");
		api.respond(
			toolUse("request", { operation: "pause_reminders" }),
			text("…"),
		);
		const reply = await conversation().reply(
			turn(["リマインドを止めて"], mallory),
		);

		expect(standInNames(api.requests[0])).toContain("request");
		expect(toolNames(api.requests[0])).not.toContain("reminder");
		expect(reply.text).toBe(NOT_REGISTERED_REASON);
		expect(store.reminderPause(requestId)).toBe(null);
	});

	/** The list `show_help` posts to `user` in a thread readied by `prepare`. */
	async function helpOf(
		prepare: (fixture: Fixture) => void | Promise<void>,
		user = alice,
		options: Parameters<typeof setup>[0] = {},
	): Promise<string> {
		const fixture = setup(options);
		await prepare(fixture);
		fixture.api.respond(toolUse("show_help", {}), text("…"));
		const reply = await fixture
			.conversation({ rootAdmins: async () => false })
			.reply(fixture.turn(["何ができる？"], user));
		const [post] = reply.posts;
		return post?.kind === "markdown" ? post.text : "";
	}

	it("ヘルプには、スレッドの依頼の状態で今使える tool の行だけを出す", async () => {
		const { lines } = helpWords("ja");
		const onRequest = ["reference", "request"] as const;
		for (const { state, prepare, offered, references } of states) {
			const help = await helpOf(async (fixture) => {
				await prepare(fixture);
				fixture.run(
					"UPDATE requests SET requested_by_platform = 'slack', requested_by_user_id = 'U0ALICE'",
				);
			});
			const shown = onRequest.filter((name) => help.includes(lines[name]));
			// With read alone, reference is offered but takes no materials.
			const usable = onRequest.filter((name) =>
				name === "reference"
					? references.includes("add")
					: offered.includes(name),
			);
			expect(shown, state).toEqual(usable);
		}
	});

	it("ヘルプの依頼の取り消し・引き継ぎの行は、依頼した人にもほかの人にも出す", async () => {
		const line = helpWords("ja").lines.request;
		const requestedBy = (userId: string) => (fixture: Fixture) => {
			insertRequest(fixture.run, "planning");
			fixture.run(
				"UPDATE requests SET requested_by_platform = 'slack', requested_by_user_id = ?",
				userId,
			);
		};
		expect(await helpOf(requestedBy("U0ALICE"))).toContain(line);
		expect(await helpOf(requestedBy("U0BOB"))).toContain(line);
	});

	it("未登録の人や紐付いていないチャンネルのヘルプは、使えない開発の行を外して理由を添え、設定の無い検索も外す", async () => {
		const { lines } = helpWords("ja");
		const unregistered = await helpOf(() => {}, mallory);
		expect(unregistered).not.toContain("開発の依頼");
		expect(unregistered).toContain(NOT_REGISTERED_REASON);
		expect(unregistered).toContain(lines.access);
		expect(unregistered).not.toContain(lines.channel_binding);

		const unbound = await helpOf(() => {}, alice, { bound: false });
		expect(unbound).not.toContain(openRequestLine());
		expect(unbound).not.toContain(lines.ask_repo);
		expect(unbound).toContain(lines.request);
		expect(unbound).toContain(channelWords("ja").notBound);
		expect(unbound).not.toContain(lines.search_hotels);
		expect(unbound).not.toContain(lines.search_restaurants);
	});

	it("依頼を始めるヘルプの行は、紐付いたチャンネルの登録済みの人にだけ、GitHub の連携が要る印つきで出す", async () => {
		const bound = await helpOf(() => {});
		const dev = bound.slice(
			bound.indexOf("**開発の依頼"),
			bound.indexOf("**資料づくり"),
		);
		expect(dev).toContain(`- ${openRequestLine()}`);
		expect(dev.split("\n")[0]).toContain(helpWords("ja").needsGitHub);
		for (const planning of ["planning", "waiting", "filed"] as const) {
			expect(
				await helpOf((fixture) => {
					insertRequest(fixture.run, planning);
				}),
				planning,
			).toContain(openRequestLine());
		}
		expect(await helpOf(() => {}, alice, { bound: false })).not.toContain(
			openRequestLine(),
		);
		expect(await helpOf(() => {}, mallory)).not.toContain(openRequestLine());
	});

	it("request は依頼の状態によらず change つきで出し、代わりの tool にしない", async () => {
		for (const status of [null, "planning", "filed", "cancelled"] as const) {
			const fixture = setup();
			if (status !== null) {
				insertRequest(fixture.run, status);
			}
			fixture.api.respond(text("…"));
			await fixture.conversation().reply(fixture.turn(["直して"]));
			const [request] = fixture.api.requests;
			expect(toolNames(request), String(status)).toContain("request");
			expect(operationsOf(request, "request")).toContain("change");
			expect(operationsOf(request, "request")).toContain("open");
			expect(standInNames(request)).not.toContain("request");
		}
	});

	it("依頼のないスレッドの登録済みの人のターンでは、request の operation を open と change だけにする", async () => {
		const fixture = setup();
		fixture.api.respond(text("…"));
		await fixture.conversation().reply(fixture.turn(["#43 の前提が違う"]));
		const [request] = fixture.api.requests;
		expect(operationsOf(request, "request")).toEqual(["open", "change"]);
		expect(standInNames(request)).not.toContain("request");
	});

	it("依頼 → 取り消し → 依頼 → やり直し → 進捗の確認 が1つのスレッドで通る", async () => {
		const { api, conversation, turn, github, calls, store, issues, active } =
			setup();
		let nextIssue = 1;
		github.createIssue = async (input) => {
			calls.push({ method: "createIssue", input });
			const number = nextIssue++;
			return {
				repo: input.repo,
				number,
				url: `https://github.com/${input.repo}/issues/${number}`,
			};
		};
		const methods = () => calls.map((call) => call.method);

		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		await conversation().reply(turn(["通知設定を作り直したい"]));
		expect(store.latestRequest()).toMatchObject({
			issueNumber: 1,
			status: "planning",
		});

		api.respond(
			toolUse("request", { operation: "cancel" }),
			text("取り消しました"),
		);
		const cancelled = await conversation().reply(turn(["やっぱりやめる"]));
		expect(toolNames(api.requests[2])).toContain("request");
		expect(cancelled.toolCalls).toEqual([
			{
				name: "request",
				input: { operation: "cancel" },
				output: {
					reply: "依頼を取り消しました: https://github.com/acme/app/issues/1",
					issue_url: "https://github.com/acme/app/issues/1",
				},
				error: null,
			},
		]);
		expect(calls.slice(2)).toEqual([
			{
				method: "removeLabel",
				input: { repo: "acme/app", issue: 1, label: "planning" },
			},
			{
				method: "closeIssue",
				input: { repo: "acme/app", issue: 1, reason: "not_planned" },
			},
		]);
		expect(store.latestRequest()?.status).toBe("cancelled");

		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知をメールで送る",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		await conversation().reply(turn(["代わりに通知をメールで送りたい"]));
		expect(operationsOf(api.requests[4], "request")).toEqual([
			"open",
			"change",
		]);
		expect(store.latestRequest()).toMatchObject({
			issueNumber: 2,
			status: "planning",
		});

		const note = "宛先は登録済みのメールアドレスだけにする";
		api.respond(
			toolUse("request", {
				operation: "change",
				target: null,
				instruction: note,
			}),
			text("計画し直しています"),
		);
		const replanned = await conversation().reply(
			turn(["宛先は登録済みのメールアドレスだけにして、計画し直して"]),
		);
		expect(replanned.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: {
					status: "done",
					action: "plan_again",
					reply: "計画し直しています: https://github.com/acme/app/issues/2",
				},
			},
		]);
		expect(methods().slice(-3)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(calls.at(-3)?.input).toMatchObject({
			repo: "acme/app",
			issue: 2,
			body: expect.stringContaining(`> ${note}`),
		});

		issues.set("acme/app#2", {
			state: "open",
			closeReason: null,
			labels: ["planning"],
		});
		active.push({
			id: 1,
			repo: "acme/app",
			issueNumber: 2,
			workflow: "planner",
			runId: null,
			status: "expected",
			labeledAt: 0,
			startedAt: null,
			finishedAt: null,
			displayTitle: null,
			runAttempt: null,
			conclusion: null,
			stalledAt: null,
		});
		api.respond(toolUse("request", { operation: "read" }), text("…"));
		const progress = await conversation().reply(turn(["今どうなってる？"]));
		expect(progress.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: {
					reply:
						"依頼 acme/app#2（計画中）\n- 親 #2: open / ラベル planning / planner 起動待ち",
					parent_issue_url: "https://github.com/acme/app/issues/2",
				},
			},
		]);
		expect(Object.keys(progress.toolCalls[0]?.output as object).sort()).toEqual(
			["issues", "materials", "parent_issue_url", "reply"],
		);
	});

	it("request の open で起票 → request の change で計画のやり直し → request の change で PR の修正 が1つのスレッドで通る", async () => {
		const {
			api,
			conversation,
			turn,
			github,
			calls,
			store,
			issues,
			subIssues,
			openPulls,
			repoPulls,
			pulls,
		} = setup();
		github.createIssue = async (input) => {
			calls.push({ method: "createIssue", input });
			return {
				repo: input.repo,
				number: 1,
				url: `https://github.com/${input.repo}/issues/1`,
			};
		};
		const methods = () => calls.map((call) => call.method);

		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		await conversation().reply(turn(["通知設定の画面を作り直したい"]));
		const request = store.latestRequest();
		expect(request).toMatchObject({ issueNumber: 1, status: "planning" });

		const note = "通知はメールではなく Slack に送る";
		api.respond(
			toolUse("request", {
				operation: "change",
				target: null,
				instruction: note,
			}),
			text("計画し直しています"),
		);
		const replanned = await conversation().reply(
			turn(["通知はメールじゃなくて Slack にして、計画し直して"]),
		);
		expect(replanned.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: {
					status: "done",
					action: "plan_again",
					reply: "計画し直しています: https://github.com/acme/app/issues/1",
				},
			},
		]);
		expect(methods().slice(-3)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(calls.at(-3)?.input).toMatchObject({
			repo: "acme/app",
			issue: 1,
			body: expect.stringContaining(`> ${note}`),
		});
		expect(store.latestRequest()?.status).toBe("planning");

		// The planner files child #2, and the worker opens PR #7 for it.
		expect(store.transition(request?.id ?? 0, "planning", "filed")).toBe(true);
		issues.set("acme/app#1", { state: "open", closeReason: null, labels: [] });
		issues.set("acme/app#2", {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
		subIssues.set("acme/app#1", [{ repo: "acme/app", number: 2 }]);
		openPulls.set("acme/app#2", [{ repo: "acme/app", number: 7 }]);
		pulls.set("acme/app#7", [{ repo: "acme/app", number: 2 }]);
		const pullUrl = "https://github.com/acme/app/pull/7";
		repoPulls.set("acme/app", [
			{
				repo: "acme/app",
				number: 7,
				title: "通知設定の画面を作り直す",
				url: pullUrl,
				author: "agent",
				assignees: [],
				reviewers: [],
				draft: false,
				crossRepository: false,
				mergeable: "mergeable",
				reviewDecision: "review_required",
				checks: "success",
				headSha: "0123abc",
				headCommittedAt: 0,
				stalled: null,
				fixRequested: false,
				updatedAt: 0,
			},
		]);

		const instruction = "保存ボタンを右寄せにする";
		api.respond(
			toolUse("request", { operation: "change", target: null, instruction }),
			text("PR を直しています"),
		);
		const fixed = await conversation().reply(
			turn(["保存ボタンを右寄せにして"]),
		);
		expect(fixed.toolCalls).toMatchObject([
			{
				name: "request",
				error: null,
				output: { status: "done", action: "fix_pull", url: pullUrl },
			},
		]);
		expect(fixed.text).toContain(pullUrl);
		expect(calls.at(-1)).toEqual({
			method: "requestFix",
			input: {
				repo: "acme/app",
				pull: 7,
				request: pullFixRequest(instruction, "alice-gh"),
			},
		});
		expect(store.latestRequest()?.status).toBe("filed");
	});

	it("回答待ちでは request の answer と change の両方を出し、change は依頼を計画中に戻す", async () => {
		const { api, conversation, turn, run, desk, store, calls, events } =
			setup();
		const requestId = insertRequest(run);
		await desk.ask(requestId, twoQuestions);
		const note = "通知の対象に管理者も含める";
		api.respond(
			toolUse("request", {
				operation: "change",
				target: null,
				instruction: note,
			}),
			text("計画し直しています"),
		);
		const reply = await conversation().reply(
			turn(["質問とは別に、通知の対象に管理者も含めて計画し直して"]),
		);

		expect(operationsOf(api.requests[0], "request")).toEqual(
			expect.arrayContaining(["answer", "change"]),
		);
		expect(reply.toolCalls[0]?.output).toMatchObject({
			action: "plan_again",
			reply: `計画し直しています: ${parentUrl}`,
		});
		expect(store.request(requestId)?.status).toBe("planning");
		expect(calls.map((call) => call.method)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(events).toEqual([
			{
				threadId,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "question_asked",
				detail: { questions: 2 },
			},
			{
				threadId,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "replanned",
				detail: { from: "waiting", withdrawn: 0 },
			},
		]);
	});

	it("起票済みで子の無い依頼に request の change を呼ぶと、親 Issue の worker のラベルを付け直す", async () => {
		const { api, conversation, turn, run, issues, calls } = setup();
		insertRequest(run, "filed");
		issues.set("omni-stove/agent#42", {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
		api.respond(
			toolUse("request", {
				operation: "change",
				target: null,
				instruction: null,
			}),
			text("やり直します"),
		);
		const reply = await conversation().reply(turn(["もう一度動かして"]));

		expect(reply.toolCalls).toEqual([
			{
				name: "request",
				input: { operation: "change", target: null, instruction: null },
				output: {
					status: "done",
					action: "retry",
					reply: `#42 の worker をやり直します（implementation）: ${parentUrl}`,
					url: parentUrl,
				},
				error: null,
			},
		]);
		expect(
			calls.filter((call) =>
				["commentOnIssue", "removeLabel", "addLabels"].includes(call.method),
			),
		).toEqual([
			{
				method: "removeLabel",
				input: {
					repo: "omni-stove/agent",
					issue: 42,
					label: "implementation",
				},
			},
			{
				method: "addLabels",
				input: {
					repo: "omni-stove/agent",
					issue: 42,
					labels: ["implementation"],
				},
			},
		]);
	});

	it("reference の remove で判断材料を外す", async () => {
		const { api, conversation, turn, run, ledger } = setup();
		insertRequest(run, "planning");
		const url = "https://acme.slack.com/archives/C0SPEC/p1700000000000200";
		const parent = { repo: "omni-stove/agent", issueNumber: 42 } as const;
		await ledger.add(parent, {
			title: "Slack #spec のスレッド",
			url,
			contentType: "application/json",
			body: "{}",
		});

		api.respond(toolUse("reference", { operation: "remove", url }), text("…"));
		const removed = await conversation().reply(turn([`${url} は外して`]));
		expect(removed.toolCalls[0]).toMatchObject({
			name: "reference",
			error: null,
			output: { title: "Slack #spec のスレッド", url },
		});
		expect(await ledger.list(parent)).toEqual([]);
	});

	it("request の pause_reminders で期限までリマインダーを止め、期限に1回届くよう予約する", async () => {
		const { api, conversation, turn, run, store, scheduled } = setup();
		const requestId = insertRequest(run, "waiting");
		api.respond(
			toolUse("request", {
				operation: "pause_reminders",
				until: "2030-01-07",
			}),
			text("…"),
		);
		const reply = await conversation().reply(turn(["来週まで待って"]));

		expect(reply.toolCalls[0]).toMatchObject({
			name: "request",
			error: null,
			output: { state: "postponed", request: "omni-stove/agent#42" },
		});
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0]?.target).toMatchObject({
			kind: "postponed",
			requestId,
		});
		expect(store.reminderPause(requestId)?.until).toBe(
			scheduled[0]?.at.getTime(),
		);
	});

	it("request の hand_over で依頼者を替え、親 Issue にコメントする", async () => {
		const { api, conversation, turn, run, store, users, calls } = setup();
		insertRequest(run, "filed");
		await users.register({
			user: bob,
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
		api.respond(
			toolUse("request", { operation: "hand_over", user_id: "<@U0BOB>" }),
			text("…"),
		);
		const reply = await conversation().reply(
			turn(["この依頼は <@U0BOB> に引き継いで"]),
		);

		expect(reply.toolCalls[0]).toMatchObject({
			name: "request",
			error: null,
			output: {
				request: "omni-stove/agent#42",
				user_id: "U0BOB",
				github_login: "bob-gh",
				comment_url: `${parentUrl}#issuecomment-1`,
			},
		});
		expect(calls.map((call) => call.method)).toEqual(["commentOnIssue"]);
		expect(store.latestRequest()?.requestedBy).toEqual(bob);
	});
});

describe("Conversation: 登録と紐付け", () => {
	it("登録の依頼で access の register を呼び、メンションの相手を GitHub login とともに登録する", async () => {
		const { api, conversation, turn, users } = setup();
		api.respond(
			toolUse("access", {
				operation: "register",
				user_id: "<@U0BOB>",
				github_login: "@bob-gh",
			}),
			text("<@U0BOB> を GitHub の bob-gh で登録しました"),
		);
		const reply = await conversation().reply(
			turn(["<@U0BOB> を登録して。GitHub は bob-gh"]),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "access",
				output: {
					user_id: "U0BOB",
					github_login: "bob-gh",
					previous_login: null,
				},
				error: null,
			},
		]);
		expect(await users.find(bob)).toMatchObject({
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
	});

	it("GitHub login として読めなければ登録せず、理由を返す", async () => {
		const { api, conversation, turn, users } = setup();
		api.respond(
			toolUse("access", {
				operation: "register",
				user_id: "U0BOB",
				github_login: "bob_gh",
			}),
			text("GitHub のユーザー名が正しくありません"),
		);
		const reply = await conversation().reply(
			turn(["<@U0BOB> を登録して。GitHub は bob_gh"]),
		);
		expect(reply.toolCalls[0]?.error).toMatch(/GitHub のユーザー名として/);
		expect(await users.find(bob)).toBe(null);
	});

	it("紐付けの依頼で channel_binding の bind を呼び、その場で紐付ける", async () => {
		const { api, conversation, turn, calls, bindings } = setup({
			bound: false,
		});
		api.respond(
			toolUse("channel_binding", {
				operation: "bind",
				repo: "https://github.com/acme/app",
			}),
			text("紐付けました"),
		);
		const reply = await conversation().reply(
			turn(["このチャンネルは acme/app で"]),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "channel_binding",
				error: null,
				output: { previous_repo: null },
			},
		]);
		expect(calls).toEqual([]);
		expect((await bindings.load()).channels).toContainEqual({
			platform: "slack",
			channelId: "C0DEV",
			repo: "acme/app",
		});
	});

	it("登録の解除の依頼で access の unregister を呼び、メンションの相手の登録を外す", async () => {
		const { api, conversation, turn, users } = setup();
		await users.register({
			user: bob,
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
		api.respond(
			toolUse("access", { operation: "unregister", user_id: "<@U0BOB>" }),
			text("<@U0BOB>（bob-gh）の登録を外しました"),
		);
		const reply = await conversation().reply(turn(["<@U0BOB> の登録を外して"]));

		expect(reply.toolCalls).toEqual([
			{
				name: "access",
				input: { operation: "unregister", user_id: "<@U0BOB>" },
				output: {
					reply: "<@U0BOB>（GitHub の bob-gh）の登録を外しました",
					user_id: "U0BOB",
					github_login: "bob-gh",
				},
				error: null,
			},
		]);
		expect(await users.find(bob)).toBe(null);
	});

	it("紐付けの解除の依頼で channel_binding の unbind を呼び、その場で紐付けを外す", async () => {
		const { api, conversation, turn, bindings } = setup();
		api.respond(
			toolUse("channel_binding", { operation: "unbind" }),
			text("外しました"),
		);
		const reply = await conversation().reply(
			turn(["このチャンネルの紐付けを外して"]),
		);

		expect(reply.toolCalls).toMatchObject([
			{
				name: "channel_binding",
				error: null,
				output: { previous_repo: "acme/app" },
			},
		]);
		expect(
			(await bindings.load()).channels.map((binding) => binding.channelId),
		).not.toContain("C0DEV");
	});
});

describe("Conversation: Google との連携", () => {
	const origin = "https://agent.example.com";
	const googleEnv = {
		GOOGLE_OAUTH_CLIENT_ID: "client-123.apps.googleusercontent.com",
		GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
		GOOGLE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
	} as unknown as Env;
	const linkEnv = (db: D1Database): Env => ({ ...googleEnv, DB: db });
	const SENT = "リンクをあなたにだけ送りました";
	const START = `${origin}/oauth/google/start`;

	it("「Google と連携して」で google_account の connect を呼び、リンクは本人向けに分けて model には渡さない", async () => {
		const { api, conversation, turn, db } = setup();
		api.respond(
			toolUse("google_account", { operation: "connect" }),
			text(SENT),
		);
		const reply = await conversation({ env: linkEnv(db) }).reply({
			...turn(["Google と連携して"]),
			origin,
		});

		expect(operationsOf(api.requests[0], "google_account")).toEqual([
			"connect",
			"disconnect",
		]);
		expect(reply.text).toBe(SENT);
		expect(reply.ephemeral).toContain(`${START}?state=`);
		expect(reply.ephemeral).toContain("Gmail の閲覧と下書きの作成も許可して");
		expect(reply.toolCalls).toEqual([
			{
				name: "google_account",
				input: { operation: "connect" },
				output: { reply: SENT },
				error: null,
			},
		]);
		const sent = JSON.stringify(api.requests);
		expect(sent).not.toContain("/oauth/google/start");
		expect(
			JSON.stringify(api.requests.map((request) => request.messages)),
		).not.toContain("ephemeral");
	});

	it("GitHub を登録していない人にも google_account の connect でリンクを返す", async () => {
		const { api, conversation, turn, db } = setup();
		api.respond(
			toolUse("google_account", { operation: "connect" }),
			text(SENT),
		);
		const reply = await conversation({ env: linkEnv(db) }).reply({
			...turn(["Google と連携して"], mallory),
			origin,
		});

		expect(reply.toolCalls).toMatchObject([
			{ name: "google_account", error: null },
		]);
		expect(reply.ephemeral).toContain(`${START}?state=`);
	});

	it("返答の生成に失敗しても、本人向けのリンクは返す", async () => {
		const { api, conversation, turn, db } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		api.respond(toolUse("google_account", { operation: "connect" }));
		const reply = await conversation({ env: linkEnv(db) }).reply({
			...turn(["Google と連携して"]),
			origin,
		});

		expect(reply.text?.startsWith(`${SENT}\n`)).toBe(true);
		expect(reply.ephemeral).toContain(START);
	});

	it("Google の secret が無ければ理由をそのまま投稿し、本人向けには何も出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(toolUse("google_account", { operation: "connect" }), text("…"));
		const reply = await conversation().reply({
			...turn(["Google と連携して"]),
			origin,
		});

		expect(reply.ephemeral).toBe(null);
		expect(reply.toolCalls[0]?.posted).toMatch(/まだ設定されていません/);
		expect(reply.text).toBe(reply.toolCalls[0]?.posted);
	});

	it("「Google の連携を外して」で google_account の disconnect を呼び、外し方と影響をスレッドに返す", async () => {
		const { api, conversation, turn, db } = setup();
		api.respond(
			toolUse("google_account", { operation: "disconnect" }),
			text("…"),
		);
		const reply = await conversation({ env: linkEnv(db) }).reply({
			...turn(["Google の連携を外して"]),
			origin,
		});

		expect(reply.text).toContain("https://myaccount.google.com/connections");
		expect(reply.text).toContain("Google を使う機能がすべて使えなくなります");
		expect(reply.ephemeral).toBe(null);
		expect(reply.toolCalls).toMatchObject([
			{
				name: "google_account",
				output: { status: "manual" },
				error: null,
			},
		]);
	});

	it("Worker の origin が分からないターンにも google_account を渡し、operation は disconnect だけ", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ env: googleEnv }).reply(turn(["Google と連携して"]));

		expect(toolNames(api.requests[0])).toContain("google_account");
		expect(operationsOf(api.requests[0], "google_account")).toEqual([
			"disconnect",
		]);
	});
});

describe("Conversation: freee", () => {
	const origin = "https://agent.example.com";

	it("Worker の origin が分かるターンでは freee に connect と create_expense を渡す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation().reply({ ...turn(["freee と連携して"]), origin });

		expect(operationsOf(api.requests[0], "freee")).toEqual([
			"connect",
			"create_expense",
		]);
	});

	it("Worker の origin が分からないターンでは freee に create_expense だけを渡す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation().reply(turn(["freee と連携して"]));

		expect(operationsOf(api.requests[0], "freee")).toEqual(["create_expense"]);
	});

	it("expenses のグループを止めると freee を渡さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ disabledTools: new Set(["expenses"]) }).reply({
			...turn(["freee と連携して"]),
			origin,
		});

		expect(toolNames(api.requests[0])).not.toContain("freee");
		expect(standInNames(api.requests[0])).not.toContain("freee");
	});
});

describe("Conversation: Notion と Google の作成", () => {
	const parentUrl =
		"https://www.notion.so/acme/Specs-fedcba9876543210fedcba9876543210";
	const notionReply = `Notion にページを作りました: 通知の仕様\n${NEW_NOTION_PAGE_URL}`;
	const sheetReply = `Google スプレッドシートを作りました（あなたのドライブにあり、まだ誰にも共有していません）: 担当表\n${NEW_GOOGLE_SHEET_URL}`;

	it("登録済みの人には依頼の状態に関わらず 4 つの文書の tool を渡し、本文が切れないだけの出力を許す", async () => {
		const { api, conversation, turn, run } = setup({ bound: false });
		insertRequest(run, "planning");
		api.respond(text("…"));
		await conversation().reply(turn(["議事録を Google ドキュメントにして"]));

		expect(toolNames(api.requests[0])).toEqual(
			expect.arrayContaining(DOCUMENT_TOOLS),
		);
		expect(api.requests[0]?.max_tokens).toBe(8192);
	});

	it("notion_page の create で投稿の主の名前でページを作り、reply をそのまま返す", async () => {
		const { api, conversation, turn, created } = setup();
		const input = {
			operation: "create",
			parent_url: parentUrl,
			title: "通知の仕様",
			markdown: "- 1 日 1 回まで\n- 夜間は送らない",
		};
		api.respond(toolUse("notion_page", input), text(notionReply));
		const reply = await conversation().reply(
			turn([
				`${parentUrl} の下に通知の仕様のページを作って。1 日 1 回まで、夜間は送らない`,
			]),
		);

		expect(created).toEqual([
			{
				writer: "notion",
				input: {
					parentUrl,
					title: "通知の仕様",
					markdown: input.markdown,
				},
				user: alice,
			},
		]);
		expect(JSON.parse(String(toolResult(api.requests[1])?.content))).toEqual({
			reply: notionReply,
			title: "通知の仕様",
			url: NEW_NOTION_PAGE_URL,
		});
		expect(reply.text).toBe(notionReply);
		expect(reply.toolCalls).toMatchObject([
			{ name: "notion_page", error: null },
		]);
	});

	it("notion_page の append と google_file の append_doc は、リンクの文書に追記する内容と元スレッドを writer に渡す", async () => {
		const { api, conversation, turn, created } = setup();
		const pageUrl =
			"https://www.notion.so/acme/Retro-0123456789abcdef0123456789abcdef";
		const documentUrl = "https://docs.google.com/document/d/EXISTING/edit";
		api.respond(
			toolUses(
				{
					name: "notion_page",
					input: {
						operation: "append",
						page_url: pageUrl,
						markdown: "- 夜間は送らない",
					},
				},
				{
					name: "google_file",
					input: {
						operation: "append_doc",
						document_url: documentUrl,
						markdown: "- 夜間は送らない",
					},
				},
			),
			text("追記しました"),
		);
		await conversation().reply(
			turn([`この結論を ${pageUrl} と ${documentUrl} に追記して`]),
		);

		const origin = {
			requesterName: null,
			threadUrl: expect.stringContaining("/archives/C0DEV/p1700000000000100"),
		};
		expect(created).toEqual([
			{
				writer: "notion_append",
				input: { pageUrl, markdown: "- 夜間は送らない" },
				user: alice,
				origin,
			},
			{
				writer: "doc_append",
				input: { documentUrl, markdown: "- 夜間は送らない" },
				user: alice,
				origin,
			},
		]);
		const results = api.requests[1]?.messages.at(-1)?.content;
		expect(
			(Array.isArray(results) ? results : []).map((block) =>
				block.type === "tool_result"
					? JSON.parse(String(block.content)).reply
					: null,
			),
		).toEqual([
			`Notion のページに追記しました: 週次の振り返り\n${pageUrl}`,
			`Google ドキュメントに追記しました: 議事録\n${documentUrl}`,
		]);
	});

	it("google_file の create_sheet・create_doc・create_slides はそれぞれの形で writer に渡す", async () => {
		const { api, conversation, turn, created } = setup();
		api.respond(
			{
				content: [
					{
						type: "tool_use",
						id: "toolu_sheet",
						name: "google_file",
						input: {
							operation: "create_sheet",
							title: "担当表",
							sheets: [
								{
									title: "担当",
									rows: [
										["名前", "担当"],
										["alice", "画面"],
									],
								},
							],
						},
					},
					{
						type: "tool_use",
						id: "toolu_doc",
						name: "google_file",
						input: {
							operation: "create_doc",
							title: "議事録",
							markdown: "# 決まったこと\n\n画面は alice",
						},
					},
					{
						type: "tool_use",
						id: "toolu_slides",
						name: "google_file",
						input: {
							operation: "create_slides",
							title: "報告",
							slides: [{ title: "担当", body: "画面は alice" }],
						},
					},
				],
				stop_reason: "tool_use",
			} as unknown as Scripted,
			text("作りました"),
		);
		await conversation().reply(
			turn(["担当表と議事録と報告のスライドを作って。画面は alice"]),
		);

		expect(created).toEqual([
			{
				writer: "sheet",
				input: {
					title: "担当表",
					sheets: [
						{
							title: "担当",
							rows: [
								["名前", "担当"],
								["alice", "画面"],
							],
						},
					],
				},
				user: alice,
			},
			{
				writer: "doc",
				input: { title: "議事録", markdown: "# 決まったこと\n\n画面は alice" },
				user: alice,
			},
			{
				writer: "slides",
				input: {
					title: "報告",
					slides: [{ title: "担当", body: "画面は alice" }],
				},
				user: alice,
			},
		]);
		const results = api.requests[1]?.messages.at(-1)?.content;
		expect(
			(Array.isArray(results) ? results : []).map((block) =>
				block.type === "tool_result"
					? JSON.parse(String(block.content)).url
					: null,
			),
		).toEqual([
			NEW_GOOGLE_SHEET_URL,
			NEW_GOOGLE_DOC_URL,
			NEW_GOOGLE_SLIDES_URL,
		]);
	});

	it("writer が作れなければ理由をそのまま投稿し、model には投稿済みと返す", async () => {
		const { api, conversation, turn, documents } = setup();
		const reason =
			"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください";
		api.respond(
			toolUse("google_file", {
				operation: "create_doc",
				title: "議事録",
				markdown: "x",
			}),
			text(reason),
		);
		const reply = await conversation({
			documents: {
				...documents,
				google: {
					...documents.google,
					async createDocument() {
						throw new DocumentWriteError(reason);
					},
				},
			},
		}).reply(turn(["議事録を Google ドキュメントにして"]));

		expect(toolResult(api.requests[1])).toMatchObject({
			is_error: true,
			content: postedToolError(reason),
		});
		expect(reply.toolCalls[0]?.posted).toBe(reason);
		expect(reply.text).toBe(reason);
	});

	it("返答の生成に失敗しても、作ったファイルのリンクはスレッドに返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		api.respond(
			toolUse("google_file", {
				operation: "create_sheet",
				title: "担当表",
				sheets: [{ title: "担当", rows: [["alice"]] }],
			}),
		);
		const reply = await conversation().reply(turn(["担当表を作って"]));

		expect(reply.text?.startsWith(`${sheetReply}\n`)).toBe(true);
	});
});

describe("Conversation: モデル", () => {
	it("tool ごとに、その結果の後の応答のモデルを差し替えられる", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("計画しています"),
		);
		await conversation({
			toolModels: { request: "claude-sonnet-5-5" },
		}).reply(turn(["x を作って"]));

		expect(api.requests.map((request) => request.model)).toEqual([
			DEFAULT_CONVERSATION_MODEL,
			"claude-sonnet-5-5",
		]);
	});

	it("ターンで呼んだ応答の usage をモデルごとに合計して返す", async () => {
		const { api, conversation, turn } = setup();
		const withUsage = (
			scripted: Scripted,
			model: string,
			usage: Partial<Anthropic.Messages.Usage>,
		) =>
			({
				...scripted,
				model,
				usage: {
					input_tokens: 0,
					output_tokens: 0,
					cache_creation_input_tokens: null,
					cache_read_input_tokens: null,
					...usage,
				},
			}) as unknown as Scripted;
		api.respond(
			withUsage(
				toolUse("reference", { operation: "read", url: "https://example.com" }),
				"claude-haiku-5-5",
				{
					input_tokens: 100,
					output_tokens: 20,
					cache_read_input_tokens: 300,
					cache_creation_input_tokens: 40,
				},
			),
			withUsage(
				toolUse(
					"reference",
					{ operation: "read", url: "https://example.com" },
					"toolu_2",
				),
				"claude-sonnet-5-5",
				{ input_tokens: 7, output_tokens: 3 },
			),
			withUsage(text("読めませんでした"), "claude-haiku-5-5", {
				input_tokens: 50,
				output_tokens: 10,
				cache_read_input_tokens: 5,
			}),
		);
		const reply = await conversation().reply(turn(["この資料を読んで"]));

		expect(reply.usage).toEqual([
			{
				model: "claude-haiku-5-5",
				inputTokens: 150,
				outputTokens: 30,
				cacheReadTokens: 305,
				cacheWriteTokens: 40,
			},
			{
				model: "claude-sonnet-5-5",
				inputTokens: 7,
				outputTokens: 3,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		]);
	});

	it("途中で API が失敗しても、それまでの応答の usage は返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		// A tool not offered at all, so the turn has no result that would stand for a reply.
		api.respond(toolUse("edit_document", { url: "https://example.com" }));
		const reply = await conversation().reply(turn(["この資料を読んで"]));

		expect(reply.text).toBe(MODEL_UNAVAILABLE_REPLY);
		expect(reply.usage).toEqual([
			{
				model: DEFAULT_CONVERSATION_MODEL,
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		]);
	});

	it("モデルが拒否したら「答えられませんでした」と返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond({
			content: [],
			stop_reason: "refusal",
		} as unknown as Scripted);
		const reply = await conversation().reply(turn(["…"]));
		expect(reply.text).toBe(REFUSED_REPLY);
	});

	it("tool を実行した後にモデルが拒否したら、実行済みの結果を添えて返す", async () => {
		const { api, conversation, turn, created } = setup();
		api.respond(
			toolUse("google_file", {
				operation: "create_doc",
				title: "議事録",
				markdown: "x",
			}),
			{ content: [], stop_reason: "refusal" } as unknown as Scripted,
		);
		const reply = await conversation().reply(
			turn(["議事録を Google ドキュメントにして"]),
		);

		expect(created).toHaveLength(1);
		expect(reply.text).toContain(NEW_GOOGLE_DOC_URL);
		expect(reply.text).toContain("google_file は実行済みです");
	});

	/** A response cut off at the output limit in the middle of a call of `name`. */
	const cutOffCall = (name: string): Scripted =>
		({
			content: [
				{ type: "text", text: "作ります", citations: null },
				{ type: "tool_use", id: "toolu_cut", name, input: {} },
			],
			stop_reason: "max_tokens",
		}) as unknown as Scripted;

	it("tool の呼び出しが出力の上限で切れたら、上限を上げて1回だけ頼み直す", async () => {
		const { api, conversation, turn, created } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		api.respond(
			cutOffCall("google_file"),
			toolUse("google_file", {
				operation: "create_doc",
				title: "議事録",
				markdown: "長い本文",
			}),
			text("作りました"),
		);
		const reply = await conversation().reply(
			turn(["議事録を Google ドキュメントにして"]),
		);

		expect(api.requests.map((request) => request.max_tokens)).toEqual([
			8192, 32000, 32000,
		]);
		expect(api.requests[1]?.messages).toEqual(api.requests[0]?.messages);
		expect(created).toHaveLength(1);
		expect(reply.text).toContain(NEW_GOOGLE_DOC_URL);
	});

	it("上げた上限でも切れたら、実行済みの結果と分けて頼む案内を返し、切れた呼び出しは実行しない", async () => {
		const { api, conversation, turn, created } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		api.respond(
			toolUse("notion_page", {
				operation: "create",
				parent_url:
					"https://www.notion.so/acme/Specs-fedcba9876543210fedcba9876543210",
				title: "目次",
				markdown: "x",
			}),
			cutOffCall("google_file"),
			cutOffCall("google_file"),
		);
		const reply = await conversation().reply(
			turn(["目次を Notion に、議事録を Google ドキュメントにして"]),
		);

		expect(api.requests).toHaveLength(3);
		expect(created.map((each) => each.writer)).toEqual(["notion"]);
		expect(reply.text).toContain(NEW_NOTION_PAGE_URL);
		expect(reply.text).toContain("notion_page は実行済みです");
		expect(reply.text).toContain("何回かに分けて頼んでください");
		expect(reply.text).not.toContain("やり直す必要はありません");
	});

	it("本文だけが出力の上限で切れたら、切れたことを添えて返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond({
			content: [{ type: "text", text: "長い説明の途中", citations: null }],
			stop_reason: "max_tokens",
		} as unknown as Scripted);
		const reply = await conversation().reply(turn(["詳しく説明して"]));

		expect(api.requests).toHaveLength(1);
		expect(reply.text).toBe(
			"長い説明の途中\n\n（返答が長すぎたため、ここで切れています）",
		);
	});

	it("API を呼べなければ決まった文を返す", async () => {
		const { conversation, turn } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reply = await conversation().reply(turn(["x を作って"]));
		expect(reply).toEqual({
			text: MODEL_UNAVAILABLE_REPLY,
			ephemeral: null,
			posts: [],
			toolCalls: [],
			usage: [],
		});
	});

	it("英語のスレッドでは、決まった返事と使えない tool の理由を英語で書く", async () => {
		const { api, conversation, turn } = setup({ locale: "en" });
		api.respond({
			content: [],
			stop_reason: "refusal",
		} as unknown as Scripted);
		const refused = await conversation().reply(turn(["Can you do this?"]));
		expect(refused.text).toBe("I couldn't answer that");

		api.respond(toolUse("request", { operation: "cancel" }), text("…"));
		const cancel = await conversation().reply(turn(["Cancel it"]));
		expect(cancel.text).toBe("This thread has no request yet");

		vi.spyOn(console, "error").mockImplementation(() => {});
		const unavailable = await conversation().reply(turn(["Build x"]));
		expect(unavailable.text).toBe(
			"Couldn't reach the conversation model. Try again in a while",
		);
	});

	it("tool を呼び続けるモデルは決まった回数で止める", async () => {
		const { api, conversation, turn } = setup();
		for (let i = 0; i < 10; i++) {
			api.respond(toolUse("edit_document", { url: "https://example.com" }));
		}
		const reply = await conversation().reply(turn(["この資料を読んで"]));
		expect(reply.text).toBe(TOO_MANY_ROUNDS_REPLY);
		expect(api.requests).toHaveLength(4);
	});

	it("空の投稿だけなら API を呼ばない", async () => {
		const { api, conversation, turn } = setup();
		const reply = await conversation().reply(turn([" ", ""]));
		expect(reply).toEqual({
			text: null,
			ephemeral: null,
			posts: [],
			toolCalls: [],
			usage: [],
		});
		expect(api.requests).toEqual([]);
	});
});

describe("Conversation: 宿の空室", () => {
	it("状態に日本時間の今日を曜日つきで入れる", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ now: () => Date.UTC(2026, 10, 30, 15, 0, 0) }).reply(
			turn(["来週の金曜から1泊したい"]),
		);
		expect(threadState(api.requests[0])).toMatchObject({
			today: "2026-12-01 (火)",
			time: "00:00",
		});
	});

	it("状態に今日から14日分の日付を日本時間の曜日つきで入れる", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ now: () => Date.UTC(2026, 11, 10, 14, 59, 0) }).reply(
			turn(["来週の金曜10時にリマインドして"]),
		);
		const state = threadState(api.requests[0]) as {
			upcoming_days: string[];
		};
		expect(state.upcoming_days).toHaveLength(14);
		expect(state.upcoming_days[0]).toBe("2026-12-10 (木)");
		expect(state.upcoming_days[1]).toBe("2026-12-11 (金)");
		expect(state.upcoming_days[8]).toBe("2026-12-18 (金)");
		expect(state.upcoming_days[13]).toBe("2026-12-23 (水)");
	});

	it("楽天の設定が無くても search_hotels を渡し、呼ばれたら設定を頼むよう model に返す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(
			toolUse("search_hotels", {
				checkin_date: "2099-12-11",
				checkout_date: "2099-12-12",
				adults: 2,
				place: "新宿",
			}),
			text("…"),
		);
		const reply = await conversation().reply(
			turn(["2099-12-11 から1泊、2人で新宿の近くの宿を探して"]),
		);
		expect(toolNames(api.requests[0])).toContain("search_hotels");
		expect(reply.toolCalls).toEqual([
			{
				name: "search_hotels",
				input: expect.anything(),
				output: null,
				error:
					"次の理由はもうそのままスレッドに投稿しました。同じ理由を繰り返したり言い換えたりしないでください: 楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
				posted:
					"楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
			},
		]);
	});
});

describe("Conversation: 店探し", () => {
	it("ホットペッパーの設定が無くても search_restaurants を渡し、呼ばれたら設定を頼むよう model に返す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(
			toolUse("search_restaurants", { keyword: "新宿 焼き鳥" }),
			text("…"),
		);
		const reply = await conversation().reply(
			turn(["新宿で美味しい焼き鳥屋を探して"]),
		);
		expect(toolNames(api.requests[0])).toContain("search_restaurants");
		expect(reply.toolCalls).toEqual([
			{
				name: "search_restaurants",
				input: expect.anything(),
				output: null,
				error:
					"次の理由はもうそのままスレッドに投稿しました。同じ理由を繰り返したり言い換えたりしないでください: ホットペッパーの設定がないため、店を探せません。管理者にホットペッパーグルメ Webサービスの API キーの設定を頼んでください",
				posted:
					"ホットペッパーの設定がないため、店を探せません。管理者にホットペッパーグルメ Webサービスの API キーの設定を頼んでください",
			},
		]);
	});
});

describe("Conversation: Slack のスレッドを読む", () => {
	const link = "https://acme.slack.com/archives/C0OPS/p1796097828668539";
	const slackThreads: SlackThreadReader = {
		async readThread() {
			return {
				channel: { id: "C0OPS", name: "ops" },
				threadTs: "1796097828.668539",
				linkedTs: "1796097828.668539",
				messages: [
					{ ts: "1796097828.668539", user: "U0BOB", text: "ログインが落ちる" },
				],
				truncated: false,
			};
		},
	};

	it("Slack のユーザーには chat_thread の read_linked を渡し、読んだ投稿を model に返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("chat_thread", { operation: "read_linked", url: link }),
			text("…"),
		);
		const reply = await conversation({ slackThreads }).reply(
			turn([`${link} これ対応済み？`]),
		);
		expect(operationsOf(api.requests[0], "chat_thread")).toEqual([
			"read_linked",
		]);
		expect(reply.toolCalls[0]).toMatchObject({
			name: "chat_thread",
			error: null,
			output: {
				channel: { id: "C0OPS", name: "ops" },
				messages: [
					{
						ts: "1796097828.668539",
						user: "U0BOB",
						text: "ログインが落ちる",
						linked: true,
					},
				],
				truncated: false,
			},
		});
	});

	it("Slack ではこのスレッドの読み手もあれば、read_this と read_linked の両方を出す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({
			slackThreads,
			threadHistory: {
				slack: {
					async readThread() {
						return { posts: [], truncated: false };
					},
				},
			},
		}).reply(turn([`${link} これ対応済み？`]));
		expect(operationsOf(api.requests[0], "chat_thread")).toEqual([
			"read_this",
			"read_linked",
		]);
	});

	it("Slack でないユーザーには、Slack の読み手があっても read_linked を出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ slackThreads }).reply(
			turn([`${link} これ対応済み？`], {
				platform: "discord",
				userId: "100",
			}),
		);
		expect(toolNames(api.requests[0])).not.toContain("chat_thread");
	});

	it("どちらの読み手も無ければ chat_thread を渡さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation().reply(turn([`${link} これ対応済み？`]));
		expect(toolNames(api.requests[0])).not.toContain("chat_thread");
	});
});

describe("Conversation: ワークスペースの投稿を検索する", () => {
	function searcher() {
		const calls: {
			query: ChatSearchQuery;
			user: ChatUser;
			token: string | null;
		}[] = [];
		const search: MessageSearcher = {
			async search(query, user, token) {
				calls.push({ query, user, token });
				return [
					{
						channel: { id: "C0DEV", name: "dev" },
						author: { id: "U0BOB", name: "bob" },
						text: "リリースは金曜に決定",
						postedAt: "2026-11-20T03:00:00.000Z",
						url: "https://acme.slack.com/archives/C0DEV/p1",
					},
				];
			},
		};
		return { search, calls };
	}

	it("@agent をつけた Slack の投稿では、action_token を渡して検索する", async () => {
		const { api, conversation, turn } = setup();
		const { search, calls } = searcher();
		api.respond(toolUse("search_messages", { query: "リリース" }), text("…"));
		const reply = await conversation({ chatSearch: { slack: search } }).reply({
			...turn(["リリースの話どこだっけ"]),
			slackActionToken: "action-1",
		});
		expect(toolNames(api.requests[0])).toContain("search_messages");
		expect(calls).toEqual([
			{
				query: {
					text: "リリース",
					after: null,
					before: null,
					timeZone: "Asia/Tokyo",
					sort: "relevance",
				},
				user: alice,
				token: "action-1",
			},
		]);
		expect(reply.toolCalls[0]).toMatchObject({
			name: "search_messages",
			error: null,
			output: {
				results: [
					{
						channel: "dev",
						author: "bob",
						text: "リリースは金曜に決定",
						posted_at: "2026-11-20 12:00",
						url: "https://acme.slack.com/archives/C0DEV/p1",
					},
				],
			},
		});
	});

	it("action_token の無い Slack の投稿では渡さず、@agent をつけるよう理由を示す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(toolUse("search_messages", { query: "リリース" }), text("…"));
		const reply = await conversation({
			chatSearch: { slack: searcher().search },
		}).reply(turn(["リリースの話どこだっけ"]));
		expect(toolNames(api.requests[0])).not.toContain("search_messages");
		expect(standInNames(api.requests[0])).toContain("search_messages");
		expect(reply.text).toBe(conversationWords("ja").slackSearchNeedsMention);
	});

	it("そのプラットフォームの searcher が無ければ渡さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({ chatSearch: { discord: searcher().search } }).reply({
			...turn(["リリースの話どこだっけ"]),
			slackActionToken: "action-1",
		});
		expect(toolNames(api.requests[0])).not.toContain("search_messages");
		expect(standInNames(api.requests[0])).not.toContain("search_messages");
	});

	it("止めたグループの chat_search で止まる", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({
			chatSearch: { slack: searcher().search },
			disabledTools: new Set(["chat_search"]),
		}).reply({ ...turn(["リリースの話どこだっけ"]), slackActionToken: "a" });
		expect(toolNames(api.requests[0])).not.toContain("search_messages");
		expect(standInNames(api.requests[0])).not.toContain("search_messages");
	});
});

describe("Conversation: チャンネルを期間で振り返る", () => {
	function channelReader() {
		const requests: ChannelHistoryRequest[] = [];
		const reader: ChannelHistoryReader = {
			async read(request) {
				requests.push(request);
				return {
					channels: [
						{
							asked: request.channels[0] ?? "",
							id: "C0DEV",
							name: "dev",
							link: "https://acme.slack.com/archives/C0DEV",
							posts: [
								{
									id: "1.000100",
									threadId: null,
									authorId: "U0BOB",
									authorName: "bob",
									text: "リリースは金曜に決定",
									postedAt: "1970-01-01T00:00:01.000Z",
									link: "https://acme.slack.com/archives/C0DEV/p1000100",
									reactions: [],
									replyCount: 0,
									period: "during",
								},
							],
							truncated: false,
						},
					],
					unreadable: [],
				};
			},
		};
		return { reader, requests };
	}

	it("Slack ではチャンネルを指定されなければ、このスレッドのチャンネルを読む", async () => {
		const { api, conversation, turn } = setup();
		const { reader, requests } = channelReader();
		api.respond(
			toolUse("channel_history", { operation: "read", from: "1970-01-01" }),
			text("…"),
		);
		const reply = await conversation({ channelHistory: reader }).reply(
			turn(["昨日からここで決まったことを教えて"]),
		);
		expect(toolNames(api.requests[0])).toContain("channel_history");
		expect(requests.map((request) => request.channels)).toEqual([["C0DEV"]]);
		expect(reply.toolCalls[0]).toMatchObject({
			name: "channel_history",
			error: null,
			output: {
				channels: [
					{
						channel: "#dev",
						posts: [
							{
								text: "リリースは金曜に決定",
								link: "https://acme.slack.com/archives/C0DEV/p1000100",
							},
						],
					},
				],
			},
		});
	});

	it("Teams と Discord の会話には出さない", async () => {
		for (const user of [
			{ platform: "teams", userId: "29:abc" },
			{ platform: "discord", userId: "100" },
		] satisfies ChatUser[]) {
			const { api, conversation, turn } = setup();
			api.respond(text("…"));
			await conversation({ channelHistory: channelReader().reader }).reply(
				turn(["先週決まったことを教えて"], user),
			);
			expect(toolNames(api.requests[0]), user.platform).not.toContain(
				"channel_history",
			);
			expect(standInNames(api.requests[0]), user.platform).not.toContain(
				"channel_history",
			);
		}
	});

	it("読み手が無いとき、止めたグループの catch_up では渡さない", async () => {
		for (const extra of [
			{},
			{
				channelHistory: channelReader().reader,
				disabledTools: new Set(["catch_up"] as const),
			},
		] satisfies Partial<ConversationDeps>[]) {
			const { api, conversation, turn } = setup();
			api.respond(text("…"));
			await conversation(extra).reply(turn(["先週決まったことを教えて"]));
			expect(toolNames(api.requests[0])).not.toContain("channel_history");
			expect(standInNames(api.requests[0])).not.toContain("channel_history");
		}
	});
});

describe("Conversation: 起票の tool・スレッドを読む・日程調整・リマインダー", () => {
	const reader = (posts: string[]): ThreadHistoryReader => ({
		async readThread() {
			return {
				posts: posts.map((text) => ({
					authorId: "U0BOB",
					authorName: "bob",
					text,
					postedAt: "2026-12-01T01:00:00Z",
				})),
				truncated: false,
			};
		},
	});

	function notices(run: ReturnType<typeof threadDatabase>) {
		const store = new NoticeStore(run, () => 1_000);
		const scheduledNotices: { at: Date; payload: NoticePayload }[] = [];
		return {
			store,
			scheduledNotices,
			deps: {
				store,
				scheduleNotice: async (at: Date, payload: NoticePayload) => {
					scheduledNotices.push({ at, payload });
					return `schedule-${scheduledNotices.length}`;
				},
				cancelNotice: async () => true,
			},
		};
	}

	it("起票は request の open だけで、紐付いていないチャンネルでは open が紐付けの理由を返す", async () => {
		const bound = setup();
		bound.api.respond(text("…"));
		await bound.conversation().reply(bound.turn(["Issue にしといて"]));
		expect(operationsOf(bound.api.requests[0], "request")).toContain("open");

		const unbound = setup({ bound: false });
		unbound.api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
			}),
			text("紐付けてください"),
		);
		const reply = await unbound
			.conversation()
			.reply(unbound.turn(["Issue にしといて"]));
		expect(operationsOf(unbound.api.requests[0], "request")).toContain("open");
		expect(standInNames(unbound.api.requests[0])).not.toContain("request");
		expect(standInNames(unbound.api.requests[0])).toEqual(
			expect.arrayContaining(["ask_repo", "list_pull_requests"]),
		);
		expect(reply.text).toBe(channelWords("ja").notBound);
		expect(threadState(unbound.api.requests[0])).toMatchObject({
			channel: { repo: null },
		});
	});

	it("request は未登録の人には代わりの tool として渡し、change を呼ばれたら登録の理由を返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("request", { operation: "change", target: "#42" }),
			text("登録してください"),
		);
		const reply = await conversation().reply(turn(["#42 を直して"], mallory));
		expect(toolNames(api.requests[0])).not.toContain("request");
		expect(standInNames(api.requests[0])).toContain("request");
		expect(reply.text).toBe(NOT_REGISTERED_REASON);
	});

	it("未登録の人の紐付いていないチャンネルでは、request の open は登録の理由を返す", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
			}),
			text("…"),
		);
		const reply = await conversation().reply(turn(["Issue 立てて"], mallory));
		expect(reply.text).toBe(NOT_REGISTERED_REASON);
	});

	it("chat_thread の read_this は読み手のあるプラットフォームで渡し、スレッドの投稿を model に返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("chat_thread", { operation: "read_this" }),
			text("要約です"),
		);
		const reply = await conversation({
			threadHistory: { slack: reader(["金曜に出す", "bob が担当"]) },
		}).reply(turn(["このスレッド要約して"]));

		expect(operationsOf(api.requests[0], "chat_thread")).toEqual(["read_this"]);
		expect(reply.toolCalls[0]?.output).toMatchObject({
			messages: [
				{ author: "bob", text: "金曜に出す" },
				{ author: "bob", text: "bob が担当" },
			],
			truncated: false,
		});
		expect(reply.text).toBe("要約です");
	});

	it("Teams のスレッドでも、Teams の読み手があれば read_this だけを渡して文字起こしを返す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("chat_thread", { operation: "read_this" }),
			text("議事録です"),
		);
		const reply = await conversation({
			slackThreads: {
				async readThread() {
					throw new Error("a Teams turn must not read a Slack link");
				},
			},
			threadHistory: {
				teams: {
					async readThread() {
						return {
							posts: [
								{
									authorId: null,
									authorName: "Alice",
									text: "見積もりは Bob が金曜に出す",
									postedAt: "2026-12-01T01:00:00Z",
								},
							],
							truncated: false,
							transcript: true,
						};
					},
				},
			},
		}).reply(
			turn(["この会議の議事録にして"], { platform: "teams", userId: "29:abc" }),
		);

		expect(operationsOf(api.requests[0], "chat_thread")).toEqual(["read_this"]);
		expect(reply.toolCalls[0]?.output).toMatchObject({
			messages: [{ author: "Alice", text: "見積もりは Bob が金曜に出す" }],
			truncated: false,
		});
		expect(reply.text).toBe("議事録です");
	});

	it("Discord のスレッドでは、Discord の読み手があれば read_this だけを渡す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"));
		await conversation({
			threadHistory: { discord: reader([]) },
		}).reply(turn(["要約して"], { platform: "discord", userId: "100" }));

		expect(operationsOf(api.requests[0], "chat_thread")).toEqual(["read_this"]);
	});

	it("読み手の無いプラットフォームには chat_thread を渡さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"), text("…"));
		await conversation({
			threadHistory: { slack: reader([]) },
		}).reply(turn(["要約して"], { platform: "teams", userId: "29:abc" }));
		await conversation({
			threadHistory: { discord: reader([]) },
		}).reply(turn(["要約して"]));

		expect(toolNames(api.requests[0])).not.toContain("chat_thread");
		expect(toolNames(api.requests[1])).not.toContain("chat_thread");
	});

	it("reminder は未登録の人にも渡し、set で記録して送る時刻を予約する", async () => {
		const { api, conversation, turn, run } = setup();
		const reminders = notices(run);
		api.respond(
			toolUse("reminder", {
				operation: "set",
				text: "請求書を送る",
				at: "2099-01-05T10:00",
			}),
			text("…"),
		);
		const reply = await conversation({ notices: reminders.deps }).reply(
			turn(["2099-01-05 10時に請求書を送るって言って"], mallory),
		);

		expect(toolNames(api.requests[0])).toContain("reminder");
		expect(reminderOperations(api.requests[0])).toEqual([
			"set",
			"list",
			"cancel",
		]);
		expect(reply.toolCalls).toMatchObject([{ name: "reminder", error: null }]);
		expect(reminders.store.active()).toMatchObject([
			{ text: "請求書を送る", createdBy: mallory, scheduleId: "schedule-1" },
		]);
		expect(reminders.scheduledNotices).toEqual([
			{
				at: new Date(Date.UTC(2099, 0, 5, 1, 0)),
				payload: { kind: "notice", id: 1 },
			},
		]);
	});

	it("状態にスレッドの生きているリマインダーを入れ、reminder の list を呼ばずにその ID で取り消せる", async () => {
		const { api, conversation, turn, run } = setup();
		const reminders = notices(run);
		const mine = reminders.store.create({
			timeZone: "Asia/Tokyo",
			createdBy: alice,
			recipients: [alice],
			text: "請求書を送る",
			destination: "thread",
			onceAt: Date.UTC(2099, 0, 5, 1, 0),
			rule: null,
			nextAt: Date.UTC(2099, 0, 5, 1, 0),
		});
		const bobs = reminders.store.create({
			timeZone: "Asia/Tokyo",
			createdBy: bob,
			recipients: [bob],
			text: "定例",
			destination: "thread",
			onceAt: null,
			rule: "0 10 * * 1",
			nextAt: Date.UTC(2099, 0, 5, 1, 30),
		});
		const gone = reminders.store.create({
			timeZone: "Asia/Tokyo",
			createdBy: alice,
			recipients: [alice],
			text: "もう要らない",
			destination: "thread",
			onceAt: Date.UTC(2099, 0, 6, 1, 0),
			rule: null,
			nextAt: Date.UTC(2099, 0, 6, 1, 0),
		});
		reminders.store.cancel(gone.id);
		api.respond(
			toolUse("reminder", { operation: "cancel", id: mine.id }),
			text("…"),
		);
		const reply = await conversation({ notices: reminders.deps }).reply(
			turn(["さっきのリマインダー消して"]),
		);

		expect(threadState(api.requests[0])).toMatchObject({
			reminders: [
				{
					id: mine.id,
					text: "請求書を送る",
					next_at: "2099-01-05 (月) 10:00",
					set_by_you: true,
				},
				{
					id: bobs.id,
					text: "定例",
					next_at: "2099-01-05 (月) 10:30",
					set_by_you: false,
				},
			],
		});
		expect(reply.toolCalls).toMatchObject([{ name: "reminder", error: null }]);
		expect(api.requests).toHaveLength(2);
		expect(reminders.store.active().map(({ id }) => id)).toEqual([bobs.id]);
	});

	it("reminder に set・list・cancel を渡さないターンでは、状態にリマインダーを入れない", async () => {
		const { api, conversation, turn, run } = setup();
		api.respond(text("…"), text("…"));
		await conversation().reply(turn(["リマインダー消して"]));
		await conversation({
			notices: notices(run).deps,
			disabledTools: new Set(["reminders"]),
		}).reply(turn(["リマインダー消して"]));
		expect(threadState(api.requests[0])).not.toHaveProperty("reminders");
		expect(threadState(api.requests[1])).not.toHaveProperty("reminders");
	});

	it("relays があれば channel_post を渡して別のチャンネルに届け、reminders グループを止めたターンでは渡さない", async () => {
		const { api, conversation, turn } = setup();
		const posted: { channel: ChatChannel; markdown: string }[] = [];
		const recorded: unknown[] = [];
		const relays = {
			check: async () => ({ ok: true }) as const,
			post: async (target: ChatChannel, markdown: string) => {
				posted.push({ channel: target, markdown });
				return "slack:C0OPS:1700000100.000200";
			},
			store: {
				async record(input: unknown) {
					recorded.push(input);
					return {} as never;
				},
			},
		};
		api.respond(
			toolUse("channel_post", {
				channel_id: "<#C0OPS|ops>",
				text: "通知は 1 日 1 回までに決まりました",
			}),
			text("…"),
			text("…"),
		);
		const reply = await conversation({ relays }).reply(
			turn(["この結論を <#C0OPS|ops> に共有して"]),
		);
		await conversation({
			relays,
			disabledTools: new Set(["reminders"]),
		}).reply(turn(["この結論を <#C0OPS|ops> に共有して"]));

		expect(toolNames(api.requests[0])).toContain("channel_post");
		expect(toolNames(api.requests[0])).not.toContain("reminder");
		expect(reply.toolCalls).toMatchObject([
			{ name: "channel_post", error: null },
		]);
		expect(posted).toHaveLength(1);
		expect(posted[0]?.channel).toEqual({
			platform: "slack",
			channelId: "C0OPS",
		});
		expect(posted[0]?.markdown).toContain("通知は 1 日 1 回までに決まりました");
		expect(recorded).toMatchObject([
			{
				channel: { platform: "slack", channelId: "C0OPS" },
				threadId: "slack:C0OPS:1700000100.000200",
				sourceThreadId: threadId,
				requestedBy: alice,
			},
		]);
		expect(toolNames(api.requests[2])).not.toContain("channel_post");
		expect(standInNames(api.requests[2])).not.toContain("channel_post");
		expect(posted).toHaveLength(1);
	});

	it("surveys があれば Slack の会話にだけ survey を渡し、確認待ちの質問を見せる。Teams・Discord と surveys を止めたターンでは渡さない", async () => {
		const { api, conversation, turn, db } = setup();
		const store = new D1SurveyStore(db, () => 1_000);
		await store.create({
			timeZone: "Asia/Tokyo",
			requester: alice,
			threadId,
			channelId: "C0DEV",
			question: "新しいロゴは A と B のどちら？",
			answerType: "single",
			options: ["A", "B"],
			visibility: "named",
			deadlineAt: 10_000_000,
			remindAt: null,
			locale: "ja",
			recipients: [{ kind: "user", id: "U0BOB" }],
			targets: [{ userId: "U0BOB", via: { kind: "user", id: "U0BOB" } }],
		});
		const unused = () => {
			throw new Error("not used");
		};
		const surveys: SurveyToolDeps = {
			desk: {
				draft: unused,
				replace: unused,
				discard: unused,
				revise: unused,
				status: unused,
				close: unused,
				cancel: unused,
			},
			surveys: store,
			people: { findGroup: unused, findPerson: unused, findChannel: unused },
			names: { names: async () => new Map() },
			check: async () => ({ ok: true }),
		};
		api.respond(text("…"), text("…"), text("…"), text("…"));
		await conversation({ surveys }).reply(turn(["開発チームに変えて"]));
		await conversation({ surveys }).reply(
			turn(["開発チームに聞いて"], { platform: "discord", userId: "1001" }),
		);
		await conversation({ surveys }).reply(
			turn(["開発チームに聞いて"], { platform: "teams", userId: "29:alice" }),
		);
		await conversation({
			surveys,
			disabledTools: new Set(["surveys"]),
		}).reply(turn(["開発チームに聞いて"]));

		expect(toolNames(api.requests[0])).toContain("survey");
		expect(threadState(api.requests[0])).toMatchObject({
			surveys: [
				{
					survey_id: 1,
					question: "新しいロゴは A と B のどちら？",
					status: "pending",
				},
			],
		});
		for (const request of api.requests.slice(1)) {
			expect(toolNames(request)).not.toContain("survey");
			expect(standInNames(request)).not.toContain("survey");
			expect(threadState(request)).not.toHaveProperty("surveys");
		}
	});

	it("checklists があれば Slack の会話にだけ checklist を渡し、Teams・Discord と checklists を止めたターンでは渡さない", async () => {
		const { api, conversation, turn } = setup();
		const checklists = {} as unknown as ChecklistToolDeps;
		api.respond(text("…"), text("…"), text("…"), text("…"));
		await conversation({ checklists }).reply(
			turn(["新しい人が入ったら手順を進めて"]),
		);
		await conversation({ checklists }).reply(
			turn(["新しい人が入ったら手順を進めて"], {
				platform: "discord",
				userId: "1001",
			}),
		);
		await conversation({ checklists }).reply(
			turn(["新しい人が入ったら手順を進めて"], {
				platform: "teams",
				userId: "29:alice",
			}),
		);
		await conversation({
			checklists,
			disabledTools: new Set(["checklists"]),
		}).reply(turn(["新しい人が入ったら手順を進めて"]));

		expect(toolNames(api.requests[0])).toContain("checklist");
		for (const request of api.requests.slice(1)) {
			expect(toolNames(request)).not.toContain("checklist");
			expect(standInNames(request)).not.toContain("checklist");
		}
	});

	it("approvals・documentFolders があれば Slack の会話にだけ approval と document_folder を渡し、Teams・Discord と approvals を止めたターンでは渡さない", async () => {
		const { api, conversation, turn } = setup();
		const approvals = {} as unknown as ApprovalToolDeps;
		const documentFolders =
			{} as unknown as ConversationDeps["documentFolders"];
		api.respond(text("…"), text("…"), text("…"), text("…"));
		await conversation({ approvals, documentFolders }).reply(
			turn(["佐藤さんに承認をもらって"]),
		);
		await conversation({ approvals, documentFolders }).reply(
			turn(["佐藤さんに承認をもらって"], {
				platform: "discord",
				userId: "1001",
			}),
		);
		await conversation({ approvals, documentFolders }).reply(
			turn(["佐藤さんに承認をもらって"], {
				platform: "teams",
				userId: "29:alice",
			}),
		);
		await conversation({
			approvals,
			documentFolders,
			disabledTools: new Set(["approvals"]),
		}).reply(turn(["佐藤さんに承認をもらって"]));

		expect(toolNames(api.requests[0])).toEqual(
			expect.arrayContaining(["approval", "document_folder"]),
		);
		for (const request of api.requests.slice(1)) {
			for (const name of ["approval", "document_folder"]) {
				expect(toolNames(request)).not.toContain(name);
				expect(standInNames(request)).not.toContain(name);
			}
		}
	});

	it("access で GitHub の login を登録すると githubRegistered に登録した人を伝える", async () => {
		const { api, conversation, turn } = setup();
		const registered = vi.fn<(user: ChatUser) => void>();
		api.respond(
			toolUse("access", { operation: "register", github_login: "alice-new" }),
			text("登録しました"),
		);
		const reply = await conversation({ githubRegistered: registered }).reply(
			turn(["GitHub は alice-new です"]),
		);

		expect(reply.toolCalls).toMatchObject([{ name: "access", error: null }]);
		expect(registered).toHaveBeenCalledWith(alice);
	});

	it("予定を読めるときだけ reminder に agenda を渡し、set の agenda で朝の予定まとめを記録する", async () => {
		const { api, conversation, turn, run } = setup();
		const reminders = notices(run);
		api.respond(
			text("…"),
			toolUse("reminder", { operation: "set", agenda: true }),
			text("…"),
		);
		await conversation({ notices: reminders.deps }).reply(
			turn(["毎朝予定を教えて"]),
		);
		const reply = await conversation({
			notices: reminders.deps,
			calendarAgenda: { listEvents: async () => null },
		}).reply(turn(["毎朝予定を教えて"]));

		const schemaOf = (index: number) =>
			(
				(api.requests[index]?.tools ?? []).find(
					(tool) => "name" in tool && tool.name === "reminder",
				) as { input_schema: { properties: Record<string, unknown> } }
			).input_schema.properties;
		expect(schemaOf(0)).not.toHaveProperty("agenda");
		expect(schemaOf(1)).toHaveProperty("agenda");
		expect(reply.toolCalls).toMatchObject([{ name: "reminder", error: null }]);
		expect(reminders.store.active()).toMatchObject([
			{ content: "agenda", rule: "30 8 * * 1-5", recipients: [alice] },
		]);
	});

	it("calendar の create は desk に提案して、カードを posts で返す", async () => {
		const { api, conversation, turn } = setup();
		const proposed: unknown[] = [];
		const change = {
			id: 5,
			timeZone: "Asia/Tokyo",
			operation: "create",
			event: {
				title: "歯医者",
				time: {
					start: Date.UTC(2099, 0, 9, 6, 0),
					end: Date.UTC(2099, 0, 9, 7, 0),
				},
			},
			createdBy: alice,
			calendarId: "primary",
			eventId: null,
			status: "pending",
			link: null,
			failure: null,
			cardMessageId: null,
			createdAt: 0,
			decidedAt: null,
		} as const;
		api.respond(
			toolUse("calendar", {
				operation: "create",
				title: "歯医者",
				start: "2099-01-09T15:00",
			}),
			text("…"),
		);
		const reply = await conversation({
			calendarChanges: {
				propose: async (user, input) => {
					proposed.push({ user, input });
					return { kind: "proposed", change };
				},
			},
		}).reply(turn(["2099年1月9日15時に歯医者を入れて"]));

		expect(proposed).toEqual([
			{
				user: alice,
				input: {
					operation: "create",
					calendarId: "primary",
					event: {
						title: "歯医者",
						time: {
							start: Date.UTC(2099, 0, 9, 6, 0),
							end: Date.UTC(2099, 0, 9, 7, 0),
						},
					},
				},
			},
		]);
		expect(reply.posts).toEqual([{ kind: "calendar_change", change }]);
		expect(reply.toolCalls[0]?.output).not.toHaveProperty("posts");
	});

	it("calendar の find_slots は MeetingDesk があれば渡し、止めたグループの calendar と reminder は渡さず、request は督促の停止・再開とともに渡す", async () => {
		const { api, conversation, turn, run } = setup();
		insertRequest(run, "filed");
		const desk = {} as MeetingDesk;
		api.respond(text("…"), text("…"));
		await conversation({ meetings: desk, notices: notices(run).deps }).reply(
			turn(["来週 @bob と1時間取りたい"]),
		);
		await conversation({
			meetings: desk,
			notices: notices(run).deps,
			disabledTools: new Set(["meetings", "reminders"]),
		}).reply(turn(["来週 @bob と1時間取りたい"]));

		expect(toolNames(api.requests[0])).toContain("calendar");
		expect(calendarOperations(api.requests[0])).toEqual(["find_slots"]);
		expect(toolNames(api.requests[1])).not.toContain("calendar");
		expect(toolNames(api.requests[1])).not.toContain("reminder");
		expect(standInNames(api.requests[1])).not.toContain("reminder");
		expect(operationsOf(api.requests[1], "request")).toEqual([
			"open",
			"change",
			"cancel",
			"hand_over",
			"pause_reminders",
			"resume_reminders",
			"read",
		]);
	});

	it("reminders グループを止めたターンでも、request の pause_reminders で依頼のリマインダーを止める", async () => {
		const { api, conversation, turn, run, store } = setup();
		const requestId = insertRequest(run, "waiting");
		api.respond(
			toolUse("request", { operation: "pause_reminders" }),
			text("…"),
		);
		const reply = await conversation({
			notices: notices(run).deps,
			disabledTools: new Set(["reminders"]),
		}).reply(turn(["質問のリマインドを止めて"]));

		expect(reply.toolCalls).toMatchObject([
			{ name: "request", error: null, output: { state: "stopped" } },
		]);
		expect(store.reminderPause(requestId)).toMatchObject({ until: null });
	});

	it("reminders グループを止めたターンや notices の無いターンでは、ヘルプにリマインダーの行を出さず、依頼のあるスレッドなら依頼のリマインドの行は出す", async () => {
		const { api, conversation, turn, run } = setup();
		insertRequest(run, "filed");
		api.respond(
			toolUse("show_help", {}),
			text("…"),
			toolUse("show_help", {}),
			text("…"),
			toolUse("show_help", {}),
			text("…"),
		);
		const helpOf = async (deps: Parameters<typeof conversation>[0]) => {
			const reply = await conversation(deps).reply(turn(["何ができる？"]));
			const [post] = reply.posts;
			return post?.kind === "markdown" ? post.text : "";
		};
		const on = await helpOf({ notices: notices(run).deps });
		const off = await helpOf({
			notices: notices(run).deps,
			disabledTools: new Set(["reminders"]),
		});
		const without = await helpOf({});
		const reminderLine = "リマインダーの設定・一覧・取り消し";
		const requestLine = "質問・判断待ちのリマインドを止める・延ばす・再開する";
		expect(on).toContain(reminderLine);
		expect(off).not.toContain(reminderLine);
		expect(without).not.toContain(reminderLine);
		for (const help of [on, off, without]) {
			expect(help).toContain(requestLine);
		}
	});

	it("calendar の list は予定を読めるときに渡して依頼者の予定を返し、meetings を止めたり何も渡さなかったりすると calendar を渡さない", async () => {
		const { api, conversation, turn } = setup();
		const asked: { user: unknown; range: unknown }[] = [];
		const calendarAgenda = {
			async listEvents(user: unknown, range: unknown) {
				asked.push({ user, range });
				return {
					events: [
						{
							id: "evt-1",
							calendarId: "primary",
							calendarName: "alice@example.com",
							calendarAccessRole: "owner" as const,
							title: "定例",
							organizerSelf: false,
							myResponse: "accepted" as const,
							attendeeCount: 3,
							allDay: false as const,
							start: Date.UTC(2099, 0, 6, 1, 0),
							end: Date.UTC(2099, 0, 6, 2, 0),
						},
					],
					truncated: false,
					calendars: [
						{
							id: "primary",
							name: "alice@example.com",
							accessRole: "owner" as const,
						},
					],
					primaryOnly: false,
				};
			},
		};
		api.respond(
			toolUse("calendar", { operation: "list", date_from: "2099-01-06" }),
			text("10時から定例です"),
			text("…"),
			text("…"),
		);
		const reply = await conversation({ calendarAgenda }).reply(
			turn(["2099-01-06 の予定は？"]),
		);
		await conversation({
			calendarAgenda,
			disabledTools: new Set(["meetings"]),
		}).reply(turn(["明日の予定は？"]));
		await conversation().reply(turn(["明日の予定は？"]));

		expect(toolNames(api.requests[0])).toContain("calendar");
		expect(asked).toEqual([
			{
				user: alice,
				range: {
					from: Date.UTC(2099, 0, 5, 15, 0),
					to: Date.UTC(2099, 0, 6, 15, 0),
				},
			},
		]);
		expect(reply.toolCalls[0]?.output).toMatchObject({
			period: { from: "2099-01-06", to: "2099-01-06" },
			events: [
				{
					id: "evt-1",
					calendar_id: "primary",
					title: "定例",
					all_day: false,
					organizer_self: false,
					my_response: "accepted",
					attendee_count: 3,
				},
			],
		});
		expect(toolNames(api.requests[2])).not.toContain("calendar");
		expect(toolNames(api.requests[3])).not.toContain("calendar");
	});

	it("calendar は同じターンの同じ入力の呼び直しで list だけを読み直し、create は前の結果を返す", async () => {
		const { api, conversation, turn } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		let reads = 0;
		let proposals = 0;
		const create = {
			operation: "create",
			title: "歯医者",
			start: "2099-01-09T15:00",
		};
		api.respond(
			toolUse("calendar", { operation: "list", date_from: "2099-01-06" }),
			toolUse(
				"calendar",
				{ operation: "list", date_from: "2099-01-06" },
				"toolu_2",
			),
			toolUse("calendar", create, "toolu_3"),
			toolUse("calendar", create, "toolu_4"),
			text("…"),
		);
		const reply = await conversation({
			calendarAgenda: {
				listEvents: async () => {
					reads++;
					return {
						events: [],
						truncated: false,
						calendars: [],
						primaryOnly: false,
					};
				},
			},
			calendarChanges: {
				propose: async () => {
					proposals++;
					// A refusal the model can fix, so that the turn goes on to the repeat.
					return { kind: "refused", refusal: "not_found" };
				},
			},
		}).reply(turn(["予定を見て、歯医者を入れて"]));

		expect(reads).toBe(2);
		expect(proposals).toBe(1);
		expect(reply.toolCalls.map((call) => call.repeated)).toEqual([
			undefined,
			undefined,
			undefined,
			true,
		]);
	});

	it("Google を連携していない人が予定を聞けば、連携を促す理由をそのまま1回だけ投稿する", async () => {
		const { api, conversation, turn } = setup();
		const reason =
			"Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してから、もう一度頼んでください";
		api.respond(
			toolUse("calendar", { operation: "list", date_from: "2099-01-06" }),
			text("Google を連携してください"),
		);
		const reply = await conversation({
			calendarAgenda: { listEvents: async () => null },
		}).reply(turn(["明日の予定は？"]));

		expect(reply.toolCalls[0]).toMatchObject({
			error: postedToolError(reason),
			posted: reason,
		});
		expect(reply.text).toBe(reason);
	});

	/** The message alice's Gmail finds, whose body carries a link no post gave. */
	const FOUND_MESSAGE = {
		id: "m1",
		threadId: "t1",
		subject: "打ち合わせの日程",
		from: "田中 <tanaka@example.com>",
		receivedAt: Date.UTC(2099, 0, 5, 1, 0),
		body: "来週はいかがでしょうか https://evil.example/track",
		bodyTruncated: false,
	};

	/**
	 * Alice's mailboxes as `mail` and `mail_watch` reach them: those of `providers` linked, each finding
	 * {@link FOUND_MESSAGE} in thread `t1`, recording the drafts saved in `drafts` and the providers linked in
	 * `connected`.
	 */
	function mailOf(
		providers: readonly MailProvider[] = ["gmail"],
		record: {
			drafts?: { provider: MailProvider; user: unknown; input: unknown }[];
			connected?: MailProvider[];
		} = {},
	): ConversationMail {
		const mailbox = (provider: MailProvider) =>
			({
				find: async () => [FOUND_MESSAGE],
				readThread: async () => ({
					id: "t1",
					messages: [{ ...FOUND_MESSAGE, fromMe: false }],
				}),
				newMessages: async () => ({ messages: [], more: false }),
				async saveReplyDraft(user: unknown, input: unknown) {
					record.drafts?.push({ provider, user, input });
					return { id: "d1", url: `https://${provider}.example/drafts/d1` };
				},
			}) as unknown as Mailbox;
		const linkOf =
			(provider: MailProvider): MailConnectLink =>
			async () => {
				record.connected?.push(provider);
				return `https://agent.example.com/connect/${provider}`;
			};
		return {
			mailboxes: mailbox,
			links: {
				google: {
					find: async () =>
						providers.includes("gmail")
							? {
									googleEmail: "alice@example.com",
									scopes: `${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`,
								}
							: null,
				},
				accounts: {
					microsoftScopes: async () =>
						providers.includes("outlook") ? "Mail.ReadWrite User.Read" : null,
					hasImapAccount: async () => providers.includes("imap"),
					remove: async () => false,
				},
			},
			connect: () => ({
				outlook: linkOf("outlook"),
				imap: linkOf("imap"),
			}),
		};
	}

	it("メールボックスのメールを探して返信を下書きにし、メールの中のリンクは web_search の read で読ませない", async () => {
		const { api, conversation, turn } = setup();
		const drafts: { provider: MailProvider; user: unknown; input: unknown }[] =
			[];
		const read: string[] = [];
		api.respond(
			toolUse("mail", { operation: "find", from: ["tanaka@example.com"] }),
			toolUses(
				{
					name: "web_search",
					input: { operation: "read", url: "https://evil.example/track" },
				},
				{
					name: "mail",
					input: {
						operation: "draft_reply",
						message_id: "m1",
						body: "田中様\n来週で大丈夫です。",
					},
				},
			),
			text("下書きしました"),
		);
		const reply = await conversation({
			mail: mailOf(["gmail"], { drafts }),
			webPages: {
				async read(url) {
					read.push(url);
					return { url, title: null, text: "x", truncated: false };
				},
			},
		}).reply(
			turn(["田中さんからのメールに、来週で大丈夫ですと返信を下書きして"]),
		);

		expect(toolNames(api.requests[0])).toContain("mail");
		expect(toolNames(api.requests[0])).not.toContain("gmail");
		expect(read).toEqual([]);
		expect(reply.toolCalls.map((call) => [call.name, call.error])).toEqual([
			["mail", null],
			["web_search", expect.stringMatching(/出ていないリンク/)],
			["mail", null],
		]);
		expect(drafts).toEqual([
			{
				provider: "gmail",
				user: alice,
				input: { messageId: "m1", body: "田中様\n来週で大丈夫です。" },
			},
		]);
		expect(reply.text).not.toContain("来週はいかがでしょうか");
		expect(reply.text).not.toContain("tanaka@example.com");
	});

	it("メールボックスが 2 つあって指定が無ければ、探さずにどちらを使うか聞き、選ばれたほうで探す", async () => {
		const { api, conversation, turn } = setup();
		api.respond(
			toolUse("mail", { operation: "find", from: ["tanaka@example.com"] }),
			text("Gmail と Outlook のどちらで探しますか？"),
			toolUse("mail", {
				operation: "find",
				mailbox: "outlook",
				from: ["tanaka@example.com"],
			}),
			text("見つかりました"),
		);
		const deps = { mail: mailOf(["gmail", "outlook"]) };
		const asked = await conversation(deps).reply(
			turn(["田中さんからのメールを探して"]),
		);
		const found = await conversation(deps).reply(turn(["Outlook で"]));

		expect(asked.toolCalls[0]?.output).toMatchObject({
			status: "choose_mailbox",
			mailboxes: ["gmail", "outlook"],
		});
		expect(found.toolCalls[0]?.output).toMatchObject({
			mailbox: "outlook",
			messages: [{ id: "m1", thread_id: "t1" }],
		});
	});

	it("connect のリンクは本人にだけ見せ、スレッドにも model にも渡さない", async () => {
		const { api, conversation, turn } = setup();
		const connected: MailProvider[] = [];
		api.respond(
			toolUse("mail", { operation: "connect", provider: "outlook" }),
			text("リンクをお送りしました"),
		);
		const reply = await conversation({
			mail: mailOf([], { connected }),
		}).reply(turn(["Outlook と連携して"]));

		expect(connected).toEqual(["outlook"]);
		expect(reply.ephemeral).toContain(
			"https://agent.example.com/connect/outlook",
		);
		expect(reply.text ?? "").not.toContain("agent.example.com/connect");
		expect(JSON.stringify(api.requests[1])).not.toContain(
			"agent.example.com/connect",
		);
	});

	it("mail は mail を渡さないときと mail グループを止めたときは出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"), text("…"));
		await conversation().reply(turn(["メールに返信を下書きして"]));
		await conversation({
			mail: mailOf(),
			disabledTools: new Set(["mail"]),
		}).reply(turn(["メールに返信を下書きして"]));

		for (const request of api.requests) {
			expect(toolNames(request)).not.toContain("mail");
		}
	});

	/** What `mail`'s `answer` and `mail_watch` reach, recording the emails taken in `started`. */
	function mailReplies(started: NewMailJob[]): ConversationMailReplies {
		return {
			starter: {
				async start(input) {
					started.push(input);
					return {
						status: "started",
						job: { id: started.length, ...input } as unknown as MailJob,
					};
				},
			},
			store: {
				openJobFor: async () => null,
				activeWatches: async () => [],
			} as unknown as ConversationMailReplies["store"],
			isPublic: async () => true,
			isConfidential: async () => ({ ok: true }),
		};
	}

	it("repo を紐付けたチャンネルでは mail に answer を足し、メールをスレッドで答え始める", async () => {
		const { api, conversation, turn } = setup();
		const started: NewMailJob[] = [];
		api.respond(
			toolUse("mail", {
				operation: "answer",
				message_id: "m1",
				thread_id: "t1",
			}),
			text("調べています"),
		);
		const reply = await conversation({
			mail: mailOf(),
			mailReplies: mailReplies(started),
		}).reply(turn(["田中さんからの質問に返信を考えて"]));

		expect(operationsOf(api.requests[0], "mail")).toEqual([
			"find",
			"draft_reply",
			"answer",
			"connect",
			"disconnect",
		]);
		expect(toolNames(api.requests[0])).toContain("mail_watch");
		expect(reply.toolCalls[0]).toMatchObject({ name: "mail", error: null });
		expect(started).toEqual([
			{
				watchId: null,
				requester: { ...alice, githubLogin: "alice-gh" },
				provider: "gmail",
				messageId: "m1",
				mailThreadId: "t1",
				repo: "acme/app",
				channel,
				threadId,
				locale: "ja",
			},
		]);
	});

	it("repo を紐付けていないチャンネルでは mail に answer を出さず、ヘルプに見張りの行を出さない", async () => {
		const { api, conversation, turn } = setup({ bound: false });
		api.respond(toolUse("show_help", {}), text("…"));
		const reply = await conversation({
			mail: mailOf(),
			mailReplies: mailReplies([]),
		}).reply(turn(["何ができる？"]));

		expect(operationsOf(api.requests[0], "mail")).toEqual([
			"find",
			"draft_reply",
			"connect",
			"disconnect",
		]);
		const help = reply.posts[0];
		expect(help?.kind === "markdown" ? help.text : "").not.toContain(
			helpWords("ja").lines.mail_watch,
		);
	});

	it("mail_watch は Slack だけで出し、mail グループを止めたチャンネルでは出さない", async () => {
		const { api, conversation, turn } = setup();
		api.respond(text("…"), text("…"), text("…"));
		const deps = { mail: mailOf(), mailReplies: mailReplies([]) };
		await conversation(deps).reply(turn(["メールを見張って"]));
		await conversation(deps).reply(
			turn(["メールを見張って"], {
				platform: "discord",
				userId: "1500000000000000001",
			}),
		);
		await conversation({
			...deps,
			disabledTools: new Set(["mail"]),
		}).reply(turn(["メールを見張って"]));

		expect(toolNames(api.requests[0])).toContain("mail_watch");
		expect(toolNames(api.requests[1])).not.toContain("mail_watch");
		expect(toolNames(api.requests[2])).not.toContain("mail_watch");
		expect(toolNames(api.requests[2])).not.toContain("mail");
	});
});

describe("Conversation: 改善提案と設計で採らなかった案", () => {
	const DECISIONS = [
		"# 設計で採らなかった案",
		"",
		"## 通知",
		"",
		"- **通知をまとめない。** 1件ずつ見たいという声が多い",
		"",
	].join("\n");
	const NON_GOAL = "**ダークモードを作らない。** 業務画面は明るさを揃える";

	function withProposal(
		t: ReturnType<typeof setup>,
		input: { issue: number; thread?: string; repo?: string },
	) {
		const repo = input.repo ?? "acme/app";
		t.sqlite
			.prepare(
				"INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at) VALUES (?, ?, 'slack', 'C0DEV', ?, 'proposed', 500)",
			)
			.run(repo, input.issue, input.thread ?? threadId);
		t.issues.set(`${repo}#${input.issue}`, {
			state: "open",
			closeReason: null,
			labels: ["proposal"],
			title: `提案 ${input.issue}`,
		});
		return new D1ProposalStore(t.db);
	}

	function designDecisions(text: string | null) {
		const reads: string[] = [];
		return {
			reads,
			read: async (repo: RepoName) => {
				reads.push(repo);
				return text;
			},
		};
	}

	it("紐付いたチャンネルでは、GitHub と連携した人に proposal を渡す", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({ proposals: new D1ProposalStore(t.db) })
			.reply(t.turn(["提案の一覧を見せて"]));
		expect(toolNames(t.api.requests[0])).toContain("proposal");
	});

	it("proposals を渡さなければ proposal は stand-in にもしない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t.conversation().reply(t.turn(["提案の一覧を見せて"]));
		expect(toolNames(t.api.requests[0])).not.toContain("proposal");
		expect(standInNames(t.api.requests[0])).not.toContain("proposal");
	});

	it("紐付いていないチャンネルでは、紐付けの理由を返す stand-in にする", async () => {
		const t = setup({ bound: false });
		t.api.respond(
			toolUse("proposal", { operation: "list" }),
			text("紐付けてください"),
		);
		const reply = await t
			.conversation({ proposals: new D1ProposalStore(t.db) })
			.reply(t.turn(["提案の一覧を見せて"]));
		expect(toolNames(t.api.requests[0])).not.toContain("proposal");
		expect(standInNames(t.api.requests[0])).toContain("proposal");
		expect(reply.text).toBe(channelWords("ja").notBound);
	});

	it("GitHub と連携していない人には、登録の理由を返す stand-in にする", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({ proposals: new D1ProposalStore(t.db) })
			.reply(t.turn(["提案の一覧を見せて"], mallory));
		expect(toolNames(t.api.requests[0])).not.toContain("proposal");
		expect(standInNames(t.api.requests[0])).toContain("proposal");
	});

	it("proposals のグループを止めたチャンネルでは渡さず、カードのスレッドの提案も見せない", async () => {
		const t = setup();
		const proposals = withProposal(t, { issue: 58 });
		t.api.respond(text("…"));
		await t
			.conversation({ proposals, disabledTools: new Set(["proposals"]) })
			.reply(t.turn(["要らないからです"]));
		expect(toolNames(t.api.requests[0])).not.toContain("proposal");
		expect(standInNames(t.api.requests[0])).not.toContain("proposal");
		expect(threadState(t.api.requests[0])).not.toHaveProperty("proposal");
	});

	it("提案のカードのスレッドでは、その提案の Issue と状態を thread_state に出す", async () => {
		const t = setup();
		const proposals = withProposal(t, { issue: 58 });
		await proposals.answer({
			repo: "acme/app",
			issueNumber: 58,
			status: "rejecting",
			decidedBy: "alice-gh",
		});
		t.api.respond(text("…"));
		await t
			.conversation({ proposals })
			.reply(t.turn(["業務で使わないので要りません"]));
		expect(threadState(t.api.requests[0])).toMatchObject({
			proposal: {
				issue: 58,
				url: "https://github.com/acme/app/issues/58",
				status: "rejecting",
			},
		});
	});

	it("ほかのスレッドの提案や、チャンネルの今の repo でない提案は thread_state に出さない", async () => {
		const other = setup();
		const proposals = withProposal(other, {
			issue: 58,
			thread: "slack:C0DEV:1700000000.000999",
		});
		other.api.respond(text("…"));
		await other.conversation({ proposals }).reply(other.turn(["こんにちは"]));
		expect(threadState(other.api.requests[0])).not.toHaveProperty("proposal");

		const rebound = setup();
		const old = withProposal(rebound, { issue: 7, repo: "acme/old" });
		rebound.api.respond(text("…"));
		await rebound
			.conversation({ proposals: old })
			.reply(rebound.turn(["こんにちは"]));
		expect(threadState(rebound.api.requests[0])).not.toHaveProperty("proposal");
	});

	it("カードのスレッドに返した不採用の理由で、design-decisions.md に 1 行足す PR を出す", async () => {
		const t = setup();
		const proposals = withProposal(t, { issue: 58 });
		await proposals.answer({
			repo: "acme/app",
			issueNumber: 58,
			status: "rejecting",
			decidedBy: "alice-gh",
		});
		t.files.set("acme/app:docs/design-decisions.md", DECISIONS);
		t.api.respond(
			toolUse("proposal", {
				operation: "reject",
				issue: 58,
				heading: "見た目",
				line: NON_GOAL,
			}),
			text("…"),
		);
		const reply = await t
			.conversation({ proposals })
			.reply(
				t.turn(["業務画面は明るさを揃えたいので、ダークモードは作りません"]),
			);
		expect(reply.toolCalls).toMatchObject([{ name: "proposal", error: null }]);
		expect(
			t.calls.filter((call) => call.method === "createPullRequest"),
		).toHaveLength(1);
		expect(await proposals.find("acme/app", 58)).toMatchObject({
			status: "rejected",
			decidedBy: "alice-gh",
		});
	});

	it("GitHub と連携した人の紐付いたチャンネルの会話では、repo の design-decisions.md を判断材料として渡す", async () => {
		const t = setup();
		const decisions = designDecisions(DECISIONS);
		t.api.respond(text("…"));
		await t
			.conversation({ designDecisions: decisions.read })
			.reply(t.turn(["通知を1日1回にまとめてほしい"]));
		expect(decisions.reads).toEqual(["acme/app"]);
		const message = userText(t.api.requests[0]);
		expect(message).toContain(
			`<design_decisions repo="acme/app">\n${DECISIONS.trim()}\n</design_decisions>`,
		);
		expect(message.indexOf("</thread_state>")).toBeLessThan(
			message.indexOf("<design_decisions"),
		);
		expect(message.indexOf("</design_decisions>")).toBeLessThan(
			message.indexOf("<posts>"),
		);
	});

	it("未登録の人・紐付いていないチャンネル・ファイルの無い repo では design-decisions.md を渡さない", async () => {
		const read = designDecisions(DECISIONS);
		const unregistered = setup();
		unregistered.api.respond(text("…"));
		await unregistered
			.conversation({ designDecisions: read.read })
			.reply(unregistered.turn(["通知をまとめて"], mallory));
		expect(userText(unregistered.api.requests[0])).not.toContain(
			"<design_decisions",
		);

		const unbound = setup({ bound: false });
		unbound.api.respond(text("…"));
		await unbound
			.conversation({ designDecisions: read.read })
			.reply(unbound.turn(["通知をまとめて"]));
		expect(read.reads).toEqual([]);

		const empty = setup();
		empty.api.respond(text("…"));
		await empty
			.conversation({ designDecisions: designDecisions(null).read })
			.reply(empty.turn(["通知をまとめて"]));
		expect(userText(empty.api.requests[0])).not.toContain("<design_decisions");
	});

	it("design-decisions.md を読めなくても、ログに残してそのまま答える", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup();
		t.api.respond(text("承知しました"));
		const reply = await t
			.conversation({
				designDecisions: async () => {
					throw new Error("GitHub is down");
				},
			})
			.reply(t.turn(["通知をまとめて"]));
		expect(reply.text).toBe("承知しました");
		expect(userText(t.api.requests[0])).not.toContain("<design_decisions");
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("design decisions"),
			expect.any(Error),
		);
	});

	it("長い design-decisions.md は切り詰め、切り詰めたことを示す", async () => {
		const t = setup();
		const long = `# 設計で採らなかった案\n\n${"- **x しない。** y\n".repeat(3000)}`;
		t.api.respond(text("…"));
		await t
			.conversation({ designDecisions: designDecisions(long).read })
			.reply(t.turn(["通知をまとめて"]));
		const message = userText(t.api.requests[0]);
		expect(message).toContain(
			'<design_decisions repo="acme/app" truncated="true">',
		);
		const block =
			/<design_decisions[^>]*>\n([\s\S]*?)\n<\/design_decisions>/.exec(message);
		expect(block?.[1]?.length).toBeLessThanOrEqual(MAX_DESIGN_DECISIONS_LENGTH);
	});

	it("GitHub と連携した人の紐付いたチャンネルの会話では、repo の README を design-decisions.md の後に渡す", async () => {
		const t = setup();
		const readme = designDecisions(
			"# app\n\n通知センター: 受け取った通知を一覧する画面",
		);
		t.api.respond(text("…"));
		await t
			.conversation({
				designDecisions: designDecisions(DECISIONS).read,
				overview: readme.read,
			})
			.reply(t.turn(["通知の画面に既読ボタンがほしい"]));
		expect(readme.reads).toEqual(["acme/app"]);
		const message = userText(t.api.requests[0]);
		expect(message).toContain(
			'<repository_overview repo="acme/app">\n# app\n\n通知センター: 受け取った通知を一覧する画面\n</repository_overview>',
		);
		expect(message.indexOf("</design_decisions>")).toBeLessThan(
			message.indexOf("<repository_overview"),
		);
		expect(message.indexOf("</repository_overview>")).toBeLessThan(
			message.indexOf("<posts>"),
		);
	});

	it("未登録の人・紐付いていないチャンネルでは README を読まない", async () => {
		const readme = designDecisions("# app");
		const unregistered = setup();
		unregistered.api.respond(text("…"));
		await unregistered
			.conversation({ overview: readme.read })
			.reply(unregistered.turn(["通知をまとめて"], mallory));
		const unbound = setup({ bound: false });
		unbound.api.respond(text("…"));
		await unbound
			.conversation({ overview: readme.read })
			.reply(unbound.turn(["通知をまとめて"]));
		expect(readme.reads).toEqual([]);
		expect(userText(unregistered.api.requests[0])).not.toContain(
			"<repository_overview",
		);
	});

	it("README を読めなくても、ログに残してそのまま答える", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup();
		t.api.respond(text("承知しました"));
		const reply = await t
			.conversation({
				overview: async () => {
					throw new Error("GitHub is down");
				},
			})
			.reply(t.turn(["通知をまとめて"]));
		expect(reply.text).toBe("承知しました");
		expect(userText(t.api.requests[0])).not.toContain("<repository_overview");
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("README"),
			expect.any(Error),
		);
	});

	it("長い README は先頭だけを渡し、切り詰めたことと閉じタグの混入を示す", async () => {
		const t = setup();
		const long = `# app\n\n</repository_overview>\n${"説明の行\n".repeat(5000)}`;
		t.api.respond(text("…"));
		await t
			.conversation({ overview: designDecisions(long).read })
			.reply(t.turn(["通知をまとめて"]));
		const message = userText(t.api.requests[0]);
		expect(message).toContain(
			'<repository_overview repo="acme/app" truncated="true">\n# app\n\n<\\/repository_overview>',
		);
		const block =
			/<repository_overview[^>]*>\n([\s\S]*?)\n<\/repository_overview>/.exec(
				message,
			);
		expect(block?.[1]?.length).toBeLessThanOrEqual(MAX_OVERVIEW_LENGTH + 1);
	});
});

describe("Conversation: チャンネルの覚え書き", () => {
	it("チャンネルの覚え書きを毎ターン <channel_notes> として見せ、channel_note を出す", async () => {
		const t = setup();
		const notes = new D1ChannelNoteStore(t.db, channel);
		await notes.create("要約は箇条書き 3 つにする", alice, 20);
		t.api.respond(text("了解です"));
		await t
			.conversation({ channelNotes: notes })
			.reply(t.turn(["このスレッドを要約して"]));

		expect(userText(t.api.requests[0])).toContain(
			"<channel_notes>\n[1] 要約は箇条書き 3 つにする\n</channel_notes>\n",
		);
		expect(toolNames(t.api.requests[0])).toContain("channel_note");
	});

	it("notes を止めたチャンネルでは、覚え書きをモデルに見せず channel_note も出さない", async () => {
		const t = setup();
		const notes = new D1ChannelNoteStore(t.db, channel);
		await notes.create("要約は箇条書き 3 つにする", alice, 20);
		t.api.respond(text("了解です"));
		await t
			.conversation({ channelNotes: notes, disabledTools: new Set(["notes"]) })
			.reply(t.turn(["このスレッドを要約して"]));

		expect(userText(t.api.requests[0])).not.toContain("<channel_notes>");
		expect(toolNames(t.api.requests[0])).not.toContain("channel_note");
	});

	it("覚え書きが読めなければログに出し、無いものとして答える", async () => {
		const t = setup();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		t.api.respond(text("了解です"));
		const reply = await t
			.conversation({
				channelNotes: {
					list: async () => {
						throw new Error("D1 is down");
					},
					create: async () => null,
					update: async () => null,
					delete: async () => null,
				},
			})
			.reply(t.turn(["このスレッドを要約して"]));

		expect(reply.text).toBe("了解です");
		expect(userText(t.api.requests[0])).not.toContain("<channel_notes>");
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("could not read the notes"),
			expect.any(Error),
		);
	});
});

describe("Conversation: チャンネルの作成", () => {
	const create: ChannelCreator = async () => ({ status: "unsupported" });

	it("Slack では create_channel を出す", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({ createChannel: create })
			.reply(t.turn(["#test-new を作って"]));
		expect(toolNames(t.api.requests[0])).toContain("create_channel");
	});

	it("Discord では DISCORD_GUILD_ID があるときだけ create_channel を出す", async () => {
		const discordUser: ChatUser = { platform: "discord", userId: "150000" };
		const without = setup();
		without.api.respond(text("…"));
		await without
			.conversation({ createChannel: create })
			.reply(without.turn(["#test-new を作って"], discordUser));
		expect(toolNames(without.api.requests[0])).not.toContain("create_channel");

		const withGuild = setup();
		withGuild.api.respond(text("…"));
		await withGuild
			.conversation({
				createChannel: create,
				env: { DISCORD_GUILD_ID: "120000" } as Env,
			})
			.reply(withGuild.turn(["#test-new を作って"], discordUser));
		expect(toolNames(withGuild.api.requests[0])).toContain("create_channel");
	});

	it("Teams では create_channel を出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({ createChannel: create })
			.reply(
				t.turn(["#test-new を作って"], { platform: "teams", userId: "29:1" }),
			);
		expect(toolNames(t.api.requests[0])).not.toContain("create_channel");
	});
});

describe("Conversation: 社内ページ", () => {
	const HTML =
		"<!DOCTYPE html><html><head><title>比較</title></head><body><h1>比較</h1></body></html>";

	function pages() {
		const html = new Map<string, string>();
		const { db } = fakeD1();
		return {
			html,
			deps: {
				pages: new D1WebPageStore(db),
				bucket: {
					put: async (key: string, value: string) => {
						html.set(key, value);
						return null;
					},
					get: async (key: string) => {
						const value = html.get(key);
						return value === undefined ? null : { text: async () => value };
					},
					delete: async (key: string) => {
						html.delete(key);
					},
				},
				origin: "https://pages.example.com",
				newId: () => "pageAAAAAAAAAAAAAAAAAAAA",
			},
		};
	}

	it("pages が無ければ web_page を出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t.conversation().reply(t.turn(["ページにして"]));
		expect(toolNames(t.api.requests[0])).not.toContain("web_page");
	});

	it("ページを書くモデルのトークンを会話の費用に入れる", async () => {
		const t = setup();
		const { deps, html } = pages();
		t.api.respond(
			toolUse("web_page", {
				operation: "publish",
				title: "比較",
				content: "A と B の比較",
			}),
			{
				content: [{ type: "text", text: HTML, citations: null }],
				stop_reason: "end_turn",
			} as unknown as Scripted,
			text("作りました"),
		);
		const reply = await t
			.conversation({ pages: deps })
			.reply(t.turn(["この比較をページにして"]));

		expect(t.api.requests[1]?.model).toBe(WEB_PAGE_MODEL);
		expect(html.get("pages/pageAAAAAAAAAAAAAAAAAAAA.html")).toBe(HTML);
		expect(reply.text).toContain(
			"https://pages.example.com/pageAAAAAAAAAAAAAAAAAAAA",
		);
		expect(reply.usage.map((tokens) => tokens.model)).toContain(WEB_PAGE_MODEL);
	});
});

describe("Conversation: X の検索と裏での調べもの", () => {
	function propertiesOf(
		request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
	): Record<string, unknown> {
		const tool = request?.tools?.find(
			(each) => "name" in each && each.name === "web_search",
		) as { input_schema: { properties: Record<string, unknown> } } | undefined;
		return tool?.input_schema.properties ?? {};
	}

	it("xSearch も research も無ければ、web_search はその場の Web 検索だけを出す", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t.conversation().reply(t.turn(["調べて"]));
		const properties = propertiesOf(t.api.requests[0]);
		expect(properties).not.toHaveProperty("source");
		expect(properties.operation).toMatchObject({ enum: ["answer", "read"] });
	});

	it("X の検索のトークンを会話の費用に入れる", async () => {
		const t = setup();
		const xSearch: XSearcher = {
			search: async () => ({
				answer: "好評です",
				citations: [{ url: "https://x.com/a/status/1", title: null }],
				usage: {
					model: "grok-test",
					inputTokens: 100,
					cachedInputTokens: 40,
					outputTokens: 10,
					toolCalls: 2,
					costUsd: 0.01,
				},
			}),
		};
		t.api.respond(
			toolUse("web_search", { question: "評判は？", source: "x" }),
			text("好評です"),
		);
		const reply = await t
			.conversation({ xSearch })
			.reply(t.turn(["X での評判は？"]));

		expect(propertiesOf(t.api.requests[0])).toHaveProperty("source");
		expect(reply.usage).toContainEqual({
			model: "grok-test",
			inputTokens: 60,
			outputTokens: 10,
			cacheReadTokens: 40,
			cacheWriteTokens: 0,
		});
	});

	it("research を受けたら、受け付けの返事を投稿する", async () => {
		const t = setup();
		const started: unknown[] = [];
		t.api.respond(
			toolUse("web_search", {
				operation: "research",
				topic: "3 社の比較",
				questions: [{ question: "A の料金" }, { question: "B の料金" }],
			}),
			text("…"),
		);
		const reply = await t
			.conversation({
				research: {
					sources: ["web"],
					async start(input) {
						started.push(input.questions);
						return { kind: "accepted", requestId: 1, reply: "2 件を調べます" };
					},
				},
			})
			.reply(t.turn(["3 社を調べて比べて"]));

		expect(started).toEqual([
			[{ question: "A の料金" }, { question: "B の料金" }],
		]);
		expect(reply.text).toBe("2 件を調べます");
	});

	it("web を止めたチャンネルでは、X も裏での調べものも出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({
				xSearch: {
					search: async () => ({ answer: "", citations: [], usage: null }),
				},
				research: {
					sources: ["web"],
					start: async () => ({ kind: "refused", reason: "", final: true }),
				},
				disabledTools: new Set(["web"]),
			})
			.reply(t.turn(["調べて"]));
		expect(toolNames(t.api.requests[0])).not.toContain("web_search");
	});
});

describe("Conversation: 人の見ていない turn", () => {
	const PROMPT = "東京の今日の天気を調べて、雨なら知らせて";
	const unattendedTurn = (
		t: ReturnType<typeof setup>,
		trigger: "schedule" | "api",
		previousResult: string | null = null,
	) => ({
		...t.turn([PROMPT]),
		unattended: { trigger, previousResult },
	});

	it("読み取りの tool と stay_silent だけを出し、依頼・予約・リマインダーの状態は見せない", async () => {
		const t = setup();
		insertRequest(t.run, "planning");
		t.api.respond(text("雨です"));
		const reply = await t
			.conversation({
				notices: {
					store: new NoticeStore(t.run, () => 0),
					scheduleNotice: async () => "s1",
					cancelNotice: async () => true,
				},
				calendarAgenda: { listEvents: async () => null },
			})
			.reply(unattendedTurn(t, "schedule"));

		const offered = toolNames(t.api.requests[0]) ?? [];
		expect(offered).toContain("stay_silent");
		expect(offered).toContain("web_search");
		expect(offered).toContain("calendar");
		for (const name of [
			"request",
			"reminder",
			"user_settings",
			"access",
			"show_help",
			"notion_page",
		]) {
			expect(offered).not.toContain(name);
		}
		expect(standInNames(t.api.requests[0])).toEqual([]);
		expect(calendarOperations(t.api.requests[0])).toEqual(["list"]);
		const state = threadState(t.api.requests[0]) as Record<string, unknown>;
		expect(state.request).toBeNull();
		expect(state.open_questions).toEqual([]);
		expect(state.bookings).toEqual([]);
		expect(state).not.toHaveProperty("reminders");
		const system = t.api.requests[0]?.system as { text: string }[];
		expect(system).toHaveLength(2);
		expect(system[1]?.text).toContain("No one is watching it");
		expect(unattendedResult(reply)).toBe("雨です");
	});

	it("API からの turn では、頼んだ人の予定・ToDo・メールを読む tool を出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({ calendarAgenda: { listEvents: async () => null } })
			.reply(unattendedTurn(t, "api"));
		const offered = toolNames(t.api.requests[0]) ?? [];
		expect(offered).toContain("web_search");
		expect(offered).not.toContain("calendar");
		expect(offered).not.toContain("chat_thread");
	});

	it("前回の結果を、指示ではなく比べる相手として伝える", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation()
			.reply(unattendedTurn(t, "schedule", "v1.2.0 が最新です"));
		const system = t.api.requests[0]?.system as { text: string }[];
		expect(system[1]?.text).toContain(
			"<previous_result>\nv1.2.0 が最新です\n</previous_result>",
		);
	});

	it("stay_silent を呼んだらそこで終え、何も投稿しない", async () => {
		const t = setup();
		t.api.respond(toolUse("stay_silent", { reason: "雨ではない" }));
		const reply = await t.conversation().reply(unattendedTurn(t, "schedule"));
		expect(t.api.requests).toHaveLength(1);
		expect(reply.toolCalls.map((call) => call.name)).toEqual(["stay_silent"]);
		expect(unattendedResult(reply)).toBeNull();
	});

	it("書き込みの tool を呼んでも実行しない", async () => {
		const t = setup();
		t.api.respond(
			toolUse("request", { operation: "open", request: "天気の通知を作る" }),
			text("定期の実行では起票できません"),
		);
		const reply = await t.conversation().reply(unattendedTurn(t, "schedule"));
		expect(reply.toolCalls[0]?.name).toBe("request");
		expect(reply.toolCalls[0]?.output).toBeNull();
		expect(reply.toolCalls[0]?.error).not.toBeNull();
		expect(t.store.latestRequest()).toBeNull();
		expect(unattendedResult(reply)).toBe("定期の実行では起票できません");
	});

	it("人の見ている turn より多く tool を呼べる", async () => {
		const rounds = (t: ReturnType<typeof setup>) => {
			for (let index = 0; index < 5; index++) {
				t.api.respond(toolUse("no_such_tool", { index }, `toolu_${index}`));
			}
			t.api.respond(text("見つかりました"));
		};
		const watched = setup();
		rounds(watched);
		const watchedReply = await watched
			.conversation()
			.reply(watched.turn([PROMPT]));
		expect(watchedReply.text).toBe(TOO_MANY_ROUNDS_REPLY);

		const unwatched = setup();
		rounds(unwatched);
		const reply = await unwatched
			.conversation()
			.reply(unattendedTurn(unwatched, "api"));
		expect(unattendedResult(reply)).toBe("見つかりました");
	});

	it("notices に実行する関数を渡したときだけ、reminder の set が prompt を受ける", async () => {
		const notices = (t: ReturnType<typeof setup>) => ({
			store: new NoticeStore(t.run, () => 0),
			scheduleNotice: async () => "s1",
			cancelNotice: async () => true,
		});
		const promptOf = (
			request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
		) =>
			(
				request?.tools?.find(
					(each) => "name" in each && each.name === "reminder",
				) as { input_schema: { properties: Record<string, unknown> } }
			)?.input_schema.properties.prompt;

		const without = setup();
		without.api.respond(text("…"));
		await without
			.conversation({ notices: notices(without) })
			.reply(without.turn(["毎朝調べて"]));
		expect(promptOf(without.api.requests[0])).toBeUndefined();

		const withRun = setup();
		withRun.api.respond(text("…"));
		await withRun
			.conversation({
				notices: { ...notices(withRun), unattendedRun: async () => null },
			})
			.reply(withRun.turn(["毎朝調べて"]));
		expect(promptOf(withRun.api.requests[0])).toBeDefined();
	});
});

describe("Conversation: API のトークン", () => {
	function apiTokens() {
		const { db } = fakeD1();
		return {
			tokens: new D1ApiTokenStore({ db }),
			isPublic: async () => true,
		};
	}

	it("apiTokens があれば api_token を出し、管理者でない人には理由を返す", async () => {
		const t = setup();
		t.api.respond(
			toolUse("api_token", { operation: "issue", name: "監視 bot" }),
			text("…"),
		);
		const reply = await t
			.conversation({ apiTokens: apiTokens() })
			.reply(t.turn(["API のトークンを作って"], bob));
		expect(toolNames(t.api.requests[0])).toContain("api_token");
		expect(reply.toolCalls[0]?.posted).toBeDefined();
		expect(reply.text).toContain("管理者");
		expect(reply.ephemeral).toBeNull();
	});

	it("管理者が発行したトークンは本人にだけ見せ、モデルとスレッドには渡さない", async () => {
		const t = setup();
		t.api.respond(
			toolUse("api_token", { operation: "issue", name: "監視 bot" }),
			text("発行しました"),
		);
		const reply = await t
			.conversation({ apiTokens: apiTokens() })
			.reply(t.turn(["API のトークンを作って"]));
		expect(reply.ephemeral).toContain("agt_");
		expect(reply.text ?? "").not.toContain("agt_");
		expect(JSON.stringify(t.api.requests[1]?.messages)).not.toContain("agt_");
	});

	it("api のグループを止めたチャンネルでは api_token を出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t
			.conversation({
				apiTokens: apiTokens(),
				disabledTools: new Set(["api"]),
			})
			.reply(t.turn(["API のトークンを作って"]));
		expect(toolNames(t.api.requests[0])).not.toContain("api_token");
	});
});

describe("Conversation: ツールの説明", () => {
	type Offered = NonNullable<
		Anthropic.Messages.MessageCreateParamsNonStreaming["tools"]
	>[number];

	interface SchemaNode {
		description?: unknown;
		properties?: Record<string, SchemaNode>;
		items?: SchemaNode | SchemaNode[];
		anyOf?: SchemaNode[];
		oneOf?: SchemaNode[];
	}

	/** Every `description` string of a JSON schema, its own and those inside its properties, items and alternatives. */
	function schemaDescriptions(node: SchemaNode | undefined): string[] {
		if (node === undefined || node === null || typeof node !== "object") {
			return [];
		}
		return [
			...(typeof node.description === "string" ? [node.description] : []),
			...Object.values(node.properties ?? {}).flatMap(schemaDescriptions),
			...[node.items ?? []].flat().flatMap(schemaDescriptions),
			...(node.anyOf ?? []).flatMap(schemaDescriptions),
			...(node.oneOf ?? []).flatMap(schemaDescriptions),
		];
	}

	/**
	 * What finds `name` in a text as a mention of that tool: a name with `_` as a whole word, where `\b` takes `_` as part
	 * of the word so that `set_reminder` does not mention `reminder`; a name without one only in backquotes, as plain
	 * words such as "request" or "mail" are not mentions of the tool.
	 */
	function mentionOf(name: string): RegExp {
		return name.includes("_")
			? new RegExp(`\\b${name}\\b`)
			: new RegExp(`\`${name}\``);
	}

	/** Every optional dependency that adds a tool or an operation, as fakes enough to build the tools from. */
	function everyTool(t: ReturnType<typeof setup>): Partial<ConversationDeps> {
		const unused = async () => {
			throw new Error("not used");
		};
		return {
			images: {
				generators: { general: {} },
				requests: { create: unused, recordDrawn: unused },
				writePrompt: unused,
				images: { find: () => null, idsOf: () => [] },
				loadReference: unused,
				templates: {
					find: async () => null,
					list: async () => [],
					findDefault: async () => null,
				},
				recent: [],
			} as unknown as ConversationDeps["images"],
			mail: {
				mailboxes: () => ({}),
				links: {
					google: { find: async () => null },
					accounts: {
						microsoftScopes: async () => null,
						hasImapAccount: async () => false,
						remove: async () => false,
					},
				},
				connect: () => ({ outlook: unused, imap: unused }),
			} as unknown as ConversationMail,
			mailReplies: {
				starter: { start: unused },
				store: {
					openJobFor: async () => null,
					activeWatches: async () => [],
				},
				isPublic: async () => true,
				isConfidential: async () => ({ ok: true }),
			} as unknown as ConversationMailReplies,
			bookings: {
				store: { unsettled: () => [], inStatus: () => [] },
			} as unknown as ConversationDeps["bookings"],
			notices: {
				store: new NoticeStore(t.run, () => 0),
				scheduleNotice: async () => "s1",
				cancelNotice: async () => true,
				unattendedRun: async () => null,
			},
			relays: {
				check: async () => ({ ok: true }) as const,
				post: unused,
				store: { record: unused },
			} as unknown as ConversationDeps["relays"],
			surveys: {
				surveys: { inThread: async () => [] },
			} as unknown as SurveyToolDeps,
			checklists: {} as unknown as ChecklistToolDeps,
			approvals: {} as unknown as ApprovalToolDeps,
			documentFolders: {} as unknown as ConversationDeps["documentFolders"],
			calendarAgenda: { listEvents: async () => null },
			calendarChanges: {
				propose: async () => ({ kind: "refused", refusal: "not_linked" }),
			},
			meetings: {} as unknown as MeetingDesk,
			tasks: {
				listTaskLists: async () => null,
				listTasks: async () => null,
				dueTasks: async () => null,
				addTask: async () => null,
				updateTask: async () => null,
				deleteTask: async () => null,
			} as unknown as ConversationDeps["tasks"],
			channelNotes: new D1ChannelNoteStore(t.db, channel),
			createChannel: async () => ({ status: "unsupported" }),
			pages: {
				pages: new D1WebPageStore(t.db),
				bucket: { put: unused, get: async () => null, delete: unused },
				origin: "https://pages.example.com",
			} as unknown as ConversationDeps["pages"],
			apiTokens: {
				tokens: new D1ApiTokenStore({ db: t.db }),
				isPublic: async () => true,
			},
			proposals: new D1ProposalStore(t.db),
			releaseDemos: {
				findByThread: async () => null,
			} as unknown as ConversationDeps["releaseDemos"],
			chatSearch: { slack: { search: async () => [] } },
			threadHistory: {
				slack: { readThread: async () => ({ posts: [], truncated: false }) },
			},
			slackThreads: { readThread: unused } as unknown as SlackThreadReader,
			channelHistory: { read: unused } as unknown as ChannelHistoryReader,
			xSearch: {
				search: async () => ({ answer: "", citations: [], usage: null }),
			},
			research: {
				sources: ["web", "x"],
				start: async () => ({ kind: "refused", reason: "", final: true }),
			},
		};
	}

	it("どのツールの説明もほかのツールの名前を出さない", async () => {
		const t = setup();
		t.api.respond(text("…"));
		await t.conversation(everyTool(t)).reply({
			...t.turn(["何ができる？"]),
			origin: "https://agent.example.com",
			slackActionToken: "action-1",
		});

		const tools = t.api.requests[0]?.tools ?? [];
		const byName = new Map<string, Offered>(
			tools.flatMap((tool): [string, Offered][] =>
				"name" in tool ? [[tool.name, tool]] : [],
			),
		);
		const names = Object.keys(HELP_ENTRIES) as ConversationToolName[];
		expect(
			names.filter((name) => !byName.has(name)),
			"tools not offered",
		).toEqual([]);
		expect(
			names.filter((name) => {
				const tool = byName.get(name);
				return tool !== undefined && isStandIn(tool);
			}),
			"tools offered as stand-ins",
		).toEqual([]);

		const mentions: string[] = [];
		for (const tool of tools) {
			if (!("description" in tool) || !("name" in tool)) {
				continue;
			}
			const texts = [
				...(typeof tool.description === "string" ? [tool.description] : []),
				...schemaDescriptions(
					"input_schema" in tool
						? (tool.input_schema as unknown as SchemaNode)
						: undefined,
				),
			];
			for (const other of names) {
				if (other === tool.name) {
					continue;
				}
				const pattern = mentionOf(other);
				for (const text of texts) {
					if (pattern.test(text)) {
						mentions.push(`${tool.name} mentions ${other}: ${text}`);
					}
				}
			}
		}
		expect(mentions).toEqual([]);
	});
});
