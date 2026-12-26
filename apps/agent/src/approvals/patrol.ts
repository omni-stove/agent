import type { StoreApprovalDesk } from "./desk";
import type { ApprovalStore } from "./store";
import type { Approval } from "./types";

/** How many approvals of each kind one sweep takes up, so that one run stays within the Worker's subrequests. */
const PATROL_LIMIT = 20;
// One gathering takes dozens of Drive calls and a model's, so far fewer fit in one run.
const GATHER_PATROL_LIMIT = 2;

/**
 * How long after 送る an approval whose approver's card is not recorded is taken as left by a process that stopped:
 * posting one card takes seconds.
 */
export const APPROVAL_UNPOSTED_AFTER_MS = 10 * 60 * 1000;

/**
 * How long a gathering no process took up waits for the sweep: the reply that created or changed it takes it up at
 * once, and the sweep would otherwise race it.
 */
export const APPROVAL_GATHER_IDLE_MS = 2 * 60 * 1000;

/** What {@link patrolApprovals} works with. */
export interface ApprovalPatrolDeps {
	store: Pick<ApprovalStore, "nudgesDue" | "unposted" | "gatheringDue">;
	desk: Pick<StoreApprovalDesk, "nudge" | "abandon" | "gather">;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/** How many approvals of each kind to take up; defaults to {@link PATROL_LIMIT}. */
	limit?: number;
}

/** What one sweep did, for the log. */
export interface ApprovalPatrolReport {
	gathered: number;
	reminded: number;
	escalated: number;
	abandoned: number;
	failed: number;
}

/**
 * Moves the approvals whose time came, for a periodic sweep: goes on gathering the materials a process stopped
 * gathering, ends those whose approver's card a process stopped posting, and posts the reminders and the requester's
 * notices that are due. One that fails is logged and does not stop the others.
 *
 * @returns What it did, for the log.
 */
export async function patrolApprovals(
	deps: ApprovalPatrolDeps,
): Promise<ApprovalPatrolReport> {
	const now = (deps.now ?? Date.now)();
	const limit = deps.limit ?? PATROL_LIMIT;
	const gatherLimit = Math.min(limit, GATHER_PATROL_LIMIT);
	const idle = now - APPROVAL_GATHER_IDLE_MS;
	const report: ApprovalPatrolReport = {
		gathered: 0,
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
		"left gathering",
		() => deps.store.gatheringDue({ now, before: idle, limit: gatherLimit }),
		async (approval) =>
			(await deps.desk.gather(approval.id)) === null ? null : "gathered",
	);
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
