const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})T(([01]\d|2[0-3]):[0-5]\d)(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Splits a `LocalDateTime` into the store's local date and `HH:MM`, without converting it to UTC.
 *
 * @returns The parts, or `null` when `startsAt` is not an ISO 8601 date-time with an offset.
 */
export function localParts(
	startsAt: string,
): { date: string; time: string } | null {
	const match = DATE_TIME.exec(startsAt);
	if (match === null || !Number.isFinite(Date.parse(startsAt))) {
		return null;
	}
	return { date: match[1], time: match[2] };
}
