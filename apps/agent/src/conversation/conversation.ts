import Anthropic from "@anthropic-ai/sdk";
import { type ChatChannel, repoForChannel } from "../channels/resolver";
import {
	type AnswerDecision,
	answerDecisionTool,
} from "../decisions/answer-decision-tool";
import type { GoogleFileWriter, NotionPageWriter } from "../documents/types";
import { GitHubError } from "../github/errors";
import {
	type AnswerQuestion,
	answerQuestionTool,
} from "../questions/answer-question-tool";
import type { ThreadStore } from "../questions/store";
import type { ReferenceLedger, ReferenceReader } from "../references/types";
import { ToolRegistry } from "../tools";
import type {
	ChannelResolver,
	ChatUser,
	ConversationTool,
	DecisionRecord,
	Env,
	GitHubOperations,
	ModelId,
	ToolContext,
	UserRegistry,
} from "../types";
import { checkRegistered } from "../users/access";
import { toolErrorMessage } from "./errors";
import {
	type ChannelAccess,
	SYSTEM_PROMPT,
	turnMessage,
	type UserAccess,
} from "./prompt";
import type { ThreadDirectory } from "./thread-directory";
import { connectGoogleTool } from "./tools/connect-google";
import {
	createGoogleDocTool,
	createGoogleSheetTool,
	createGoogleSlidesTool,
} from "./tools/create-google-file";
import { createNotionPageTool } from "./tools/create-notion-page";
import { fetchReferenceTool } from "./tools/fetch-reference";
import { linkChannelTool } from "./tools/link-channel";
import { proposePlanTool } from "./tools/propose-plan";
import { registerUserTool } from "./tools/register-user";

/**
 * The one Messages API call the conversation makes. `anthropicMessages` gives the real one; tests pass a fake
 * that returns scripted responses.
 */
export interface MessagesClient {
	create(
		params: Anthropic.Messages.MessageCreateParamsNonStreaming,
	): Promise<Anthropic.Messages.Message>;
}

/** Returns a {@link MessagesClient} over the Anthropic API with `ANTHROPIC_API_KEY`. */
export function anthropicMessages(apiKey: string): MessagesClient {
	const client = new Anthropic({ apiKey });
	return { create: (params) => client.messages.create(params) };
}

/** The names of the tools the conversation offers. */
export type ConversationToolName =
	| "propose_plan"
	| "fetch_reference"
	| "answer_question"
	| "answer_decision"
	| "register_user"
	| "link_channel"
	| "connect_google"
	| "create_notion_page"
	| "create_google_doc"
	| "create_google_sheet"
	| "create_google_slides";

/** Posted when the model refuses to answer. */
export const REFUSED_REPLY = "答えられませんでした";

/** Posted when the Messages API cannot be called (it is down, rate limited, or the key is wrong). */
export const MODEL_UNAVAILABLE_REPLY =
	"会話のモデルを呼び出せませんでした。しばらくしてからやり直してください";

/** Posted when the model keeps calling tools past {@link MAX_ROUNDS}. */
export const TOO_MANY_ROUNDS_REPLY =
	"やり取りが長くなりすぎたため、途中で止めました。もう一度お願いします";

// Each turn needs one round to call the tools and one to reply; the rest leaves room for a retry after an error.
const MAX_ROUNDS = 4;
// The create_* tools take a whole document's content as their input, which 1024 tokens cut off.
const MAX_TOKENS = 8192;

/** One turn of the thread: consecutive posts by one user, answered together. */
export interface ConversationTurn {
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The thread's permalink, written into a parent issue. */
	threadUrl: string;
	/** The channel the thread is in. */
	channel: ChatChannel;
	/** The author of the posts. */
	user: ChatUser;
	/** The posts' text, oldest first, with the mention of the agent removed. */
	posts: readonly string[];
	/**
	 * The Worker's public origin (`https://agent.example.com`), where the Google linking routes are; the origin
	 * the chat platform's request came to. Without it `connect_google` is not offered.
	 */
	origin?: string;
}

/** A tool the model called during a turn, for logs and tests. */
export interface ToolCallRecord {
	name: string;
	input: unknown;
	/**
	 * What the tool returned, without its `ephemeral` (see {@link ConversationReply.ephemeral}); `null` if it
	 * failed.
	 */
	output: unknown;
	/** What the model was told about the failure; `null` if it succeeded. */
	error: string | null;
}

/** The outcome of a turn. */
export interface ConversationReply {
	/** The text to post to the thread; `null` if the model had nothing to say. */
	text: string | null;
	/**
	 * Text to show to the author of the posts alone (e.g. the link of `connect_google`), or `null`. It is what
	 * the turn's tools returned as `ephemeral`, joined, and is never given to the model nor posted to the thread.
	 */
	ephemeral: string | null;
	toolCalls: ToolCallRecord[];
}

/** What {@link Conversation} works with. */
export interface ConversationDeps {
	env: Env;
	messages: MessagesClient;
	users: UserRegistry;
	channels: ChannelResolver;
	github: GitHubOperations;
	/** The thread's SQLite: the request and its questions, and where `propose_plan` opens a request. */
	store: ThreadStore;
	/** Records a free-form answer on the thread's waiting request (`QuestionDesk.answerWaiting`). */
	answer: AnswerQuestion;
	/**
	 * The thread's `needs_decision` asks: `open` lists those not answered yet, and `answer` records an answer in
	 * words and resumes the worker (`DecisionDesk.open` and `DecisionDesk.answer`).
	 */
	decisions: {
		open(): DecisionRecord[];
		answer: AnswerDecision;
	};
	directory: ThreadDirectory;
	/**
	 * Reads materials from links with the caller's permissions, and registers them on parent issues for the
	 * planner (`propose_plan`'s `reference_urls` and `fetch_reference`).
	 */
	references: { reader: ReferenceReader; ledger: ReferenceLedger };
	/**
	 * Creates documents from what the posts say: Notion pages with the integration's token
	 * (`create_notion_page`), and Google Docs, Sheets and Slides files in the caller's own Drive
	 * (`create_google_doc`, `create_google_sheet` and `create_google_slides`).
	 */
	documents: { notion: NotionPageWriter; google: GoogleFileWriter };
	/** The model of the conversation; defaults to Haiku 5.5. */
	defaultModel?: ModelId;
	/** The model of the reply after each tool's result, for tools whose reply needs another model. */
	toolModels?: Partial<Record<ConversationToolName, ModelId>>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * The conversation model of a thread: reads a turn's posts with the thread's state and replies, calling the
 * tools that file a request, record an answer, register a user, bind the channel, link a Google account, or
 * create a Notion page or a Google Docs, Sheets or Slides file.
 *
 * Who may do what is decided before the model runs, by offering only the allowed tools: an unregistered user
 * gets none, `propose_plan` needs the channel to be bound, `fetch_reference` a request with a parent issue
 * that is being planned or waits for answers, `answer_question` needs the request to be waiting for answers
 * and `answer_decision` an open decision, and `connect_google` a turn that knows the Worker's origin. The model
 * is then told the reason to give. The document tools (`create_notion_page` and `create_google_*`) are offered
 * to every registered user; what a call still lacks (a Notion parent shared with the integration, a linked
 * Google account with `drive.file`) comes back as the tool's error. What a tool returns as `ephemeral` is kept
 * from the model and returned apart
 * ({@link ConversationReply.ephemeral}).
 * Build one per turn inside the thread's Agent: the store is that Agent's SQLite, read and written synchronously.
 */
export class Conversation {
	readonly #deps: ConversationDeps;

	constructor(deps: ConversationDeps) {
		this.#deps = deps;
	}

	/**
	 * Answers one turn. Post `text` to the thread when it is not `null`, and show `ephemeral` to the author of
	 * the posts alone when it is not `null`.
	 *
	 * A refusal by the model, a failure of the Messages API, and a model that does not stop calling tools are
	 * all turned into a fixed reply rather than thrown, so the thread always hears back.
	 *
	 * @throws If the registration or the thread's state cannot be read (D1 or SQLite failing).
	 */
	async reply(turn: ConversationTurn): Promise<ConversationReply> {
		const posts = turn.posts.filter((post) => post.trim() !== "");
		if (posts.length === 0) {
			return { text: null, ephemeral: null, toolCalls: [] };
		}
		const deps = this.#deps;
		const registered = await checkRegistered(deps.users, turn.user);
		const user: UserAccess = registered.ok
			? { registered: true, githubLogin: registered.user.githubLogin }
			: { registered: false, reason: registered.reason };
		const bound = repoForChannel(deps.channels, turn.channel);
		const channel: ChannelAccess = bound.ok
			? { repo: bound.repo }
			: { repo: null, reason: bound.reason };
		const request = deps.store.latestRequest();
		const questions = request === null ? [] : deps.store.list(request.id);
		const decisions = deps.decisions.open();

		const registry = new ToolRegistry(deps.defaultModel);
		const offer = <Input, Output>(tool: ConversationTool<Input, Output>) => {
			const model = deps.toolModels?.[tool.name as ConversationToolName];
			registry.register(model === undefined ? tool : { ...tool, model });
		};
		if (registered.ok) {
			if (bound.ok) {
				offer(
					proposePlanTool({
						store: deps.store,
						github: deps.github,
						users: deps.users,
						directory: deps.directory,
						reader: deps.references.reader,
						ledger: deps.references.ledger,
						repo: bound.repo,
						threadId: turn.threadId,
						threadUrl: turn.threadUrl,
						posts,
					}),
				);
			}
			if (
				request !== null &&
				request.issueNumber !== null &&
				(request.status === "planning" || request.status === "waiting")
			) {
				offer(
					fetchReferenceTool({
						reader: deps.references.reader,
						ledger: deps.references.ledger,
						users: deps.users,
						issue: { repo: request.repo, issueNumber: request.issueNumber },
					}),
				);
			}
			if (request?.status === "waiting" && questions.length > 0) {
				offer(answerQuestionTool(deps.answer));
			}
			if (decisions.length > 0) {
				offer(answerDecisionTool((input) => deps.decisions.answer(input)));
			}
			offer(registerUserTool({ users: deps.users }));
			offer(
				linkChannelTool({
					github: deps.github,
					users: deps.users,
					channel: turn.channel,
					now: deps.now,
				}),
			);
			if (turn.origin !== undefined) {
				offer(connectGoogleTool({ users: deps.users, origin: turn.origin }));
			}
			offer(
				createNotionPageTool({
					writer: deps.documents.notion,
					users: deps.users,
				}),
			);
			const google = { writer: deps.documents.google, users: deps.users };
			offer(createGoogleDocTool(google));
			offer(createGoogleSheetTool(google));
			offer(createGoogleSlidesTool(google));
		}

		const context: ToolContext = {
			env: deps.env,
			threadId: turn.threadId,
			user: turn.user,
		};
		const tools = registry.definitions();
		const messages: Anthropic.Messages.MessageParam[] = [
			{
				role: "user",
				content: turnMessage({
					user,
					channel,
					request,
					questions,
					decisions,
					posts,
				}),
			},
		];
		const toolCalls: ToolCallRecord[] = [];
		const ephemerals: string[] = [];
		const done = (text: string | null): ConversationReply => ({
			text,
			ephemeral: ephemerals.length === 0 ? null : ephemerals.join("\n\n"),
			toolCalls,
		});
		let model = registry.defaultModel;
		for (let round = 0; round < MAX_ROUNDS; round++) {
			let response: Anthropic.Messages.Message;
			try {
				response = await deps.messages.create({
					model,
					max_tokens: MAX_TOKENS,
					system: SYSTEM_PROMPT,
					messages,
					...(tools.length > 0 ? { tools } : {}),
				});
			} catch (error) {
				console.error("the Messages API call failed", error);
				return done(replyAfterTools(MODEL_UNAVAILABLE_REPLY, toolCalls));
			}
			if (response.stop_reason === "refusal") {
				return done(REFUSED_REPLY);
			}
			const uses = response.content.filter(
				(block): block is Anthropic.Messages.ToolUseBlock =>
					block.type === "tool_use",
			);
			if (response.stop_reason !== "tool_use" || uses.length === 0) {
				return done(replyText(response));
			}
			messages.push({ role: "assistant", content: response.content });
			const results: Anthropic.Messages.ToolResultBlockParam[] = [];
			for (const use of uses) {
				const { call, ephemeral } = await callTool(registry, use, context);
				toolCalls.push(call);
				if (ephemeral !== null) {
					ephemerals.push(ephemeral);
				}
				results.push({
					type: "tool_result",
					tool_use_id: use.id,
					content: call.error ?? JSON.stringify(call.output),
					...(call.error === null ? {} : { is_error: true }),
				});
			}
			messages.push({ role: "user", content: results });
			model = registry.modelAfter(
				uses
					.map((use) => use.name)
					.filter((name) => registry.get(name) !== undefined),
			);
		}
		return done(replyAfterTools(TOO_MANY_ROUNDS_REPLY, toolCalls));
	}
}

/**
 * Runs the tool `use` calls, and splits a string `ephemeral` off its output: what is shown to the caller alone
 * must not reach the model, which writes to the thread.
 */
async function callTool(
	registry: ToolRegistry,
	use: Anthropic.Messages.ToolUseBlock,
	context: ToolContext,
): Promise<{ call: ToolCallRecord; ephemeral: string | null }> {
	const tool = registry.get(use.name);
	if (tool === undefined) {
		return {
			call: {
				name: use.name,
				input: use.input,
				output: null,
				error: `${use.name} はこのターンでは使えません`,
			},
			ephemeral: null,
		};
	}
	try {
		const { output, ephemeral } = splitEphemeral(
			await tool.run(use.input, context),
		);
		return {
			call: { name: use.name, input: use.input, output, error: null },
			ephemeral,
		};
	} catch (error) {
		const { message, expected } = toolErrorMessage(error);
		if (!expected) {
			console.error(`tool ${use.name} failed`, error);
		} else if (error instanceof GitHubError) {
			console.warn(`tool ${use.name}: ${error.message}`);
		}
		return {
			call: { name: use.name, input: use.input, output: null, error: message },
			ephemeral: null,
		};
	}
}

function splitEphemeral(output: unknown): {
	output: unknown;
	ephemeral: string | null;
} {
	if (
		typeof output !== "object" ||
		output === null ||
		!("ephemeral" in output)
	) {
		return { output, ephemeral: null };
	}
	const { ephemeral, ...rest } = output as { ephemeral: unknown };
	return {
		output: rest,
		ephemeral:
			typeof ephemeral === "string" && ephemeral.trim() !== ""
				? ephemeral
				: null,
	};
}

/**
 * Builds the reply for a turn that stopped after tools had already run: the text of each successful tool's
 * `reply` (e.g. the parent issue's link), or a note that the operations were done, so the thread is never told
 * to redo what took effect. A call whose output carries a non-null `error` (e.g. answer_question recorded the
 * answer but could not restart the planner) is not counted as done; its reason is put in the reply instead.
 * Returns `fallback` when no tool succeeded or partly failed, and leads with it when none fully succeeded.
 */
function replyAfterTools(
	fallback: string,
	toolCalls: ToolCallRecord[],
): string {
	const ran = toolCalls.filter((call) => call.error === null);
	const partialError = (call: ToolCallRecord): string | null => {
		const output = call.output as { error?: unknown } | null;
		return typeof output?.error === "string" && output.error !== ""
			? output.error
			: null;
	};
	const done = ran.filter((call) => partialError(call) === null);
	const failed = ran.filter((call) => partialError(call) !== null);
	if (ran.length === 0) {
		return fallback;
	}
	const replies = done.flatMap((call) => {
		const output = call.output as { reply?: unknown } | null;
		return typeof output?.reply === "string" ? [output.reply] : [];
	});
	const notes =
		done.length === 0
			? [fallback]
			: [
					`${done.map((call) => call.name).join("、")} は実行済みです。返答の生成だけ失敗しました。同じ依頼をやり直す必要はありません`,
				];
	const failures = failed.map(
		(call) => `${call.name} は途中で失敗しました: ${partialError(call)}`,
	);
	return [...replies, ...notes, ...failures].join("\n");
}

function replyText(response: Anthropic.Messages.Message): string | null {
	const text = response.content
		.filter(
			(block): block is Anthropic.Messages.TextBlock => block.type === "text",
		)
		.map((block) => block.text)
		.join("")
		.trim();
	return text === "" ? null : text;
}
