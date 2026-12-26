import { isJapaneseDayOff } from "./calendar/holidays";
import type { MergeWindow } from "./pulls/digest";

/**
 * The one Cron Trigger: every 5 minutes. The Workers Free plan allows 5 cron triggers per account, so the Discord
 * Gateway's watch, the time-out of unanswered questions to repos, the mail watches and replies, the weekday-morning digests and proposals, and the Friday-evening digest share this one and {@link runScheduled} tells
 * them apart by `scheduledTime`. It must equal the cron in wrangler.jsonc, which cannot import it.
 */
export const SCHEDULED_CRON = "*/5 * * * *";

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** What the Cron Trigger runs. */
export interface ScheduledJobs {
	/** Posts the open pull requests to the bound channels. */
	postOpenPullRequests(): Promise<unknown>;
	/** Posts the pull requests merged in `window` to the bound channels. */
	postMergedPullRequests(window: MergeWindow): Promise<unknown>;
	/** Connects to Discord's Gateway again if the connection is down; does nothing while Discord is off. */
	keepDiscordGateway(): Promise<unknown>;
	/** Closes the proposals left unanswered for 7 days (`expireProposals`). */
	expireProposals(): Promise<unknown>;
	/** Dispatches each bound repo's proposer.yml, whose proposals come back to the proposals webhook (`dispatchProposers`). */
	dispatchProposers(): Promise<unknown>;
	/**
	 * Tells the threads of the questions asked of a repo (`ask_repo`) that no answer came in time
	 * (`timeOutInvestigations`).
	 */
	timeOutInvestigations(): Promise<unknown>;
	/** Searches each mail watch's mailbox for new mail matching it and takes what it finds (`patrolMailWatches`). */
	patrolMailWatches(): Promise<unknown>;
	/** Moves on the mail being answered that no process holds, as far as each can go (`advanceOpenMailJobs`). */
	advanceMailJobs(): Promise<unknown>;
	/** Posts each mail watch's digest of the mail found to need no reply (`postNotNeededDigests`). */
	postMailDigests(): Promise<unknown>;
	/**
	 * Moves on the questions asked of people (`survey`) whose time came: reminds, closes and posts the results, and
	 * finishes those left midway (`IngressAgent.patrolSurveys`).
	 */
	patrolSurveys(): Promise<unknown>;
	/**
	 * Moves the checklists on (`checklist`): starts the scheduled ones whose time came, completes the steps whose
	 * conditions are met, finishes and tells of those left midway, and reminds of the steps due
	 * (`IngressAgent.patrolChecklists`).
	 */
	patrolChecklists(): Promise<unknown>;
	/**
	 * Moves the approvals on (`approval`): goes on gathering the materials a process stopped gathering, ends those whose
	 * approver's card a process stopped posting, and reminds the approvers and tells the requesters that are due
	 * (`IngressAgent.patrolApprovals`).
	 */
	patrolApprovals(): Promise<unknown>;
}

/**
 * Runs what {@link SCHEDULED_CRON} fired for, chosen by the UTC weekday, hour and minute of `scheduledTime`.
 *
 * - Every run: keeps the Discord Gateway connected, so that a connection whose Durable Object was evicted, or that
 *   stopped after Discord refused the bot, comes back within 5 minutes; and tells the threads of the questions asked
 *   of a repo whose answer did not come in time, so that the asker hears within 5 minutes of the time-out; and
 *   searches the mail watches' mailboxes, then moves on the mail being answered, so that a message taken by the
 *   patrol, or one whose process stopped halfway, goes on within 5 minutes; and moves on the questions asked of
 *   people, so that a reminder or the results go out within 5 minutes of their time; and moves the checklists on, so
 *   that a scheduled one starts, a step whose condition is met is completed and a reminder goes out within 5 minutes;
 *   and moves the approvals on, so that a confirmation card whose materials stopped being gathered, and a reminder to
 *   an approver, go out within 5 minutes.
 * - 23:00 UTC Sunday to Thursday (8:00 JST Monday to Friday): unless the JST day is a day off in Japan (see
 *   {@link isJapaneseDayOff}), posts what was merged since the previous weekday morning that was not a day off,
 *   then the open pull requests, then closes the proposals left unanswered and dispatches the proposers, then posts
 *   the mail watches' digests of the mail that needed no reply. The expiry comes before the dispatch, so that a repo
 *   whose unanswered proposals have just expired is sent the proposer again the same morning.
 * - 9:00 UTC Friday (18:00 JST Friday): posts what was merged in the 7 days before `scheduledTime`, on a day off
 *   too, as that week would otherwise have no summary.
 *
 * A failure is logged rather than thrown, since nothing awaits the Worker's `waitUntil`; one job failing does not
 * keep the others from being run.
 *
 * Called from the Worker's `scheduled` handler.
 *
 * @param event `scheduledTime` (Unix epoch milliseconds) of the `ScheduledController`.
 */
export async function runScheduled(
	event: { scheduledTime: number },
	jobs: ScheduledJobs,
): Promise<void> {
	await Promise.all([
		attempt("Discord Gateway: could not be connected", () =>
			jobs.keepDiscordGateway(),
		),
		attempt("investigations: the unanswered ones could not be timed out", () =>
			jobs.timeOutInvestigations(),
		),
		answerMail(jobs),
		attempt("surveys: could not be patrolled", () => jobs.patrolSurveys()),
		attempt("checklists: could not be patrolled", () =>
			jobs.patrolChecklists(),
		),
		attempt("approvals: could not be patrolled", () => jobs.patrolApprovals()),
		postDigests(event.scheduledTime, jobs),
	]);
}

async function answerMail(jobs: ScheduledJobs): Promise<void> {
	// The patrol comes first, so that the mail it takes is moved on in the same run.
	await attempt("mail watches: could not be patrolled", () =>
		jobs.patrolMailWatches(),
	);
	await attempt("mail replies: the open ones could not be moved on", () =>
		jobs.advanceMailJobs(),
	);
}

async function postDigests(until: number, jobs: ScheduledJobs): Promise<void> {
	const at = new Date(until);
	const weekday = at.getUTCDay();
	const hour = at.getUTCHours();
	if (at.getUTCMinutes() !== 0) {
		return;
	}
	if (hour === 9 && weekday === 5) {
		await attempt("weekly merged pull requests: could not be posted", () =>
			jobs.postMergedPullRequests({
				period: "weekly",
				since: until - 7 * DAY_MS,
				until,
			}),
		);
		return;
	}
	if (hour !== 23 || weekday === 5 || weekday === 6) {
		return;
	}
	if (isJapaneseDayOff(at)) {
		console.log(
			`open pull requests: ${at.toISOString()} is a day off in Japan; nothing is posted`,
		);
		return;
	}
	await attempt("daily merged pull requests: could not be posted", () =>
		jobs.postMergedPullRequests({
			period: "daily",
			since: previousWorkday(until),
			until,
		}),
	);
	await attempt("open pull requests: could not be posted", () =>
		jobs.postOpenPullRequests(),
	);
	await attempt("proposals: the unanswered ones could not be expired", () =>
		jobs.expireProposals(),
	);
	await attempt("proposals: the proposers could not be dispatched", () =>
		jobs.dispatchProposers(),
	);
	await attempt("mail digests: could not be posted", () =>
		jobs.postMailDigests(),
	);
}

/**
 * The same time of day on the latest earlier JST day that is neither a weekend nor a day off: the previous
 * weekday-morning run, so that a window after a weekend or holiday covers it.
 */
function previousWorkday(at: number): number {
	let day = at - DAY_MS;
	for (;;) {
		const weekday = new Date(day + JST_OFFSET_MS).getUTCDay();
		if (weekday !== 0 && weekday !== 6 && !isJapaneseDayOff(new Date(day))) {
			return day;
		}
		day -= DAY_MS;
	}
}

async function attempt(failure: string, run: () => Promise<unknown>) {
	try {
		await run();
	} catch (error) {
		console.error(failure, error);
	}
}
