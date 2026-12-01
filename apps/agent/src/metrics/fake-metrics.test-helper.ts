import type {
	LlmUsage,
	RequestEvent,
	RequestEventLog,
	UsageLedger,
} from "../types";

/**
 * In-memory {@link UsageLedger} and {@link RequestEventLog} for tests of the code that records metrics.
 *
 * Pass `usageLedger` and `eventLog` to the code under test; `usages` and `events` then hold what it recorded, in
 * order. Setting `failing` makes every record be dropped as the D1 implementations drop a failed one, so that a
 * test can check the caller goes on regardless.
 */
export function fakeMetrics(): {
	usageLedger: UsageLedger;
	eventLog: RequestEventLog;
	usages: LlmUsage[];
	events: RequestEvent[];
	failing: boolean;
} {
	const metrics = {
		usages: [] as LlmUsage[],
		events: [] as RequestEvent[],
		failing: false,
		usageLedger: {
			record: async (usage: LlmUsage) => {
				if (!metrics.failing) {
					metrics.usages.push(usage);
				}
			},
		},
		eventLog: {
			record: async (event: RequestEvent) => {
				if (!metrics.failing) {
					metrics.events.push(event);
				}
			},
		},
	};
	return metrics;
}
