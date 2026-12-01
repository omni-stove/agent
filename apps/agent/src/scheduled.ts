import { isJapaneseDayOff } from "./calendar/holidays";
import type { MergeWindow } from "./pulls/digest";

/**
 * The Cron Trigger for the weekday-morning posts: what was merged since the previous one, and the open pull
 * requests. 23:00 UTC Sunday to Thursday, which is 8:00 JST Monday to Friday. It must equal a cron in
 * wrangler.jsonc, which cannot import it.
 */
export const OPEN_PULL_REQUESTS_CRON = "0 23 * * SUN-THU";

/**
 * The Cron Trigger for the weekly summary of what was merged: 9:00 UTC Friday, which is 18:00 JST Friday. It must
 * equal a cron in wrangler.jsonc, which cannot import it.
 */
export const WEEKLY_MERGED_CRON = "0 9 * * FRI";

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** What a Cron Trigger runs; each posts to the bound channels. */
export interface ScheduledJobs {
	postOpenPullRequests(): Promise<unknown>;
	postMergedPullRequests(window: MergeWindow): Promise<unknown>;
}

/**
 * Runs what a Cron Trigger fired for.
 *
 * - {@link OPEN_PULL_REQUESTS_CRON}: unless the JST day of `scheduledTime` is a day off in Japan (see
 *   {@link isJapaneseDayOff}), posts what was merged since the previous weekday morning that was not a day off,
 *   then the open pull requests.
 * - {@link WEEKLY_MERGED_CRON}: posts what was merged in the 7 days before `scheduledTime`, on a day off too, as
 *   that week would otherwise have no summary.
 *
 * Any other cron is logged as an error and does nothing. A failure is logged rather than thrown, since nothing
 * awaits the Worker's `waitUntil`; one post failing does not keep the other from being made.
 *
 * Called from the Worker's `scheduled` handler.
 *
 * @param event `cron` and `scheduledTime` (Unix epoch milliseconds) of the `ScheduledController`.
 */
export async function runScheduled(
	event: { cron: string; scheduledTime: number },
	jobs: ScheduledJobs,
): Promise<void> {
	const until = event.scheduledTime;
	if (event.cron === WEEKLY_MERGED_CRON) {
		await attempt("weekly merged pull requests", () =>
			jobs.postMergedPullRequests({
				period: "weekly",
				since: until - 7 * DAY_MS,
				until,
			}),
		);
		return;
	}
	if (event.cron !== OPEN_PULL_REQUESTS_CRON) {
		console.error(`scheduled: unknown cron "${event.cron}"; nothing is run`);
		return;
	}
	if (isJapaneseDayOff(new Date(until))) {
		console.log(
			`open pull requests: ${new Date(until).toISOString()} is a day off in Japan; nothing is posted`,
		);
		return;
	}
	await attempt("daily merged pull requests", () =>
		jobs.postMergedPullRequests({
			period: "daily",
			since: previousWorkday(until),
			until,
		}),
	);
	await attempt("open pull requests", () => jobs.postOpenPullRequests());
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

async function attempt(name: string, run: () => Promise<unknown>) {
	try {
		await run();
	} catch (error) {
		console.error(`${name}: could not be posted`, error);
	}
}
