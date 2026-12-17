import type { ChatChannel } from "../../channels/resolver";
import type { ConnectRequester } from "../../google/connect-links";
import { googleConnectUrl } from "../../google/link";
import type { Locale } from "../../i18n/locale";
import { imapConnectUrl } from "../../imap/link";
import {
	MAX_CRITERIA_ADDRESSES,
	MAX_CRITERIA_TEXT_LENGTH,
	type MailCriteriaProblem,
	mailCriteriaOf,
} from "../../mail-replies/criteria";
import { MailboxError } from "../../mail-replies/errors";
import {
	chooseMailbox,
	isRemovableMailProvider,
	type MailAccounts,
	type MailboxChoice,
	type MailboxLinks,
	mailboxLinkProblem,
} from "../../mail-replies/mailboxes";
import type { MailReplyStore } from "../../mail-replies/store";
import {
	isMailProvider,
	MAIL_PROVIDERS,
	type Mailbox,
	type MailCriteria,
	type MailProvider,
	type MailReplyStarter,
	type MailRequester,
} from "../../mail-replies/types";
import { microsoftMailConnectUrl } from "../../microsoft/mail-link";
import type {
	ChatUser,
	ConversationTool,
	Env,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { mailWords } from "./mail-messages";
import { jstMinute } from "./search-messages";

/** The longest `text` `mail` `find` takes, in characters. */
export const MAX_TEXT_LENGTH = 500;

/** The most days back `mail` `find` looks. */
export const MAX_DAYS = 3650;

/** The longest reply `mail` `draft_reply` saves, in characters. */
export const MAX_REPLY_LENGTH = 10000;

/**
 * What `mail` does: search a mailbox, save a reply to a found email as a draft, have the agent work out the reply to a
 * found email itself, or link or unlink a mailbox.
 */
export type MailOperation =
	| "find"
	| "draft_reply"
	| "answer"
	| "connect"
	| "disconnect";

const OPERATIONS: readonly MailOperation[] = [
	"find",
	"draft_reply",
	"connect",
	"disconnect",
];

const OPERATIONS_WITH_ANSWER: readonly MailOperation[] = [
	"find",
	"draft_reply",
	"answer",
	"connect",
	"disconnect",
];

/**
 * The input of `mail`, as the model sends it. Which fields are read depends on `operation`: `find` reads `from`, `to`,
 * `subject`, `text` and `days`; `draft_reply` reads `message_id` and `body`; `answer` reads `message_id` and
 * `thread_id`; these three also read `mailbox`. `connect` and `disconnect` read `provider`.
 */
export interface MailInput {
	operation: MailOperation;
	/** For `find`, `draft_reply` and `answer`: the mailbox used, when the person has several. */
	mailbox?: string;
	/** For `find`: senders' addresses or domains. */
	from?: string[];
	/** For `find`: recipients' addresses or domains. */
	to?: string[];
	/** For `find`: words the subject contains. */
	subject?: string;
	/** For `find`: words the email contains, in its subject or body. */
	text?: string;
	/** For `find`: how many days back it looks. */
	days?: number;
	/** For `draft_reply` and `answer`: the `id` of an email `find` returned. */
	message_id?: string;
	/** For `answer`: the `thread_id` of that email. */
	thread_id?: string;
	/** For `draft_reply`. */
	body?: string;
	/** For `connect` and `disconnect`. */
	provider?: string;
}

/** One message found, as the model sees it. */
export interface ShownMailMessage {
	/** For `draft_reply` and `answer`. */
	id: string;
	/** For `answer`. */
	thread_id: string;
	subject: string;
	from: string;
	/** When the mailbox received it, in JST (`YYYY-MM-DD HH:mm`). */
	date: string;
	/** The text of the body, for the model to write a reply from; never posted to the thread. */
	body: string;
	body_truncated: boolean;
}

/** What `mail` returns to the model on `find`. */
export interface FindMailOutput {
	/** The lines to post to the thread: the subjects alone. */
	reply: string;
	/** The mailbox searched. */
	mailbox: MailProvider;
	/** Newest first. */
	messages: ShownMailMessage[];
}

/** What `mail` returns to the model on `draft_reply`. */
export interface DraftMailReplyOutput {
	/** The lines to post to the thread: where the draft is, and its link. */
	reply: string;
	mailbox: MailProvider;
	url: string;
}

/** What `mail` returns to the model on `answer`. */
export interface AnswerMailOutput {
	/** The line to post to the thread: that the reply is being worked out, or already was. */
	reply: string;
	mailbox: MailProvider;
	/** `started` when it was begun now, `in_progress` when it already was. */
	status: "started" | "in_progress";
}

/**
 * What `mail` returns to the model instead of using a mailbox, when it cannot tell which: `choose_mailbox` when the
 * person has several and named none, `no_mailbox` when they have none, `not_linked` when the one they named is not
 * linked.
 */
export interface MailboxChoiceOutput {
	/** The line to post to the thread: the question, or how to link one. */
	reply: string;
	status: "choose_mailbox" | "no_mailbox" | "not_linked";
	/** The mailboxes the person can use. */
	mailboxes: MailProvider[];
}

/** What `mail` returns to the model on `connect`. */
export interface ConnectMailOutput {
	/**
	 * The sentence with the link, to show to the caller alone: whoever opens the link links their own mailbox to the
	 * caller, so it must not reach the thread, nor the model that writes to it.
	 */
	ephemeral: string;
	/** The line to post to the thread. */
	reply: string;
}

/** What `mail` returns to the model on `disconnect`. */
export interface DisconnectMailOutput {
	/** The line to post to the thread. */
	reply: string;
	/** `removed` when a link was removed now, `not_linked` when there was none, `manual` for Gmail. */
	status: "removed" | "not_linked" | "manual";
}

/** What `mail` returns to the model, by operation. */
export type MailOutput =
	| FindMailOutput
	| DraftMailReplyOutput
	| AnswerMailOutput
	| MailboxChoiceOutput
	| ConnectMailOutput
	| DisconnectMailOutput;

/**
 * Makes the link with which `user` links a mailbox of one provider, written in `locale`; `null` when the deployment
 * cannot link one of it.
 */
export type MailConnectLink = (
	user: ConnectRequester,
	locale: Locale,
) => Promise<string | null>;

/**
 * Returns the links of `mail` `connect` over the Worker's secrets, on `origin` (the Worker's public origin the turn came
 * through): the start of Google's OAuth (`googleConnectUrl`), of Microsoft's (`microsoftMailConnectUrl`), and the IMAP
 * form (`imapConnectUrl`). Each is `null` when its secrets are not set, and all are without an origin.
 */
export function mailConnectLinks(
	env: Env,
	origin: string | null,
): Record<MailProvider, MailConnectLink> {
	const on =
		(
			make: (
				env: Env,
				origin: string,
				user: ConnectRequester,
				locale: Locale,
			) => Promise<string | null>,
		): MailConnectLink =>
		async (user, locale) =>
			origin === null ? null : make(env, origin, user, locale);
	return {
		gmail: on(googleConnectUrl),
		outlook: on(microsoftMailConnectUrl),
		imap: on(imapConnectUrl),
	};
}

/**
 * What `mail` `answer` needs: where the reply's progress is posted, the repo looked into, and what begins it. Given
 * only in a channel bound to a repo.
 */
export interface MailAnswerDeps {
	/** Takes the email and begins answering it. */
	starter: MailReplyStarter;
	/** Tells whether the email is already being answered. */
	jobs: Pick<MailReplyStore, "openJobFor">;
	/** The repo the channel is bound to, whose code the questions are asked of. */
	repo: RepoName;
	/** The thread's channel, where the progress is posted. */
	channel: ChatChannel;
}

/** What `mail` reaches. */
export interface MailToolDeps {
	/** The mailbox of each provider, which `find`, `draft_reply` and `answer` use. */
	mailboxes: (
		provider: MailProvider,
	) => Pick<Mailbox, "find" | "saveReplyDraft" | "readThread">;
	/** The person's links, to tell which mailboxes they can use, and to remove an Outlook or IMAP one. */
	links: MailboxLinks & { accounts: MailAccounts };
	/** Makes the link of `connect`, by provider: the Google link, the start of Microsoft's OAuth, the IMAP form. */
	connect: Record<MailProvider, MailConnectLink>;
	/** Tells who has a GitHub link, which `answer` and linking Outlook or IMAP need. */
	users: UserRegistry;
	/** Without it, the tool has no `answer` operation. */
	answer?: MailAnswerDeps;
}

/**
 * Builds the conversation tool `mail`, with which a person uses the mailboxes they linked (Gmail, Outlook, IMAP):
 *
 * - `find` searches by sender, recipient, subject, words and days, reading at most a few emails, newest first. It gives
 *   the model each email's sender and body to write a reply from, and the thread only the subjects, as it may be in a
 *   public channel.
 * - `draft_reply` saves a reply the model wrote as a draft in the email's thread. Nothing is sent: only where the
 *   draft is and its link are returned, so the reply's text does not reach the thread through the tool.
 * - `answer`, in a channel bound to a repo, has the agent work out the reply itself: it decides whether a reply is
 *   needed, looks into the repo's code when the email asks about the product, and saves the reply as a draft, posting
 *   its progress in the channel. It needs a GitHub link and a link of the mailbox that can read mail and save drafts.
 *   Asked again while the same email is under way, it says so instead of beginning again.
 * - `connect` returns the link with which the caller links a mailbox of `provider`, shown to them alone. Outlook and
 *   IMAP need a GitHub link, as the link is kept with the person's registration.
 * - `disconnect` removes the caller's Outlook or IMAP link. Gmail is read over the Google link, which other features
 *   use as well, so for it the way to remove the Google link is returned instead.
 *
 * `find`, `draft_reply` and `answer` use the mailbox `mailbox` names, else the only one the caller has. When they have
 * several and named none, or none at all, or named one they have not linked, the tool returns the question or how to
 * link one ({@link MailboxChoiceOutput}) without using any. It has no `readOnly`, as every operation returns a `reply`
 * to post.
 *
 * @throws {ToolError} From `run`, when the operation, the mailbox or the provider is not one it has, its input is
 *   missing or too long, the caller of `answer` or of linking Outlook or IMAP has no GitHub link (final), linking a
 *   provider is not set up (final), the mailbox's link cannot read mail or save drafts (final), or the mailbox refuses
 *   or fails (final, except for an email that is not found).
 * @feature mail
 */
export function mailTool(
	deps: MailToolDeps,
): ConversationTool<MailInput, MailOutput> {
	const answer = deps.answer;
	const operations = answer === undefined ? OPERATIONS : OPERATIONS_WITH_ANSWER;
	return {
		name: "mail",
		description: [
			"Use the mailboxes the user linked (Gmail, Outlook or IMAP): search them and save replies as drafts. Nothing is sent.",
			"find reads up to 10 matching emails, newest first.",
			"draft_reply saves a reply to one email as a draft in its thread, addressed to its sender; its `message_id` is the `id` that find returned.",
			...(answer === undefined
				? []
				: [
						"answer has the agent work out the reply to one email itself, looking into this channel's repository when the email asks about the product, and save it as a draft; use it when the user asks you to answer or reply to an email rather than giving the reply's text. Its `message_id` and `thread_id` are those that find returned.",
					]),
			"When the user has several mailboxes, give `mailbox`; without it, the tool returns a question to post, so ask the user which one and call again.",
			"connect returns a link with which the user links a mailbox (also when they ask to connect Gmail, Outlook or IMAP mail); disconnect unlinks one.",
			"The thread may be public: post only `reply` there (the subjects, or the draft's link), and never quote a sender, a body or the reply's text.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description: [
						"find: search the emails;",
						answer === undefined
							? "draft_reply: save a reply to one as a draft;"
							: "draft_reply: save a reply you wrote to one as a draft; answer: have the agent work out and draft the reply to one;",
						"connect: link a mailbox; disconnect: unlink one.",
					].join(" "),
				},
				mailbox: {
					type: "string",
					enum: [...MAIL_PROVIDERS],
					description: `For find, draft_reply${answer === undefined ? "" : ", answer"}: the mailbox to use, when the user has several. Use the same one find used.`,
				},
				from: {
					type: "array",
					items: { type: "string" },
					maxItems: MAX_CRITERIA_ADDRESSES,
					description:
						"For find: senders, each an address (`tanaka@example.com`) or a domain (`example.com`); any one matches.",
				},
				to: {
					type: "array",
					items: { type: "string" },
					maxItems: MAX_CRITERIA_ADDRESSES,
					description:
						"For find: recipients (To or Cc), each an address or a domain; any one matches.",
				},
				subject: {
					type: "string",
					maxLength: MAX_CRITERIA_TEXT_LENGTH,
					description: "For find: words the subject contains, e.g. `見積`.",
				},
				text: {
					type: "string",
					maxLength: MAX_TEXT_LENGTH,
					description:
						"For find: words the email contains in its subject or body, e.g. `invoice 2026-12`.",
				},
				days: {
					type: "integer",
					minimum: 1,
					maximum: MAX_DAYS,
					description:
						"For find: only emails received in this many days back from now.",
				},
				message_id: {
					type: "string",
					description:
						answer === undefined
							? "For draft_reply: the `id` of the email that find returned."
							: "For draft_reply and answer: the `id` of the email that find returned.",
				},
				...(answer === undefined
					? {}
					: {
							thread_id: {
								type: "string",
								description:
									"For answer: the `thread_id` of the email that find returned.",
							},
						}),
				body: {
					type: "string",
					description:
						"For draft_reply: the reply's plain text, with greeting and sign-off, without quoting the original.",
				},
				provider: {
					type: "string",
					enum: [...MAIL_PROVIDERS],
					description:
						"For connect and disconnect: gmail (Google Workspace or Gmail), outlook (Microsoft 365 or Outlook.com), or imap (any other mail).",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = mailWords(context.locale);
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					words.operationInvalid(
						operations,
						String(JSON.stringify(input.operation)),
					),
				);
			}
			if (operation === "connect") {
				return connect(deps, input, context);
			}
			if (operation === "disconnect") {
				return disconnect(deps, input, context);
			}
			// Checked before the mailbox is chosen, so that the model fixes its input before the person is asked anything.
			const checked = checkInput(operation, input, context.locale);
			// Whichever mailbox `answer` uses it needs a GitHub link, so a person without one is not first asked to pick or
			// link a mailbox.
			const requester =
				checked.operation === "answer"
					? await requesterOf(deps.users, context)
					: null;
			const chosen = await choose(deps.links, input, context);
			if ("status" in chosen) {
				return chosen;
			}
			const { provider } = chosen;
			switch (checked.operation) {
				case "find":
					return find(deps, provider, checked, context);
				case "draft_reply":
					return draftReply(deps, provider, checked, context);
				case "answer":
					if (answer === undefined || requester === null) {
						throw new Error("mail answer is not offered here");
					}
					return answerMessage(deps, answer, {
						provider,
						requester,
						input: checked,
						context,
					});
			}
		},
	};
}

/** The input of `find`, `draft_reply` or `answer`, read and checked. */
type CheckedInput =
	| {
			operation: "find";
			criteria: MailCriteria;
			text: string;
			days: number | null;
	  }
	| { operation: "draft_reply"; messageId: string; body: string }
	| { operation: "answer"; messageId: string; threadId: string };

function checkInput(
	operation: "find" | "draft_reply" | "answer",
	input: MailInput,
	locale: Locale,
): CheckedInput {
	const words = mailWords(locale);
	switch (operation) {
		case "find": {
			const criteria = criteriaOrThrow(input, locale);
			const text = typeof input.text === "string" ? input.text.trim() : "";
			if ([...text].length > MAX_TEXT_LENGTH) {
				throw new ToolError(words.textTooLong(MAX_TEXT_LENGTH));
			}
			const days = input.days ?? null;
			if (days !== null && !isDays(days)) {
				throw new ToolError(words.daysInvalid(MAX_DAYS));
			}
			if (Object.keys(criteria).length === 0 && text === "" && days === null) {
				throw new ToolError(words.emptySearch);
			}
			return { operation, criteria, text, days };
		}
		case "draft_reply": {
			const messageId = messageIdOrThrow(input, locale);
			const body = typeof input.body === "string" ? input.body : "";
			if (body.trim() === "") {
				throw new ToolError(words.emptyBody);
			}
			if (body.length > MAX_REPLY_LENGTH) {
				throw new ToolError(words.bodyTooLong(MAX_REPLY_LENGTH));
			}
			return { operation, messageId, body };
		}
		case "answer": {
			const messageId = messageIdOrThrow(input, locale);
			const threadId =
				typeof input.thread_id === "string" ? input.thread_id.trim() : "";
			if (threadId === "") {
				throw new ToolError(words.threadMissing);
			}
			return { operation, messageId, threadId };
		}
	}
}

function isDays(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= MAX_DAYS
	);
}

function criteriaOrThrow(input: MailInput, locale: Locale): MailCriteria {
	const read = mailCriteriaOf({
		from: input.from,
		to: input.to,
		subject: input.subject,
	});
	if ("problem" in read) {
		throw new ToolError(problemOf(read.problem, locale));
	}
	return read.criteria;
}

/** Returns the reason for the model to fix criteria `mailCriteriaOf` refused. */
function problemOf(problem: MailCriteriaProblem, locale: Locale): string {
	const words = mailWords(locale);
	switch (problem.kind) {
		case "address":
			return words.addressInvalid(JSON.stringify(problem.value));
		case "tooManyAddresses":
			return words.tooManyAddresses(problem.max);
		case "tooLong":
			return words.subjectTooLong(problem.max);
	}
}

function messageIdOrThrow(input: MailInput, locale: Locale): string {
	const messageId =
		typeof input.message_id === "string" ? input.message_id.trim() : "";
	if (messageId === "") {
		throw new ToolError(mailWords(locale).messageMissing);
	}
	return messageId;
}

/**
 * Chooses the mailbox of the caller (`chooseMailbox`), or returns what to post when it cannot be told.
 *
 * @throws {ToolError} When `mailbox` is not a provider.
 */
async function choose(
	links: MailboxLinks,
	input: MailInput,
	{ user, locale }: ToolContext,
): Promise<{ provider: MailProvider } | MailboxChoiceOutput> {
	const asked = askedMailbox(input.mailbox, locale);
	const choice = await chooseMailbox(links, user, asked);
	return choice.kind === "chosen"
		? { provider: choice.provider }
		: mailboxChoiceOutput(choice, locale);
}

/**
 * Reads the `mailbox` the model gave an operation, as `mail` and `mail_watch` take it: `null` when it gave none.
 *
 * @throws {ToolError} When it is not a provider, for the model to fix.
 */
export function askedMailbox(
	value: unknown,
	locale: Locale,
): MailProvider | null {
	return providerOrThrow(value, mailWords(locale).mailboxInvalid);
}

/**
 * Returns what `mail` and `mail_watch` post instead of using a mailbox, when `chooseMailbox` could not choose one: the
 * question of which to use, or how to link one.
 */
export function mailboxChoiceOutput(
	choice: Exclude<MailboxChoice, { kind: "chosen" }>,
	locale: Locale,
): MailboxChoiceOutput {
	const words = mailWords(locale);
	switch (choice.kind) {
		case "ask":
			return {
				reply: words.chooseMailbox(choice.available),
				status: "choose_mailbox",
				mailboxes: choice.available,
			};
		case "none":
			return { reply: words.noMailbox, status: "no_mailbox", mailboxes: [] };
		case "notLinked":
			return {
				reply: words.mailboxNotLinked(choice.provider, choice.available),
				status: "not_linked",
				mailboxes: choice.available,
			};
	}
}

/**
 * Reads `value` as a provider: `null` when it is absent.
 *
 * @throws {ToolError} With `invalid`'s reason when it is something else.
 */
function providerOrThrow(
	value: unknown,
	invalid: (value: string) => string,
): MailProvider | null {
	if (value === undefined || value === null || value === "") {
		return null;
	}
	const normalized =
		typeof value === "string" ? value.trim().toLowerCase() : value;
	if (!isMailProvider(normalized)) {
		throw new ToolError(invalid(String(JSON.stringify(value))));
	}
	return normalized;
}

async function find(
	deps: MailToolDeps,
	provider: MailProvider,
	input: Extract<CheckedInput, { operation: "find" }>,
	{ user, locale }: { user: ChatUser; locale: Locale },
): Promise<FindMailOutput> {
	const words = mailWords(locale);
	const found = await relay(
		provider,
		() =>
			deps.mailboxes(provider).find(user, {
				criteria: input.criteria,
				words: input.text,
				days: input.days,
			}),
		locale,
	);
	return {
		reply:
			found.length === 0
				? words.nothingFound
				: words.found(found.map((message) => message.subject)),
		mailbox: provider,
		messages: found.map((message) => ({
			id: message.id,
			thread_id: message.threadId,
			subject: message.subject,
			from: message.from,
			date: jstMinute(new Date(message.receivedAt).toISOString()),
			body: message.body,
			body_truncated: message.bodyTruncated,
		})),
	};
}

async function draftReply(
	deps: MailToolDeps,
	provider: MailProvider,
	input: Extract<CheckedInput, { operation: "draft_reply" }>,
	{ user, locale }: { user: ChatUser; locale: Locale },
): Promise<DraftMailReplyOutput> {
	const draft = await relay(
		provider,
		() =>
			deps.mailboxes(provider).saveReplyDraft(user, {
				messageId: input.messageId,
				body: input.body,
			}),
		locale,
	);
	return {
		reply: mailWords(locale).drafted(provider, draft.url),
		mailbox: provider,
		url: draft.url,
	};
}

/**
 * Returns the caller as the requester of a reply.
 *
 * @throws {ToolError} Final, when they have no GitHub link.
 */
async function requesterOf(
	users: UserRegistry,
	{ user, locale }: ToolContext,
): Promise<MailRequester> {
	const actor = await checkRegistered(users, user, locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
	return {
		platform: actor.user.platform,
		userId: actor.user.userId,
		githubLogin: actor.user.githubLogin,
	};
}

/** What `answer` is run with, once its input is checked and its mailbox chosen. */
interface AnswerCall {
	provider: MailProvider;
	requester: MailRequester;
	input: Extract<CheckedInput, { operation: "answer" }>;
	context: ToolContext;
}

async function answerMessage(
	deps: MailToolDeps,
	answer: MailAnswerDeps,
	call: AnswerCall,
): Promise<AnswerMailOutput> {
	const { provider, requester, input, context } = call;
	const { locale, user } = context;
	const words = mailWords(locale);
	const problem = await mailboxLinkProblem(deps.links, user, provider);
	if (problem !== null) {
		throw new ToolError(words.failure(provider, problem), { final: true });
	}
	const { messageId, threadId } = input;
	const running = await answer.jobs.openJobFor({
		requester,
		provider,
		messageId,
	});
	if (running !== null) {
		return {
			reply: words.alreadyAnswering,
			mailbox: provider,
			status: "in_progress",
		};
	}
	// The model gives the thread as find returned it; reading it makes sure the email is in it, in this mailbox.
	const thread = await relay(
		provider,
		() => deps.mailboxes(provider).readThread(user, threadId),
		locale,
	);
	if (!thread.messages.some((message) => message.id === messageId)) {
		throw new ToolError(words.failure(provider, "messageNotFound"));
	}
	const outcome = await answer.starter.start({
		watchId: null,
		requester,
		provider,
		messageId,
		mailThreadId: thread.id,
		repo: answer.repo,
		channel: answer.channel,
		threadId: context.threadId,
		locale,
	});
	return outcome.status === "started"
		? {
				reply: words.answering(provider, answer.repo),
				mailbox: provider,
				status: "started",
			}
		: {
				reply: words.alreadyAnswering,
				mailbox: provider,
				status: "in_progress",
			};
}

async function connect(
	deps: MailToolDeps,
	input: MailInput,
	context: ToolContext,
): Promise<ConnectMailOutput> {
	const { locale, user } = context;
	const words = mailWords(locale);
	const provider = providerOrThrow(input.provider, words.providerInvalid);
	if (provider === null) {
		throw new ToolError(words.providerInvalid("undefined"));
	}
	// Outlook's and IMAP's links are kept with the person's registration (user_links), which the Google link is not.
	if (provider !== "gmail") {
		const actor = await checkRegistered(deps.users, user, locale);
		if (!actor.ok) {
			throw new ToolError(actor.reason, { final: true });
		}
	}
	const url = await deps.connect[provider](
		{ ...user, name: context.userName },
		locale,
	);
	if (url === null) {
		throw new ToolError(words.connectNotConfigured(provider), { final: true });
	}
	return { ephemeral: words.connectLink(provider, url), reply: words.linkSent };
}

async function disconnect(
	deps: MailToolDeps,
	input: MailInput,
	{ user, locale }: ToolContext,
): Promise<DisconnectMailOutput> {
	const words = mailWords(locale);
	const provider = providerOrThrow(input.provider, words.providerInvalid);
	if (provider === null) {
		throw new ToolError(words.providerInvalid("undefined"));
	}
	if (!isRemovableMailProvider(provider)) {
		return { reply: words.disconnectGmail, status: "manual" };
	}
	return (await deps.links.accounts.remove(user, provider))
		? { reply: words.disconnected(provider), status: "removed" }
		: { reply: words.notConnected(provider), status: "not_linked" };
}

/** Runs `call`, turning a {@link MailboxError} into a {@link ToolError} with the reason for the thread. */
async function relay<T>(
	provider: MailProvider,
	call: () => Promise<T>,
	locale: Locale,
): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (!(error instanceof MailboxError)) {
			throw error;
		}
		if (error.kind === "failed" || error.kind === "unreachable") {
			console.error(`the ${provider} mailbox could not be used`, error);
		}
		// A message ID that is wrong or unknown is fixed by the model searching again and passing the right one.
		throw new ToolError(mailWords(locale).failure(provider, error.kind), {
			final: error.kind !== "messageNotFound",
		});
	}
}
