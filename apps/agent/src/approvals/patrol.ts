import type { StoreApprovalDesk } from "./desk";
import type { ApprovalStore } from "./store";
import type { Approval } from "./types";

/** How many approvals of each kind one sweep takes up, so that one run stays within the Worker's subrequests. */
const PATROL_LIMIT = 20;

/**
 * How long after 送る an approval whose approver's card is not recorded is taken as left by a process that stopped:
 * posting one card takes seconds.
 */
export const APPROVAL_UNPOSTED_AFTER_MS = 10 * 60 * 1000;

/** What {@link patrolApprovals} works with. */
export interface ApprovalPatrolDeps {
	store: Pick<ApprovalStore, "nudgesDue" | "unposted">;
	desk: Pick<StoreApprovalDesk, "nudge" | "abandon">;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/** How many approvals of each kind to take up; defaults to {@link PATROL_LIMIT}. */
	limit?: number;
}

/** What one sweep did, for the log. */
export interface ApprovalPatrolReport {
	reminded: number;
	escalated: number;
	abandoned: number;
	failed: number;
}

/**
 * Moves the approvals whose time came, for a periodic sweep: ends those whose approver's card a process stopped
 * posting, and posts the reminders and the requester's notices that are due. One that fails is logged and does not
 * stop the others.
 *
 * @returns What it did, for the log.
 */
export async function patrolApprovals(
	deps: ApprovalPatrolDeps,
): Promise<ApprovalPatrolReport> {
	const now = (deps.now ?? Date.now)();
	const limit = deps.limit ?? PATROL_LIMIT;
	const report: ApprovalPatrolReport = {
		reminded: 0,
		escalated: 0,
		abandoned: 0,
		failed: 0,
	};
	const each = async (
		what: string,
		read: () => Promise<Approval[]>,
		work: (approval: Approval) => Promise<keyof ApprovalPatrolReport | null>,
	) => {
		let approvals: Approval[];
		try {
			approvals = await read();
		} catch (error) {
			console.error(`could not read the approvals ${what}`, error);
			report.failed++;
			return;
		}
		for (const approval of approvals) {
			try {
				const done = await work(approval);
				if (done !== null) {
					report[done]++;
				}
			} catch (error) {
				console.error(`could not move on the approval ${approval.id}`, error);
				report.failed++;
			}
		}
	};

	await each(
		"left unposted",
		() =>
			deps.store.unposted({ before: now - APPROVAL_UNPOSTED_AFTER_MS, limit }),
		async (approval) =>
			(await deps.desk.abandon(approval)) === null ? null : "abandoned",
	);
	await each(
		"due to be nudged",
		() => deps.store.nudgesDue({ now, limit }),
		async (approval) => {
			switch (await deps.desk.nudge(approval)) {
				case "reminder":
					return "reminded";
				case "escalation":
					return "escalated";
				default:
					return null;
			}
		},
	);
	return report;
}
