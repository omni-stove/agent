import type { Platform } from "../types";
import {
	announce,
	type ChecklistDeps,
	checkConditions,
	finishRun,
	remindAssignee,
	reminderDay,
	startFromTemplate,
	templateAllowed,
	tellCompleted,
} from "./desk";
import { scheduledTime } from "./triggers";

/** How many checklists of each kind one sweep takes up, so that one run stays within the Worker's subrequests. */
const PATROL_LIMIT = 20;

/** What {@link patrolChecklists} works with. */
export interface ChecklistPatrolDeps extends ChecklistDeps {
	/** The platforms whose scheduled templates it starts. */
	platforms: readonly Platform[];
	/** How many checklists of each kind to take up; defaults to {@link PATROL_LIMIT}. */
	limit?: number;
}

/** What one sweep did, for the log. */
export interface ChecklistPatrolReport {
	scheduled: number;
	announced: number;
	autoCompleted: number;
	finished: number;
	told: number;
	reminded: number;
	failed: number;
}

/**
 * Moves the checklists on, for the sweep every five minutes: starts the scheduled ones whose time came (not where
 * checklists are turned off, `templateAllowed`), posts the
 * announcements no process began, completes the steps whose conditions are now met, finishes the checklists a process
 * stopped before finishing, tells of the completed ones no process began telling of, and reminds the assignees of their
 * steps due today or before, once a day on business days. What a process stopped midway is taken up from where it
 * stopped; what was recorded as posted is not posted again. A checklist that fails is logged and left for the next
 * sweep, and does not stop the others.
 *
 * @returns What it did.
 */
export async function patrolChecklists(
	deps: ChecklistPatrolDeps,
): Promise<ChecklistPatrolReport> {
	const now = (deps.now ?? Date.now)();
	const limit = deps.limit ?? PATROL_LIMIT;
	const report: ChecklistPatrolReport = {
		scheduled: 0,
		announced: 0,
		autoCompleted: 0,
		finished: 0,
		told: 0,
		reminded: 0,
		failed: 0,
	};
	const each = async <T>(
		what: string,
		read: () => Promise<readonly T[]>,
		name: (value: T) => string,
		work: (value: T) => Promise<number>,
		into: keyof ChecklistPatrolReport,
	) => {
		let values: readonly T[];
		try {
			values = await read();
		} catch (error) {
			console.error(`could not read the checklists ${what}`, error);
			report.failed++;
			return;
		}
		for (const value of values) {
			try {
				report[into] += await work(value);
			} catch (error) {
				console.error(`could not move on ${name(value)}`, error);
				report.failed++;
			}
		}
	};
	const count = (done: boolean) => (done ? 1 : 0);

	for (const platform of deps.platforms) {
		await each(
			"scheduled",
			() => deps.store.templatesByTrigger({ platform, kind: "schedule" }),
			(template) => `the checklist template ${template.id}`,
			async (template) => {
				if (template.trigger.kind !== "schedule") {
					return 0;
				}
				const at = scheduledTime(
					template.trigger.cron,
					template.triggerSince,
					now,
					template.timeZone,
				);
				if (at === null || !(await templateAllowed(deps, template))) {
					return 0;
				}
				const run = await startFromTemplate(deps, template, {
					kind: "schedule",
					at,
				});
				return count(run !== null);
			},
			"scheduled",
		);
	}
	await each(
		"not announced",
		() => deps.store.unannounced(limit),
		(run) => `the checklist ${run.id}`,
		async (run) => count(await announce(deps, run)),
		"announced",
	);
	await each(
		"waiting on conditions",
		() => deps.store.awaitingConditions(limit),
		(run) => `the checklist ${run.id}`,
		(run) => checkConditions(deps, run),
		"autoCompleted",
	);
	await each(
		"left unfinished",
		() => deps.store.finishable(limit),
		(run) => `the checklist ${run.id}`,
		async (run) => count(await finishRun(deps, run.id)),
		"finished",
	);
	await each(
		"not told of",
		() => deps.store.untold(limit),
		(run) => `the checklist ${run.id}`,
		async (run) => count(await tellCompleted(deps, run)),
		"told",
	);
	await each(
		"in their time zones",
		() => deps.store.activeTimeZones(),
		(zone) => `the reminders in ${zone}`,
		async (zone) => {
			const today = reminderDay(now, zone);
			if (today === null) {
				return 0;
			}
			let reminded = 0;
			for (const due of await deps.store.remindersDue({
				timeZone: zone,
				today,
				limit,
			})) {
				try {
					reminded += count(await remindAssignee(deps, { ...due, today }));
				} catch (error) {
					console.error(
						`could not remind ${due.assigneeId} of the checklist ${due.runId}`,
						error,
					);
					report.failed++;
				}
			}
			return reminded;
		},
		"reminded",
	);
	return report;
}
