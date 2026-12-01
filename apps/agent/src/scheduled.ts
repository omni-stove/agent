import { isJapaneseDayOff } from "./calendar/holidays";

/**
 * The Cron Trigger for the weekday-morning list of open pull requests: 23:00 UTC Sunday to Thursday, which is 8:00
 * JST Monday to Friday. It must equal the cron in wrangler.jsonc, which cannot import it.
 */
export const OPEN_PULL_REQUESTS_CRON = "0 23 * * SUN-THU";

/**
 * Runs what a Cron Trigger fired for. For {@link OPEN_PULL_REQUESTS_CRON}, posts the open pull requests unless the
 * JST day of `scheduledTime` is a day off in Japan (see {@link isJapaneseDayOff}); any other cron is logged as an
 * error and does nothing. A failure is logged rather than thrown, since nothing awaits the Worker's `waitUntil`.
 *
 * Called from the Worker's `scheduled` handler.
 *
 * @param event `cron` and `scheduledTime` (Unix epoch milliseconds) of the `ScheduledController`.
 * @param postOpenPullRequests Posts the open pull requests to the bound channels.
 */
export async function runScheduled(
	event: { cron: string; scheduledTime: number },
	postOpenPullRequests: () => Promise<unknown>,
): Promise<void> {
	if (event.cron !== OPEN_PULL_REQUESTS_CRON) {
		console.error(`scheduled: unknown cron "${event.cron}"; nothing is run`);
		return;
	}
	const at = new Date(event.scheduledTime);
	if (isJapaneseDayOff(at)) {
		console.log(
			`open pull requests: ${at.toISOString()} is a day off in Japan; nothing is posted`,
		);
		return;
	}
	try {
		await postOpenPullRequests();
	} catch (error) {
		console.error("open pull requests: could not be posted", error);
	}
}
