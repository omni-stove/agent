import { inviteToSlackChannel } from "../channels/create";
import { botIdentity } from "../chat/slack-team";
import type { ToolGroup } from "../conversation/tool-groups";
import { type SlackPeople, slackPeopleFor } from "../people/slack";
import { disabledGroupsFor, type SettingsStore } from "../settings/store";
import type { ChatUser, Env, Platform } from "../types";
import {
	type AdminCheck,
	adminRosterFor,
	anyAdmin,
	rootAdminCheckFor,
} from "../users/admins";
import {
	type ChecklistConditionReport,
	type ChecklistDeps,
	type ChecklistStartReport,
	checkConditionsOf,
	startChecklists,
} from "./desk";
import { D1ChecklistDraftStore } from "./drafts";
import {
	type IgnoredJoinReason,
	readSlackJoin,
	type SlackJoinDeps,
	slackUserReader,
} from "./events";
import { type ChecklistPatrolReport, patrolChecklists } from "./patrol";
import { d1ConditionCheck } from "./ports";
import {
	type ChecklistChat,
	type ChecklistNameReader,
	SlackChecklistPoster,
} from "./slack";
import { D1ChecklistStore } from "./store";
import type { ChecklistCondition } from "./types";

/** The tool group that turns checklists off in a channel. */
export const CHECKLISTS_GROUP: ToolGroup = "checklists";

/** What the checklists of the deployment are worked with, as {@link checklistServiceFor} builds them. */
export interface ChecklistService {
	/** What the flow (src/checklists/desk.ts) works with: the store, the poster, the conditions and the settings. */
	deps: ChecklistDeps;
	store: D1ChecklistStore;
	drafts: D1ChecklistDraftStore;
	poster: SlackChecklistPoster;
	/** Looks up names in Slack. */
	people: SlackPeople;
	/** Reads people's display names from Slack. */
	names: ChecklistNameReader;
	admins: AdminCheck;
}

/**
 * Builds the checklists' store, drafts, poster and checks over the deployment: D1's `checklist_*` tables, Slack with
 * `SLACK_BOT_TOKEN` (`slackPeopleFor`, `inviteToSlackChannel`), the agent's admins (`anyAdmin`), the GitHub and Google
 * links in D1 and Slack's channel members for the conditions (`d1ConditionCheck`), and the tool groups turned off
 * (`checklistsTurnedOff`), posting through `chat`. Used by the conversation's `checklist` in a thread's Agent, and by
 * the cards' buttons, the join events, the links and the sweep in the ingress Agent.
 *
 * @param now Unix epoch milliseconds; defaults to `Date.now`.
 */
export function checklistServiceFor(
	env: Env,
	chat: ChecklistChat,
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	now: () => number = Date.now,
): ChecklistService {
	const store = new D1ChecklistStore(env.DB, now);
	const drafts = new D1ChecklistDraftStore(env.DB, now);
	const people = slackPeopleFor(env);
	const token = env.SLACK_BOT_TOKEN ?? "";
	const poster = new SlackChecklistPoster({
		chat,
		invite: ({ channelId, userId }) =>
			inviteToSlackChannel(channelId, userId, token, (input, init) =>
				fetch(input, init),
			),
	});
	const names: ChecklistNameReader = async (userIds) => {
		const profiles = await people.profiles(userIds);
		return new Map(
			[...profiles].map(([userId, profile]) => [userId, profile.name]),
		);
	};
	return {
		deps: {
			store,
			poster,
			conditionMet: d1ConditionCheck(env.DB, ({ user, channelId }) =>
				people.isMember(channelId, user.userId),
			),
			allows: async (input) => !(await checklistsTurnedOff(settings, input)),
			now,
		},
		store,
		drafts,
		poster,
		people,
		names,
		admins: anyAdmin(rootAdminCheckFor(env), adminRosterFor(env)),
	};
}

/**
 * Tells whether checklists are turned off (the `checklists` group) in any of `channelIds` of `platform`: by the
 * channel's own setting, or else by the deployment's.
 *
 * @throws If the settings cannot be read.
 */
export async function checklistsTurnedOff(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	input: { platform: Platform; channelIds: readonly string[] },
): Promise<boolean> {
	const deployment = await settings.disabledTools();
	for (const channelId of new Set(input.channelIds)) {
		const own = await settings.channelDisabledTools({
			platform: input.platform,
			channelId,
		});
		if (
			disabledGroupsFor(deployment, own, input.platform).has(CHECKLISTS_GROUP)
		) {
			return true;
		}
	}
	return false;
}

/** What {@link receiveSlackJoin} did, for the log. */
export type SlackJoinReport =
	| { kind: "ignored"; reason: IgnoredJoinReason }
	| {
			kind: "started";
			started: number[];
			failed: number;
			/** The steps a join of a channel completed, for `member_joined_channel`. */
			conditions?: ChecklistConditionReport;
	  };

/**
 * Takes a `team_join` or `member_joined_channel` callback of Slack's Events API (`readSlackJoin`): starts the
 * checklists it triggers (`startChecklists`), and, for a channel, completes the steps of the person who joined that
 * wait for them to be in it (`checkConditionsOf`). The same callback taken twice starts each checklist once.
 *
 * @param join Who the bot is and Slack's users; defaults to `auth.test` and `users.info` with `SLACK_BOT_TOKEN`.
 * @returns What it did.
 * @throws When Slack cannot be read to tell who joined, or the templates cannot be read.
 */
export async function receiveSlackJoin(
	service: Pick<ChecklistService, "deps">,
	payload: unknown,
	join: SlackJoinDeps,
): Promise<SlackJoinReport> {
	const reading = await readSlackJoin(payload, join);
	if (reading.kind === "ignored") {
		return reading;
	}
	const { event } = reading;
	const report: ChecklistStartReport = await startChecklists(service.deps, {
		platform: "slack",
		event,
	});
	const started = report.started.map((run) => run.id);
	if (event.kind !== "member_joined_channel") {
		return { kind: "started", started, failed: report.failed };
	}
	let conditions: ChecklistConditionReport;
	try {
		conditions = await checkConditionsOf(service.deps, {
			user: { platform: "slack", userId: event.userId },
			kind: "channel",
			channelId: event.channelId,
		});
	} catch (error) {
		console.error(
			`could not complete the steps waiting for ${event.userId} to join ${event.channelId}`,
			error,
		);
		conditions = { completed: 0, failed: 1 };
	}
	return { kind: "started", started, failed: report.failed, conditions };
}

/** Builds the {@link SlackJoinDeps} of the deployment: `auth.test` and `users.info` with `SLACK_BOT_TOKEN`. */
export function slackJoinDepsFor(
	env: Pick<Env, "SLACK_BOT_TOKEN">,
): SlackJoinDeps {
	const token = env.SLACK_BOT_TOKEN ?? "";
	return {
		identity: async () => {
			if (token === "") {
				throw new Error("SLACK_BOT_TOKEN is not set");
			}
			return botIdentity(token);
		},
		user: slackUserReader(token),
	};
}

/**
 * Completes, without waiting for the sweep, the steps of `user` that their link of `kind` (their GitHub login or
 * Google account) completes (`checkConditionsOf`).
 *
 * @returns What it did.
 */
export async function checklistLinked(
	service: Pick<ChecklistService, "deps">,
	input: {
		user: ChatUser;
		kind: Exclude<ChecklistCondition["kind"], "channel">;
	},
): Promise<ChecklistConditionReport> {
	return checkConditionsOf(service.deps, input);
}

/**
 * Runs the sweep of the checklists (`patrolChecklists`) on Slack, where they are kept: the scheduled ones whose time
 * came, the announcements and completions left midway, the steps whose conditions are now met, and the reminders.
 *
 * @returns What the sweep did, for the log.
 */
export async function sweepChecklists(
	service: Pick<ChecklistService, "deps">,
): Promise<ChecklistPatrolReport> {
	return patrolChecklists({ ...service.deps, platforms: ["slack"] });
}
