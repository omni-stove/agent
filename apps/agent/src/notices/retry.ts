const FIRST_RETRY_DELAY = 5 * 60 * 1000;
const LONGEST_RETRY_DELAY = 60 * 60 * 1000;

/**
 * How many times a scheduled send whose post failed is scheduled again before it is given up: with
 * {@link sendRetryDelay}'s doubling from 5 minutes up to an hour, about five hours of the chat failing.
 */
export const MAX_SEND_RETRIES = 8;

/**
 * Returns how long to wait before posting a scheduled send again, after its post failed `failures` times in a row.
 *
 * The reminders users set (`handleNotice`) and the reminders about unanswered cards (`Reminders.remind`) schedule
 * their retry with it, rather than leave it to the Agent's schedule, whose own retries end within seconds and then
 * drop a one-time schedule.
 *
 * @param failures The failed posts so far, 1 for the first.
 * @returns Milliseconds: 5 minutes, doubled with each failure up to an hour; `null` once {@link MAX_SEND_RETRIES}
 *   were made, when the send is given up.
 */
export function sendRetryDelay(failures: number): number | null {
	if (!Number.isInteger(failures) || failures < 1) {
		return FIRST_RETRY_DELAY;
	}
	if (failures > MAX_SEND_RETRIES) {
		return null;
	}
	return Math.min(FIRST_RETRY_DELAY * 2 ** (failures - 1), LONGEST_RETRY_DELAY);
}

/** Reads the failed posts a scheduled send's payload carries (its `attempt`), 0 when it carries none. */
export function failedAttempts(payload: object): number {
	const attempt = (payload as { attempt?: unknown }).attempt;
	return typeof attempt === "number" && Number.isInteger(attempt) && attempt > 0
		? attempt
		: 0;
}
