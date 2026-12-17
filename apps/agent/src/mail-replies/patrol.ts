import type { ChatChannel } from "../channels/resolver";
import type { ChatUser } from "../types";
import { describeCriteria } from "./criteria";
import { isMailboxLinkFailure } from "./errors";
import { describeError } from "./flow";
import { inlineText, mailReplyWords, mentionOf } from "./messages";
import type { MailReplyStore } from "./store";
import type {
	FoundMailMessages,
	Mailboxes,
	MailReplyPoster,
	MailReplyStarter,
	MailWatch,
} from "./types";

/**
 * How far before its last check a watch's mailbox is searched again, so that a message the provider indexes late, or
 * one received at the very moment of the check, is not missed. The messages found twice are dropped by
 * `mail_jobs_watch_message`.
 */
export const MAIL_WATCH_OVERLAP_MS = 10 * 60 * 1000;

/** The most new messages taken in one patrol, over all the watches; the rest are taken by the next one. */
export const MAX_MAIL_STARTS_PER_PATROL = 20;

/** Whether a watch may run now, as far as who registered it and where it posts allow. */
export interface MailWatchGates {
	/** Whether `user` may still use the agent (their membership of the workspace, as the ingress checks it). */
	mayUseAgent(user: ChatUser): Promise<boolean>;
	/** Whether the `mail` tool group is on in `channel` (`channelsWithGroupOn`). */
	mailEnabledIn(channel: ChatChannel): Promise<boolean>;
}

/** What {@link patrolMailWatches} did. */
export interface MailPatrolReport {
	/** The watches whose mailbox was searched. */
	checked: number;
	/** The watches left alone: their owner may not use the agent, or `mail` is off in their channel. */
	skipped: number;
	/** The watches whose mailbox could not be searched. */
	failed: number;
	/** The new messages taken. */
	started: number;
}

/**
 * Searches the mailbox of each watch in use (its owner's, of the watch's provider) for new mail matching its criteria,
 * and takes each message found (`start`), the least recently checked watch first. Call it from the 5-minute scheduled
 * job, before `advanceOpenMailJobs`.
 *
 * - Only mail received after the watch was registered is taken. Each search goes back
 *   {@link MAIL_WATCH_OVERLAP_MS} before the last one; the messages found again are dropped by `start`.
 * - At most {@link MAX_MAIL_STARTS_PER_PATROL} messages are taken in one patrol. A watch whose messages were not all
 *   taken is marked as checked only up to the last one taken, so the next patrol goes on from there.
 * - A stopped watch, one whose owner may no longer use the agent, and one in a channel with `mail` turned off are left
 *   alone.
 * - When the owner's link to the mailbox is gone or lacks the permissions, they are told once in the watch's channel,
 *   and not again until the mailbox can be read.
 * - A watch that fails is logged and does not stop the others.
 *
 * @param deps `now` is Unix epoch milliseconds, defaulting to `Date.now`.
 * @throws If D1 fails to list the watches.
 */
export async function patrolMailWatches(
	deps: MailWatchGates & {
		store: Pick<
			MailReplyStore,
			"activeWatches" | "markChecked" | "markUnavailable"
		>;
		mailboxes: Mailboxes;
		starter: MailReplyStarter;
		poster: MailReplyPoster;
		now?: () => number;
	},
): Promise<MailPatrolReport> {
	const now = deps.now ?? Date.now;
	const report: MailPatrolReport = {
		checked: 0,
		skipped: 0,
		failed: 0,
		started: 0,
	};
	for (const watch of await deps.store.activeWatches()) {
		if (report.started >= MAX_MAIL_STARTS_PER_PATROL) {
			break;
		}
		try {
			if (!(await mayRun(deps, watch))) {
				report.skipped++;
				continue;
			}
			const started = await patrol(deps, watch, now(), {
				max: MAX_MAIL_STARTS_PER_PATROL - report.started,
			});
			if (started === null) {
				report.failed++;
			} else {
				report.checked++;
				report.started += started;
			}
		} catch (error) {
			report.failed++;
			console.error(
				`patrolling mail watch ${watch.id} failed: ${describeError(error)}`,
			);
		}
	}
	return report;
}

/** Whether the watch may run now. */
export async function mayRun(
	gates: MailWatchGates,
	watch: MailWatch,
): Promise<boolean> {
	if (watch.stoppedAt !== null) {
		return false;
	}
	return (
		(await gates.mayUseAgent(watch.owner)) &&
		(await gates.mailEnabledIn(watch.channel))
	);
}

/** Searches one watch's mailbox and takes up to `max` new messages; returns how many, or `null` when it could not. */
async function patrol(
	deps: {
		store: Pick<MailReplyStore, "markChecked" | "markUnavailable">;
		mailboxes: Mailboxes;
		starter: MailReplyStarter;
		poster: MailReplyPoster;
	},
	watch: MailWatch,
	at: number,
	limits: { max: number },
): Promise<number | null> {
	const previous = watch.checkedAt ?? watch.createdAt;
	const after = Math.max(watch.createdAt, previous - MAIL_WATCH_OVERLAP_MS);
	let found: FoundMailMessages;
	try {
		found = await deps.mailboxes(watch.provider).newMessages(watch.owner, {
			criteria: watch.criteria,
			after,
		});
	} catch (error) {
		if (!isMailboxLinkFailure(error)) {
			throw error;
		}
		console.warn(
			`the mailbox of mail watch ${watch.id} cannot be read: ${describeError(error)}`,
		);
		if (watch.unavailableAt === null) {
			await deps.poster.postToChannel(
				watch.channel,
				mailReplyWords(watch.locale).unavailable(
					mentionOf(watch.owner),
					watch.provider,
					inlineText(describeCriteria(watch.criteria)),
				),
			);
			await deps.store.markUnavailable(watch.id, at);
		}
		return null;
	}
	let started = 0;
	let reached: number | null = null;
	// When `more` is set the unread messages are older than the returned ones, so the check time must not pass them.
	let complete = !found.more;
	for (const message of found.messages) {
		if (message.receivedAt < watch.createdAt) {
			continue;
		}
		if (started >= limits.max) {
			complete = false;
			break;
		}
		const outcome = await deps.starter.start({
			watchId: watch.id,
			requester: watch.owner,
			provider: watch.provider,
			messageId: message.id,
			mailThreadId: message.threadId,
			repo: watch.repo,
			channel: watch.channel,
			threadId: null,
			locale: watch.locale,
		});
		if (outcome.status === "started") {
			started++;
		}
		reached = Math.max(reached ?? message.receivedAt, message.receivedAt);
	}
	await deps.store.markChecked(
		watch.id,
		complete
			? at
			: found.more
				? previous
				: Math.max(previous, reached ?? previous),
	);
	return started;
}
