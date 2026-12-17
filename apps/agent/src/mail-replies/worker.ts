import {
	anthropicMessages,
	type MessagesClient,
} from "../conversation/conversation";
import type { ToolGroup } from "../conversation/tool-groups";
import { gitHubClientFor } from "../github/client";
import { gmailLinksFor } from "../google/gmail-drafts";
import { GmailMailbox } from "../google/gmail-threads";
import { DEFAULT_LOCALE, type LocaleSource } from "../i18n/locale";
import { askRepo } from "../investigations/dispatch";
import { investigationStoreFor } from "../investigations/store";
import { usageLedgerFor } from "../metrics/ledger";
import { disabledGroupsFor, settingsStoreFor } from "../settings/store";
import type { Env } from "../types";
import { membershipFor } from "../users/membership";
import { type MailDigestReport, postNotNeededDigests } from "./digest";
import { MailboxError } from "./errors";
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
import type {
	Mailbox,
	Mailboxes,
	MailProvider,
	MailReplyPoster,
} from "./types";

/** The tool group whose turning off in a channel stops `gmail` and `mail_watch` there, and the watches posting there. */
export const MAIL_GROUP = "mail" satisfies ToolGroup;

/**
 * Returns the {@link Mailboxes} of the mailboxes given; a provider without one has a mailbox that refuses every call
 * with `MailboxError` `notLinked`, as no one can have linked a mailbox of it.
 */
export function mailboxesOver(
	given: Partial<Record<MailProvider, Mailbox>>,
): Mailboxes {
	return (provider) => given[provider] ?? unlinkableMailbox(provider);
}

/**
 * Returns the {@link Mailboxes} over the users' links in D1: Gmail over their Google links (`gmailLinksFor`). Outlook
 * and IMAP are not connected yet, and refuse as {@link mailboxesOver} says.
 *
 * @param deps `locale` is the language of the reasons given when the secrets cannot be used; defaults to
 *   {@link DEFAULT_LOCALE}. `fetch` defaults to the global one.
 */
export function mailboxesFor(
	env: Env,
	deps: { locale?: LocaleSource; fetch?: typeof fetch } = {},
): Mailboxes {
	const locale = deps.locale ?? (() => DEFAULT_LOCALE);
	return mailboxesOver({
		gmail: new GmailMailbox({
			links: gmailLinksFor(env, { locale, fetch: deps.fetch }),
			fetch: deps.fetch,
		}),
	});
}

function unlinkableMailbox(provider: MailProvider): Mailbox {
	const refuse = async (): Promise<never> => {
		throw new MailboxError(
			"notLinked",
			`no ${provider} mailbox can be linked on this deployment`,
		);
	};
	return {
		readThread: refuse,
		newMessages: refuse,
		find: refuse,
		saveReplyDraft: refuse,
		findReplyDraft: refuse,
		messageUrl: refuse,
	};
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
 * mailboxes ({@link mailboxesFor}), the mail models on the Messages API (their tokens recorded in `llm_usage` as `mail`), and the repos'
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
		mailboxes?: Mailboxes;
		messages?: MessagesClient;
		now?: () => number;
	},
): MailReplyFlow {
	let messages = deps.messages;
	const investigations = investigationStoreFor(env);
	return new MailReplyFlow({
		store: deps.store ?? mailReplyStoreFor(env),
		mailboxes: deps.mailboxes ?? mailboxesFor(env),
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
	const mailboxes = mailboxesFor(env);
	const flow = () => mailReplyFlowFor(env, { poster, store, mailboxes });
	return {
		async patrolMailWatches() {
			const report = await patrolMailWatches({
				...mailWatchGatesFor(env),
				store,
				mailboxes,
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
				mailboxes,
				poster,
			});
			console.log(
				`mail digests: ${report.posted} posted telling ${report.told} mail, ${report.failed} failed`,
			);
			return report;
		},
	};
}
