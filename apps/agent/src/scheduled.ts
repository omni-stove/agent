import { isJapaneseDayOff } from "./calendar/holidays";
import type { MergeWindow } from "./pulls/digest";

/**
 * The one Cron Trigger: 23:00 and 9:00 UTC every day. The Workers Free plan allows 5 cron triggers per account,
 * so the weekday-morning and Friday-evening runs share this one and {@link runScheduled} tells them apart by
 * `scheduledTime`. It must equal the cron in wrangler.jsonc, which cannot import it.
 */
export const SCHEDULED_CRON = "0 9,23 * * *";

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** What a Cron Trigger runs; each posts to the bound channels. */
export interface ScheduledJobs {
	postOpenPullRequests(): Promise<unknown>;
	postMergedPullRequests(window: MergeWindow): Promise<unknown>;
}

/**
 * Runs what {@link SCHEDULED_CRON} fired for, chosen by the UTC weekday and hour of `scheduledTime`.
 *
 * - 23:00 UTC Sunday to Thursday (8:00 JST Monday to Friday): unless the JST day is a day off in Japan (see
 *   {@link isJapaneseDayOff}), posts what was merged since the previous weekday morning that was not a day off,
 *   then the open pull requests.
 * - 9:00 UTC Friday (18:00 JST Friday): posts what was merged in the 7 days before `scheduledTime`, on a day off
 *   too, as that week would otherwise have no summary.
 *
 * Any other time does nothing. A failure is logged rather than thrown, since nothing awaits the Worker's
 * `waitUntil`; one post failing does not keep the other from being made.
 *
 * Called from the Worker's `scheduled` handler.
 *
 * @param event `scheduledTime` (Unix epoch milliseconds) of the `ScheduledController`.
 */
export async function runScheduled(
	event: { scheduledTime: number },
	jobs: ScheduledJobs,
): Promise<void> {
	const until = event.scheduledTime;
	const at = new Date(until);
	const weekday = at.getUTCDay();
	const hour = at.getUTCHours();
	if (hour === 9 && weekday === 5) {
		await attempt("weekly merged pull requests", () =>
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
