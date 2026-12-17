import type { PublicChannelCheck } from "../../api-tokens/checks";
import type { ChatChannel } from "../../channels/resolver";
import type { GmailLinks } from "../../google/gmail-drafts";
import type { Locale } from "../../i18n/locale";
import type { ConfidentialChannelCheck } from "../../mail-replies/channels";
import {
	describeCriteria,
	MAX_CRITERIA_ADDRESSES,
	MAX_CRITERIA_TEXT_LENGTH,
	type MailCriteriaProblem,
	mailCriteriaOf,
	narrowsMailbox,
	sameCriteria,
} from "../../mail-replies/criteria";
import { MailboxError } from "../../mail-replies/errors";
import {
	chooseMailbox,
	type MailAccounts,
	mailboxLinkProblem,
} from "../../mail-replies/mailboxes";
import type { MailReplyStore } from "../../mail-replies/store";
import {
	MAIL_PROVIDERS,
	type Mailbox,
	type MailCriteria,
	type MailProvider,
	type MailRequester,
	type MailWatch,
} from "../../mail-replies/types";
import { mention } from "../../questions/card";
import { channelMention } from "../../relays/relays";
import type {
	ConversationTool,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkAdmin, checkRegistered } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { isPlatformId } from "../../users/registry";
import { ToolError } from "../errors";
import { askedMailbox, mailboxChoiceOutput } from "./mail";
import { mailWords } from "./mail-messages";
import { mailWatchWords } from "./mail-watch-messages";

/** What `mail_watch` does with the watches of people's mailboxes. */
export type MailWatchOperation =
	| "set"
	| "list"
	| "remove"
	| "set_private_channel";

const OPERATIONS: readonly MailWatchOperation[] = [
	"set",
	"list",
	"remove",
	"set_private_channel",
];

/**
 * The most watches one person may have at once.
 *
 * @feature mail_watch
 */
export const MAX_WATCHES_PER_PERSON = 5;

/**
 * How far back `set` counts the emails its search matches, in days.
 *
 * @feature mail_watch
 */
export const COUNTED_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const CHANNEL_MENTION = /^<#([^|>\s]+)(?:\|[^>]*)?>$/;
// A channel's name (「#general」) would otherwise pass for an ID and be refused as a channel Slack does not know.
const SLACK_CHANNEL_ID = /^[CG][A-Z0-9]{2,}$/;

/**
 * The input of `mail_watch`, as the model sends it. `set` reads `mailbox`, `from`, `to`, `subject` and `folder`,
 * `remove` reads `watch_id`, and `set_private_channel` reads `channel_id`.
 */
export interface MailWatchInput {
	operation: MailWatchOperation;
	/** The mailbox watched, when the person has several. */
	mailbox?: string;
	/** Senders' addresses or domains. */
	from?: string[];
	/** Recipients' addresses or domains. */
	to?: string[];
	subject?: string;
	folder?: string;
	watch_id?: number;
	channel_id?: string;
}

/** A watch as `mail_watch` gives it to the model. */
export interface MailWatchSummary {
	id: number;
	/** The mailbox watched. */
	provider: MailProvider;
	criteria: MailCriteria;
	/** The chat user ID of who registered it. */
	owner_user_id: string;
	repo: string;
	/** Unix epoch milliseconds. */
	created_at: number;
}

/** What `mail_watch` returns to the model. */
export interface MailWatchOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The watches set (`set`), listed (`list`) or stopped (`remove`). */
	watches?: MailWatchSummary[];
	/** For `set`: how many emails the criteria matched in the last {@link COUNTED_DAYS} days. */
	matched_last_7_days?: number;
	/**
	 * For `set` when the mailbox cannot be told: `choose_mailbox` when the person has several and named none,
	 * `no_mailbox` when they have none, `not_linked` when the one they named is not linked. Nothing is set then.
	 */
	status?: "choose_mailbox" | "no_mailbox" | "not_linked";
	/** With `status`: the mailboxes the person can use. */
	mailboxes?: MailProvider[];
}

/** What `mail_watch` reaches. */
export interface MailWatchToolDeps {
	store: Pick<
		MailReplyStore,
		| "addWatch"
		| "findWatch"
		| "activeWatches"
		| "watchesOf"
		| "stopWatch"
		| "confidentialChannel"
		| "setConfidentialChannel"
	>;
	users: UserRegistry;
	admins: AdminCheck;
	/**
	 * The Google links, to tell whether the caller has Gmail and whether their link can read mail and save drafts
	 * before Gmail is searched.
	 */
	links: Pick<GmailLinks, "find">;
	/** The Outlook and IMAP links, as for `links`; without it, Gmail is the only mailbox anyone has. */
	accounts?: Pick<MailAccounts, "microsoftScopes" | "hasImapAccount">;
	/** The mailbox of each provider, to count what criteria match before they are watched. */
	mailboxes: (provider: MailProvider) => Pick<Mailbox, "newMessages">;
	/** The channel of the thread, which a watch set there posts in. */
	channel: ChatChannel;
	/** The repo the channel is bound to, `null` when none is: then nothing can be watched there. */
	repo: RepoName | null;
	isPublic: PublicChannelCheck;
	isConfidential: ConfidentialChannelCheck;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Builds the conversation tool `mail_watch`, with which a person has the agent watch their mailbox (Gmail, Outlook or
 * IMAP) for emails to answer, and the admins say where the confidential ones go:
 *
 * - `set` watches the caller's mailbox for new emails matching criteria (senders and recipients by address or domain, a
 *   subject, a folder), posting each in this channel and asking this channel's repo the questions they hold. The
 *   mailbox is the one `mailbox` names, else the only one the caller has; when they have several and named none, none
 *   at all, or named one they have not linked, nothing is set and the question or how to link one is returned. It is
 *   only for a public Slack channel bound to a repo, for a caller with a GitHub link and a link of the mailbox that can
 *   read mail and save drafts, once the admins have set the private channel for confidential mail. Criteria that do not
 *   narrow the mailbox by recipient, sender, subject or a folder the person made (the inbox alone, for one) are
 *   refused. Before the watch is set, the emails the criteria matched in the last {@link COUNTED_DAYS} days are
 *   counted and told; the subject and summary of each email they match is seen by everyone in the channel. Each person
 *   may have {@link MAX_WATCHES_PER_PERSON} watches.
 * - `list` returns the watches of this channel, with their criteria and who set each.
 * - `remove` stops a watch; only who set it and the agent's admins may.
 * - `set_private_channel` sets the private Slack channel the confidential mail is posted in, admins only. The
 *   channel has to be private, have the agent in it, not be shared outside the company and not be archived, all
 *   checked with Slack; a channel that cannot be checked is not set.
 *
 * @throws {ToolError} From `run`, for the model to fix when the operation is unknown, the criteria, the watch's number
 *   or the channel is missing or cannot be read, an address is neither an address nor a domain, or the criteria are
 *   longer than they may be, or `mailbox` is not a provider; finally when any of the conditions above is not met, or
 *   the mailbox refuses or fails.
 * @feature mail_watch
 */
export function mailWatchTool(
	deps: MailWatchToolDeps,
): ConversationTool<MailWatchInput, MailWatchOutput> {
	return {
		name: "mail_watch",
		description: [
			"Watch the user's mailbox (Gmail, Outlook or IMAP) for new emails matching criteria (sender, recipient, subject, folder), so that the agent posts each in this channel",
			"and drafts a reply, looking into this channel's repository when the email asks about the product. Nothing is sent.",
			"set starts a watch for the user, list returns this channel's watches, remove stops one,",
			"and set_private_channel sets the private channel confidential mail goes to (admins only).",
			"When the user has several mailboxes, give `mailbox` to set; without it, set returns a question to post, so ask the user which one and call again.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"set: watch the user's mailbox; list: this channel's watches; remove: stop one; set_private_channel: set the private channel for confidential mail.",
				},
				mailbox: {
					type: "string",
					enum: [...MAIL_PROVIDERS],
					description:
						"For set: the mailbox to watch, when the user has several.",
				},
				from: {
					type: "array",
					items: { type: "string" },
					maxItems: MAX_CRITERIA_ADDRESSES,
					description:
						"For set: the senders to watch, each an address (`tanaka@customer.example.com`) or a domain (`customer.example.com`); any one matches.",
				},
				to: {
					type: "array",
					items: { type: "string" },
					maxItems: MAX_CRITERIA_ADDRESSES,
					description:
						"For set: the recipients to watch, each an address (`support@example.com`) or a domain; any one matches.",
				},
				subject: {
					type: "string",
					maxLength: MAX_CRITERIA_TEXT_LENGTH,
					description: "For set: words the subject contains, e.g. `質問`.",
				},
				folder: {
					type: "string",
					maxLength: MAX_CRITERIA_TEXT_LENGTH,
					description:
						"For set: a folder (a label, on Gmail) the user made that the emails are in. The inbox, sent mail and the like do not narrow anything.",
				},
				watch_id: {
					type: "integer",
					description: "For remove: the watch's number, as list shows it.",
				},
				channel_id: {
					type: "string",
					description:
						"For set_private_channel: the ID of the private channel, from its mention in the post.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = mailWatchWords(context.locale);
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					words.operationInvalid(String(JSON.stringify(input.operation))),
				);
			}
			switch (operation) {
				case "set":
					return set(deps, input, context);
				case "list":
					return list(deps, context);
				case "remove":
					return remove(deps, input, context);
				case "set_private_channel":
					return setPrivateChannel(deps, input, context);
			}
		},
	};
}

async function set(
	deps: MailWatchToolDeps,
	input: MailWatchInput,
	context: ToolContext,
): Promise<MailWatchOutput> {
	const { locale, user } = context;
	const words = mailWatchWords(locale);
	const read = mailCriteriaOf(input);
	if ("problem" in read) {
		throw new ToolError(problemOf(read.problem, locale));
	}
	const { criteria } = read;
	if (Object.keys(criteria).length === 0) {
		throw new ToolError(words.emptyCriteria);
	}
	// The model could narrow the criteria itself by guessing an address, and watch mail the person did not mean to.
	if (!narrowsMailbox(criteria)) {
		throw new ToolError(words.criteriaTooBroad(describeCriteria(criteria)), {
			final: true,
		});
	}
	const asked = askedMailbox(input.mailbox, locale);
	if (deps.channel.platform !== "slack") {
		throw new ToolError(words.notSlack, { final: true });
	}
	const repo = deps.repo;
	if (repo === null) {
		throw new ToolError(words.noRepo, { final: true });
	}
	if (!(await deps.isPublic(deps.channel))) {
		throw new ToolError(words.notPublic, { final: true });
	}
	const actor = await checkRegistered(deps.users, user, locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
	const links = { google: deps.links, accounts: deps.accounts };
	const choice = await chooseMailbox(links, user, asked);
	if (choice.kind !== "chosen") {
		return mailboxChoiceOutput(choice, locale);
	}
	const { provider } = choice;
	const problem = await mailboxLinkProblem(links, user, provider);
	if (problem !== null) {
		throw new ToolError(mailWords(locale).failure(provider, problem), {
			final: true,
		});
	}
	if ((await deps.store.confidentialChannel(deps.channel.platform)) === null) {
		throw new ToolError(words.noConfidentialChannel, { final: true });
	}
	const owner: MailRequester = {
		platform: actor.user.platform,
		userId: actor.user.userId,
		githubLogin: actor.user.githubLogin,
	};
	const existing = await deps.store.watchesOf(owner);
	const same = existing.find(
		(watch) =>
			watch.provider === provider &&
			sameCriteria(watch.criteria, criteria) &&
			sameChannel(watch.channel, deps.channel),
	);
	if (same !== undefined) {
		throw new ToolError(words.duplicate(same.id), { final: true });
	}
	if (existing.length >= MAX_WATCHES_PER_PERSON) {
		throw new ToolError(words.tooMany(MAX_WATCHES_PER_PERSON), {
			final: true,
		});
	}
	const now = (deps.now ?? Date.now)();
	const matched = await relay(
		provider,
		() =>
			deps.mailboxes(provider).newMessages(user, {
				criteria,
				after: now - COUNTED_DAYS * DAY_MS,
			}),
		locale,
	);
	const watch = await deps.store.addWatch({
		owner,
		provider,
		criteria,
		channel: deps.channel,
		repo,
		locale,
	});
	return {
		reply: words.watched({
			id: watch.id,
			provider: watch.provider,
			criteria: describeCriteria(watch.criteria),
			matched: matched.messages.length,
			channel: channelMention(watch.channel),
			repo: watch.repo,
		}),
		watches: [summaryOf(watch)],
		matched_last_7_days: matched.messages.length,
	};
}

async function list(
	deps: MailWatchToolDeps,
	{ locale }: ToolContext,
): Promise<MailWatchOutput> {
	const words = mailWatchWords(locale);
	const watches = (await deps.store.activeWatches())
		.filter((watch) => sameChannel(watch.channel, deps.channel))
		.sort((a, b) => a.id - b.id);
	return {
		reply:
			watches.length === 0
				? words.none
				: [
						words.listed(watches.length),
						...watches.map((watch) =>
							words.listLine({
								id: watch.id,
								criteria: describeCriteria(watch.criteria),
								owner: mention(watch.owner),
								repo: watch.repo,
							}),
						),
					].join("\n"),
		watches: watches.map(summaryOf),
	};
}

async function remove(
	deps: MailWatchToolDeps,
	input: MailWatchInput,
	{ user, locale }: ToolContext,
): Promise<MailWatchOutput> {
	const words = mailWatchWords(locale);
	const id = input.watch_id;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
		throw new ToolError(words.watchIdMissing);
	}
	const watch = await deps.store.findWatch(id);
	if (
		watch === null ||
		watch.stoppedAt !== null ||
		watch.owner.platform !== user.platform
	) {
		throw new ToolError(words.watchNotFound(id));
	}
	if (watch.owner.userId !== user.userId && !(await deps.admins(user))) {
		throw new ToolError(words.notOwner, { final: true });
	}
	const stopped = await deps.store.stopWatch(watch.id, watch.owner);
	if (stopped === null) {
		throw new ToolError(words.watchNotFound(id), { final: true });
	}
	return {
		reply: words.stopped(stopped.id, describeCriteria(stopped.criteria)),
		watches: [summaryOf(stopped)],
	};
}

async function setPrivateChannel(
	deps: MailWatchToolDeps,
	input: MailWatchInput,
	{ user, locale }: ToolContext,
): Promise<MailWatchOutput> {
	const words = mailWatchWords(locale);
	const admin = await checkAdmin(
		{ users: deps.users, admins: deps.admins },
		user,
		locale,
	);
	if (!admin.ok) {
		throw new ToolError(admin.reason, { final: true });
	}
	if (user.platform !== "slack") {
		throw new ToolError(words.notSlack, { final: true });
	}
	const raw =
		typeof input.channel_id === "string" ? input.channel_id.trim() : "";
	if (raw === "") {
		throw new ToolError(words.channelMissing);
	}
	const channelId = CHANNEL_MENTION.exec(raw)?.[1] ?? raw;
	if (!isPlatformId(channelId) || !SLACK_CHANNEL_ID.test(channelId)) {
		throw new ToolError(words.channelInvalid(JSON.stringify(raw)));
	}
	const channel: ChatChannel = { platform: "slack", channelId };
	const verdict = await deps.isConfidential(channel);
	if (!verdict.ok) {
		throw new ToolError(words.confidentialRefused[verdict.reason], {
			final: true,
		});
	}
	const saved = await deps.store.setConfidentialChannel({
		channel,
		updatedBy: admin.user.githubLogin,
	});
	return { reply: words.confidentialSet(channelMention(saved.channel)) };
}

/** Returns the reason for the model to fix criteria {@link mailCriteriaOf} refused. */
function problemOf(problem: MailCriteriaProblem, locale: Locale): string {
	const words = mailWatchWords(locale);
	switch (problem.kind) {
		case "address":
			return words.addressInvalid(JSON.stringify(problem.value));
		case "tooManyAddresses":
			return words.tooManyAddresses(problem.max);
		case "tooLong":
			return words.textTooLong(problem.field, problem.max);
	}
}

/** Runs `call`, turning a {@link MailboxError} into a final {@link ToolError} with the reason for the thread. */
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
			console.error(
				`the ${provider} mailbox could not be searched for a mail watch`,
				error,
			);
		}
		throw new ToolError(mailWords(locale).failure(provider, error.kind), {
			final: true,
		});
	}
}

function sameChannel(a: ChatChannel, b: ChatChannel): boolean {
	return a.platform === b.platform && a.channelId === b.channelId;
}

function summaryOf(watch: MailWatch): MailWatchSummary {
	return {
		id: watch.id,
		provider: watch.provider,
		criteria: watch.criteria,
		owner_user_id: watch.owner.userId,
		repo: watch.repo,
		created_at: watch.createdAt,
	};
}
