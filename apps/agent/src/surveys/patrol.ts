import type { StoreSurveyDesk } from "./desk";
import type { SurveyStore } from "./store";
import type { Survey } from "./types";

/** How many questions of each kind one sweep takes up, so that one run stays within the Worker's subrequests. */
const PATROL_LIMIT = 20;

/** What {@link patrolSurveys} works with. */
export interface SurveyPatrolDeps {
	store: SurveyStore;
	desk: Pick<StoreSurveyDesk, "close" | "remind" | "resume">;
	/**
	 * Whether the question may be reminded of now: `false` when questions are turned off in the channel it was asked
	 * in. Its reminder is then dropped; it is still closed at its deadline.
	 */
	remindersAllowed: (survey: Survey) => Promise<boolean>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/** How many questions of each kind to take up; defaults to {@link PATROL_LIMIT}. */
	limit?: number;
}

/** What one sweep did: how many questions it moved on of each kind, and how many failed. */
export interface SurveyPatrolReport {
	resumed: number;
	closed: number;
	reminded: number;
	/** Reminders dropped because questions are turned off where they were asked. */
	skipped: number;
	failed: number;
}

/**
 * Moves the questions on whose time came, for the sweep every five minutes: finishes those a process left midway
 * (sending or closing), closes those past their deadline or answered by everyone still asked, and sends the reminders
 * that are due. A question that fails is logged and left for the next sweep, and does not stop the others.
 *
 * @returns What it did, for the log.
 */
export async function patrolSurveys(
	deps: SurveyPatrolDeps,
): Promise<SurveyPatrolReport> {
	const now = (deps.now ?? Date.now)();
	const limit = deps.limit ?? PATROL_LIMIT;
	const report: SurveyPatrolReport = {
		resumed: 0,
		closed: 0,
		reminded: 0,
		skipped: 0,
		failed: 0,
	};
	const each = async (
		what: string,
		read: () => Promise<Survey[]>,
		work: (survey: Survey) => Promise<keyof SurveyPatrolReport | null>,
	) => {
		let surveys: Survey[];
		try {
			surveys = await read();
		} catch (error) {
			console.error(`could not read the surveys ${what}`, error);
			report.failed++;
			return;
		}
		for (const survey of surveys) {
			try {
				const done = await work(survey);
				if (done !== null) {
					report[done]++;
				}
			} catch (error) {
				console.error(`could not move on the survey ${survey.id}`, error);
				report.failed++;
			}
		}
	};
	// Each says why it closes, as a question read here may have its deadline moved later or people added before it does.
	const close =
		(why: { deadlineBy: number } | { allAnswered: true }) =>
		async (survey: Survey) => {
			const outcome = await deps.desk.close({
				id: survey.id,
				by: null,
				...why,
			});
			return outcome.kind === "done" ? "closed" : null;
		};

	await each(
		"left midway",
		() => deps.store.stalled({ now, limit }),
		async (survey) =>
			(await deps.desk.resume(survey)) === null ? null : "resumed",
	);
	await each(
		"past their deadline",
		() => deps.store.pastDeadline({ now, limit }),
		close({ deadlineBy: now }),
	);
	await each(
		"answered by everyone",
		() => deps.store.allAnswered({ now, limit }),
		close({ allAnswered: true }),
	);
	await each(
		"due to be reminded",
		() => deps.store.remindersDue({ now, limit }),
		async (survey) => {
			if (!(await deps.remindersAllowed(survey))) {
				return (await deps.store.markReminded(survey.id)) ? "skipped" : null;
			}
			return (await deps.desk.remind(survey.id)) ? "reminded" : null;
		},
	);
	return report;
}
