import type { ChatUser } from "../types";
import type {
	ChecklistCondition,
	ChecklistPost,
	ChecklistRun,
	ChecklistRunItem,
} from "./types";

/**
 * Posts what a checklist tells people on its platform. The flow (src/checklists/desk.ts) records each post before
 * making it and undoes the record when a method throws, so a method is called once per post; one that throws after
 * the post was made may have it posted again on the next sweep.
 */
export interface ChecklistPoster {
	/**
	 * Announces that `run` started, with its steps, in its public channel; the steps without a condition carry a button
	 * their assignee completes them with.
	 *
	 * @returns The post, under which the reminders and the completion are posted.
	 */
	postStarted(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<ChecklistPost>;
	/**
	 * Tells `assigneeId` of their steps of `run` that are due on or before `today` (`YYYY-MM-DD` in the run's zone) and
	 * not done. Called at most once a day for each step.
	 */
	remind(input: {
		run: ChecklistRun;
		assigneeId: string;
		items: readonly ChecklistRunItem[];
		today: string;
	}): Promise<void>;
	/** Tells that every step of `run` is done. */
	postCompleted(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<void>;
	/**
	 * Rewrites the announcement of `run`, which is posted (`run.startPost`), to show its steps and its status as they
	 * now are. Called after each change; a poster without it leaves the announcement as it was posted.
	 */
	refresh?(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<void>;
}

/**
 * Tells whether `user` meets `condition`, which completes a step of theirs without a button.
 *
 * @throws When it cannot tell; the step is then left for the next sweep.
 */
export type ChecklistConditionCheck = (
	condition: ChecklistCondition,
	user: ChatUser,
) => Promise<boolean>;

/**
 * Builds the {@link ChecklistConditionCheck} that reads the GitHub registrations (`user_links`) and the Google links
 * (`google_links`) from D1, and asks `inChannel` whether a person is in a channel, which only the platform knows.
 */
export function d1ConditionCheck(
	db: D1Database,
	inChannel: (input: { user: ChatUser; channelId: string }) => Promise<boolean>,
): ChecklistConditionCheck {
	return async (condition, user) => {
		switch (condition.kind) {
			case "github":
				return linked(db, "user_links", user);
			case "google":
				return linked(db, "google_links", user);
			case "channel":
				return inChannel({ user, channelId: condition.channelId });
		}
	};
}

async function linked(
	db: D1Database,
	table: "user_links" | "google_links",
	user: ChatUser,
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 AS linked FROM ${table} WHERE platform = ? AND user_id = ?`,
		)
		.bind(user.platform, user.userId)
		.first<{ linked: number }>();
	return row !== null;
}
