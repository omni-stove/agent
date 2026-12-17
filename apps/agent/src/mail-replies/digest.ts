import { describeCriteria } from "./criteria";
import { describeError, mailLinkOf } from "./flow";
import { inlineText, mailReplyWords } from "./messages";
import { type MailWatchGates, mayRun } from "./patrol";
import type { MailReplyStore } from "./store";
import type { Mailboxes, MailJob, MailReplyPoster, MailWatch } from "./types";

/** The most messages listed by subject in one digest; the rest are counted. Each subject is read from the mailbox. */
export const MAX_DIGEST_SUBJECTS = 30;

/** What {@link postNotNeededDigests} did. */
export interface MailDigestReport {
	/** The digests posted, one per watch. */
	posted: number;
	/** The messages told in them. */
	told: number;
	/** The watches whose digest could not be posted; their messages are told in the next one. */
	failed: number;
}

/**
 * Posts, for each watch in use, one digest of the messages its triage found need no reply since its last digest: how
 * many, and the subject of each with a link to it, so that a wrong triage is noticed. The subjects are read from the
 * mailbox now, as D1 keeps none. A watch with none posts nothing. Call it on weekday mornings.
 *
 * A watch left alone by the patrol (its owner may no longer use the agent, or `mail` is off in its channel) posts
 * nothing, and its messages wait. A digest is recorded as told only after its post, so that one that fails is posted
 * again next time; a watch that fails is logged and does not stop the others.
 *
 * @throws If D1 fails to list the watches.
 */
export async function postNotNeededDigests(
	deps: MailWatchGates & {
		store: Pick<
			MailReplyStore,
			"activeWatches" | "undigested" | "markDigested"
		>;
		mailboxes: Mailboxes;
		poster: MailReplyPoster;
	},
): Promise<MailDigestReport> {
	const report: MailDigestReport = { posted: 0, told: 0, failed: 0 };
	const byOwner = new Map<string, MailWatch[]>();
	for (const watch of await deps.store.activeWatches()) {
		const key = `${watch.owner.platform}:${watch.owner.userId}`;
		byOwner.set(key, [...(byOwner.get(key) ?? []), watch]);
	}
	for (const watches of byOwner.values()) {
		const [first] = watches;
		if (first === undefined) {
			continue;
		}
		let jobs: MailJob[];
		try {
			jobs = await deps.store.undigested({
				requester: first.owner,
				statuses: ["not_needed"],
			});
		} catch (error) {
			report.failed += watches.length;
			console.error(
				`listing the mail needing no reply of watch ${first.id}'s owner failed: ${describeError(error)}`,
			);
			continue;
		}
		for (const watch of watches) {
			const ofWatch = jobs.filter((job) => job.watchId === watch.id);
			if (ofWatch.length === 0) {
				continue;
			}
			try {
				if (!(await mayRun(deps, watch))) {
					continue;
				}
				await deps.poster.postToChannel(
					watch.channel,
					await digestOf(deps.mailboxes, watch, ofWatch),
				);
				await deps.store.markDigested(ofWatch.map((job) => job.id));
				report.posted++;
				report.told += ofWatch.length;
			} catch (error) {
				report.failed++;
				console.error(
					`posting the digest of mail watch ${watch.id} failed: ${describeError(error)}`,
				);
			}
		}
	}
	return report;
}

async function digestOf(
	mailboxes: Mailboxes,
	watch: MailWatch,
	jobs: readonly MailJob[],
): Promise<string> {
	const words = mailReplyWords(watch.locale);
	const lines = [
		words.digest(inlineText(describeCriteria(watch.criteria)), jobs.length),
	];
	for (const job of jobs.slice(0, MAX_DIGEST_SUBJECTS)) {
		lines.push(
			words.digestLine(
				await subjectOf(mailboxes, watch, job),
				await mailLinkOf(mailboxes, job),
			),
		);
	}
	if (jobs.length > MAX_DIGEST_SUBJECTS) {
		lines.push(words.digestRest(jobs.length - MAX_DIGEST_SUBJECTS));
	}
	return lines.join("\n");
}

async function subjectOf(
	mailboxes: Mailboxes,
	watch: MailWatch,
	job: MailJob,
): Promise<string> {
	const words = mailReplyWords(watch.locale);
	try {
		const thread = await mailboxes(job.provider).readThread(
			job.requester,
			job.mailThreadId,
		);
		const message = thread.messages.find((each) => each.id === job.messageId);
		if (message === undefined) {
			return words.unreadableSubject;
		}
		return inlineText(message.subject) || words.noSubject;
	} catch (error) {
		console.warn(
			`the subject of mail job ${job.id} could not be read for its digest: ${describeError(error)}`,
		);
		return words.unreadableSubject;
	}
}
