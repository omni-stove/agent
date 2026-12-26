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
	desk: Pick<StoreApprovalDesk, "nudge" | "abandon" | "gather" | "withdraw">;
	/**
	 * Whether the sweep may post for `approval`, i.e. approvals are not turned off where it was asked
	 * (`approvalsTurnedOff`); without it every approval is allowed.
	 */
	allowed?: (approval: Approval) => Promise<boolean>;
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
	/** Gatherings withdrawn and nudges dropped, as approvals were turned off where they were asked. */
	dropped: number;
	failed: number;
}

/**
 * Moves the approvals whose time came, for a periodic sweep: goes on gathering the materials a process stopped
 * gathering, ends those whose approver's card a process stopped posting, and posts the reminders and the requester's
 * notices that are due. One that fails is logged and does not stop the others.
 *
 * Where approvals were turned off since one was asked (`deps.allowed`), its gathering is withdrawn, so that no
 * excerpt of a document is posted there, and its nudge is taken without being posted; both are taken rather than
 * left, so that they do not fill every sweep's batch. Its approver can still decide it on the card.
 * A failure to read whether they are turned off keeps them on, as they were when it was asked.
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
		dropped: 0,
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
	const allowed = async (approval: Approval): Promise<boolean> => {
		if (deps.allowed === undefined) {
			return true;
		}
		try {
			return await deps.allowed(approval);
		} catch (error) {
			console.error(
				`could not read whether approvals are turned off for the approval ${approval.id}; moving it on`,
				error,
			);
			return true;
		}
	};

	await each(
		"left gathering",
		() => deps.store.gatheringDue({ now, before: idle, limit: gatherLimit }),
		async (approval) => {
			if (!(await allowed(approval))) {
				const outcome = await deps.desk.withdraw({
					id: approval.id,
					by: approval.requester,
				});
				return outcome.kind === "done" ? "dropped" : null;
			}
			return (await deps.desk.gather(approval.id)) === null
				? null
				: "gathered";
		},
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
			if (!(await allowed(approval))) {
				await deps.desk.nudge(approval, { silent: true });
				return "dropped";
			}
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
