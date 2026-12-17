import {
	anthropicMessages,
	type MessagesClient,
} from "../conversation/conversation";
import type { ToolGroup } from "../conversation/tool-groups";
import { gitHubClientFor } from "../github/client";
import {
	GmailDraftsError,
	type GmailLinks,
	GoogleGmailDrafts,
	gmailLinksFor,
} from "../google/gmail-drafts";
import { GoogleMailReplies, gmailMessageUrl } from "../google/gmail-threads";
import { DEFAULT_LOCALE, type LocaleSource } from "../i18n/locale";
import { askRepo } from "../investigations/dispatch";
import { investigationStoreFor } from "../investigations/store";
import { usageLedgerFor } from "../metrics/ledger";
import { disabledGroupsFor, settingsStoreFor } from "../settings/store";
import type { Env } from "../types";
import { membershipFor } from "../users/membership";
import { type MailDigestReport, postNotNeededDigests } from "./digest";
import {
	advanceOpenMailJobs,
	type MailJobSweepReport,
	MailReplyFlow,
} from "./flow";
import { AnthropicMailReplyModel } from "./model";
import {
	type MailPatrolReport,
	type MailWatchGates,
	patrolMailWatches,
} from "./patrol";
import { type MailReplyStore, mailReplyStoreFor } from "./store";
import type { MailReplyGmail, MailReplyPoster } from "./types";

/** The tool group whose turning off in a channel stops `gmail` and `mail_watch` there, and the watches posting there. */
export const MAIL_GROUP = "mail" satisfies ToolGroup;

/**
 * Returns the {@link MailReplyGmail} over `links`: {@link GoogleMailReplies} to read threads, list new mail and save
 * drafts, and {@link GoogleGmailDrafts} to find the thread a message is in.
 *
 * - `readThread` leaves the thread's drafts out, as the model is to answer the mail, not the drafts.
 * - `findReplyDraft` finds the thread of the message and returns the agent's newest draft in it only when it replies
 *   to that message.
 * - `messageUrl` opens the message in the account `user` linked.
 *
 * @param deps `fetch` defaults to the global one; tests pass a fake Gmail API.
 */
export function mailReplyGmailOver(deps: {
	links: GmailLinks;
	fetch?: typeof fetch;
}): MailReplyGmail {
	const replies = new GoogleMailReplies(deps);
	const drafts = new GoogleGmailDrafts(deps);
	return {
		async readThread(user, threadId) {
			const thread = await replies.readThread(user, threadId);
			return {
				id: thread.id,
				messages: thread.messages
					.filter((message) => !message.draft)
					.map((message) => ({
						id: message.id,
						from: message.from,
						to: message.to,
						cc: message.cc,
						subject: message.subject,
						receivedAt: message.receivedAt,
						fromMe: message.fromSelf,
						body: message.body,
						bodyTruncated: message.bodyTruncated,
					})),
			};
		},
		async newMessages(user, input) {
			const found = await replies.newMessages(user, input);
			return { messages: found.messages, more: found.more };
		},
		async saveReplyDraft(user, input) {
			const draft = await replies.saveReplyDraft(user, input);
			return { id: draft.draftId, url: draft.url };
		},
		async findReplyDraft(user, { messageId }) {
			const threadId = await drafts.threadToAnswer(user, messageId);
			const draft = await replies.findReplyDraft(user, threadId);
			return draft !== null && draft.replyTo === messageId
				? { id: draft.draftId, url: draft.url }
				: null;
		},
		async messageUrl(user, messageId) {
			const link = await deps.links.find(user);
			if (link === null) {
				throw new GmailDraftsError("notLinked", "no Google link");
			}
			return gmailMessageUrl(link.googleEmail, messageId);
		},
	};
}

/**
 * Returns the {@link MailReplyGmail} over the users' Google links in D1 (`gmailLinksFor`).
 *
 * @param deps `locale` is the language of the reasons given when the Google secrets cannot be used; defaults to
 *   {@link DEFAULT_LOCALE}.
 */
export function mailReplyGmailFor(
	env: Env,
	deps: { locale?: LocaleSource; fetch?: typeof fetch } = {},
): MailReplyGmail {
	const locale = deps.locale ?? (() => DEFAULT_LOCALE);
	return mailReplyGmailOver({
		links: gmailLinksFor(env, { locale, fetch: deps.fetch }),
		fetch: deps.fetch,
	});
}

/**
 * Returns the {@link MailWatchGates} over the Worker's environment: whether the owner of a watch may still use the
 * agent (`membershipFor`), and whether the `mail` tool group is on in its channel (the channel's setting, or else the
 * deployment's for its platform). A setting that cannot be read throws, which the patrol counts as the watch failing.
 */
export function mailWatchGatesFor(env: Env): MailWatchGates {
	const membership = membershipFor(env);
	const settings = settingsStoreFor(env);
	return {
		mayUseAgent: (user) => membership(user),
		async mailEnabledIn(channel) {
			const [deployment, ofChannel] = await Promise.all([
				settings.disabledTools(),
				settings.channelDisabledTools(channel),
			]);
			return !disabledGroupsFor(deployment, ofChannel, channel.platform).has(
				MAIL_GROUP,
			);
		},
	};
}

/**
 * Builds the {@link MailReplyFlow} over the Worker's environment: D1's mail replies and investigations, the users'
 * Gmail, the mail models on the Messages API (their tokens recorded in `llm_usage` as `mail`), and the repos'
 * investigator.yml dispatched with the agent's GitHub App.
 *
 * The Messages API client is made on the first call, so that a malformed key fails that call rather than the build.
 *
 * @param deps `poster` posts in chat (the ingress Agent's `postToChannel` and `postToThread`); `defer` lets a message
 *   taken by hand move on after `start` returns; the others default to the environment's own, and tests pass fakes.
 */
export function mailReplyFlowFor(
	env: Env,
	deps: {
		poster: MailReplyPoster;
		defer?: (task: Promise<unknown>) => void;
		store?: MailReplyStore;
		gmail?: MailReplyGmail;
		messages?: MessagesClient;
		now?: () => number;
	},
): MailReplyFlow {
	let messages = deps.messages;
	const investigations = investigationStoreFor(env);
	return new MailReplyFlow({
		store: deps.store ?? mailReplyStoreFor(env),
		gmail: deps.gmail ?? mailReplyGmailFor(env),
		model: new AnthropicMailReplyModel({
			messages: {
				create: (params) => {
					messages ??= anthropicMessages(env.ANTHROPIC_API_KEY);
					return messages.create(params);
				},
			},
			ledger: usageLedgerFor(env),
		}),
		poster: deps.poster,
		askRepo: (input) =>
			askRepo(
				{
					store: investigations,
					github: gitHubClientFor(env, () => input.locale),
				},
				input,
			),
		investigations,
		...(deps.defer === undefined ? {} : { defer: deps.defer }),
		...(deps.now === undefined ? {} : { now: deps.now }),
	});
}

/** The Cron Trigger's jobs of the mail replies (see {@link mailReplyJobsFor}). */
export interface MailReplyJobs {
	/** Searches each watch's mailbox for new mail and takes what it finds (`patrolMailWatches`). */
	patrolMailWatches(): Promise<MailPatrolReport>;
	/** Moves on the messages still going that no process holds (`advanceOpenMailJobs`). */
	advanceMailJobs(): Promise<MailJobSweepReport>;
	/** Posts each watch's digest of the mail that needed no reply (`postNotNeededDigests`). */
	postMailDigests(): Promise<MailDigestReport>;
}

/**
 * Returns the Cron Trigger's jobs of the mail replies over the Worker's environment, logging what each did when it did
 * anything. Pass them to `runScheduled` from the Worker's `scheduled` handler.
 *
 * @param poster Posts in chat; the ingress Agent's `postToChannel` and `postToThread` in the Worker.
 * @throws From a job, if D1 fails to list the watches or the messages.
 */
export function mailReplyJobsFor(
	env: Env,
	poster: MailReplyPoster,
): MailReplyJobs {
	const store = mailReplyStoreFor(env);
	const gmail = mailReplyGmailFor(env);
	const flow = () => mailReplyFlowFor(env, { poster, store, gmail });
	return {
		async patrolMailWatches() {
			const report = await patrolMailWatches({
				...mailWatchGatesFor(env),
				store,
				gmail,
				starter: flow(),
				poster,
			});
			// It runs every 5 minutes, and a log line for each run with nothing to report would bury the others.
			if (report.started > 0 || report.failed > 0) {
				console.log(
					`mail watches: ${report.checked} checked, ${report.skipped} skipped, ${report.failed} failed, ${report.started} new mail taken`,
				);
			}
			return report;
		},
		async advanceMailJobs() {
			const report = await advanceOpenMailJobs({ store, flow: flow() });
			if (report.advanced > 0) {
				console.log(`mail replies: ${report.advanced} moved on`);
			}
			return report;
		},
		async postMailDigests() {
			const report = await postNotNeededDigests({
				...mailWatchGatesFor(env),
				store,
				gmail,
				poster,
			});
			console.log(
				`mail digests: ${report.posted} posted telling ${report.told} mail, ${report.failed} failed`,
			);
			return report;
		},
	};
}
