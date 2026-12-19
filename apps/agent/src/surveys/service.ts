import { platformOfThread } from "../chat/platforms";
import type { ToolGroup } from "../conversation/tool-groups";
import { slackPeopleFor } from "../people/slack";
import { disabledGroupsFor, type SettingsStore } from "../settings/store";
import type { ChatUser, Env } from "../types";
import { adminRosterFor, anyAdmin, rootAdminCheckFor } from "../users/admins";
import { StoreSurveyDesk } from "./desk";
import { patrolSurveys, type SurveyPatrolReport } from "./patrol";
import { ChatSurveyPoster, type SurveyChat } from "./poster";
import { SlackSurveyDirectory } from "./slack";
import { D1SurveyStore } from "./store";
import type { Survey } from "./types";

/** The tool group that turns questions off in a channel. */
export const SURVEYS_GROUP: ToolGroup = "surveys";

/** What the questions of the deployment are worked with, as {@link surveyServiceFor} builds them. */
export interface SurveyService {
	store: D1SurveyStore;
	desk: StoreSurveyDesk;
	/** Reads from Slack whom questions ask and people's names. */
	directory: SlackSurveyDirectory;
}

/**
 * Builds the questions' store, desk and Slack reader over the deployment: D1's `surveys`, Slack with `SLACK_BOT_TOKEN`
 * (`slackPeopleFor`), the agent's admins (`anyAdmin` over `rootAdminCheckFor` and `adminRosterFor`), posting through
 * `chat`. Used by the conversation's `survey` in a thread's Agent, by the cards' buttons and the answer modal in the
 * ingress Agent, and by the sweep.
 *
 * @param now Unix epoch milliseconds; defaults to `Date.now`.
 */
export function surveyServiceFor(
	env: Env,
	chat: SurveyChat,
	now: () => number = Date.now,
): SurveyService {
	const store = new D1SurveyStore(env.DB, now);
	const directory = new SlackSurveyDirectory(slackPeopleFor(env));
	const admins = anyAdmin(rootAdminCheckFor(env), adminRosterFor(env));
	const desk = new StoreSurveyDesk({
		store,
		poster: new ChatSurveyPoster({ chat, labels: directory }),
		names: directory,
		audience: directory,
		isAdmin: async (user: ChatUser) => {
			try {
				return await admins(user);
			} catch (error) {
				console.error(
					`could not read whether ${user.userId} is an admin; taking them as not one`,
					error,
				);
				return false;
			}
		},
		now,
	});
	return { store, desk, directory };
}

/**
 * Tells whether questions are turned off (the `surveys` group) where `survey` was asked or is posted: the channel of
 * its thread, or the channel its question card goes to.
 *
 * @throws If the settings cannot be read.
 */
export async function surveysTurnedOff(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	survey: Pick<Survey, "threadId" | "channelId">,
): Promise<boolean> {
	const asked =
		platformOfThread(survey.threadId)?.parseThreadId(survey.threadId)?.channel
			.channelId ?? null;
	const channels = [
		...new Set([
			...(asked === null ? [] : [asked]),
			survey.channelId,
		]),
	];
	const deployment = await settings.disabledTools();
	for (const channelId of channels) {
		const own = await settings.channelDisabledTools({
			platform: "slack",
			channelId,
		});
		if (disabledGroupsFor(deployment, own, "slack").has(SURVEYS_GROUP)) {
			return true;
		}
	}
	return false;
}

/**
 * Runs the sweep of the questions (`patrolSurveys`) over `service`. Reminders of a question asked or posted where
 * questions were turned off since are dropped; it is still closed at its deadline. A failure to read the settings
 * keeps the reminder, as it was allowed when the question was sent.
 *
 * @returns What the sweep did, for the log.
 */
export async function sweepSurveys(
	service: SurveyService,
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	now?: () => number,
): Promise<SurveyPatrolReport> {
	return patrolSurveys({
		store: service.store,
		desk: service.desk,
		remindersAllowed: async (survey) => {
			try {
				return !(await surveysTurnedOff(settings, survey));
			} catch (error) {
				console.error(
					`could not read whether questions are turned off for the survey ${survey.id}; reminding`,
					error,
				);
				return true;
			}
		},
		...(now === undefined ? {} : { now }),
	});
}
