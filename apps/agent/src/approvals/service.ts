import { platformOfThread } from "../chat/platforms";
import {
	anthropicMessages,
	type MessagesClient,
} from "../conversation/conversation";
import type { ToolGroup } from "../conversation/tool-groups";
import {
	type DocumentSearchDeps,
	searchDocuments,
} from "../document-search/search";
import { documentFoldersFor } from "../document-search/store";
import { googleAccessTokensFor } from "../google/credentials";
import { DEFAULT_LOCALE } from "../i18n/locale";
import { usageLedgerFor } from "../metrics/ledger";
import { type SlackPeople, slackPeopleFor } from "../people/slack";
import { disabledGroupsFor, type SettingsStore } from "../settings/store";
import type { Env, UsageLedger } from "../types";
import { StoreApprovalDesk } from "./desk";
import { gatherApprovalEvidence } from "./evidence";
import {
	AnthropicApprovalEvidenceModel,
	type ApprovalEvidenceModel,
} from "./evidence-model";
import { type ApprovalPatrolReport, patrolApprovals } from "./patrol";
import { type ApprovalChat, ChatApprovalPoster } from "./poster";
import { D1ApprovalStore } from "./store";
import type { Approval, SlackNameReader } from "./types";

/** The tool group that turns approvals, and the document folders they search, off in a channel. */
export const APPROVALS_GROUP: ToolGroup = "approvals";

/** What the approvals of the deployment are worked with, as {@link approvalServiceFor} builds them. */
export interface ApprovalService {
	store: D1ApprovalStore;
	/** Moves approvals, gathering their materials from the registered folders and the past approvals. */
	desk: StoreApprovalDesk;
	/** Looks up approvers' names in Slack. */
	people: SlackPeople;
	/** Reads the requester's and the approver's display names from Slack. */
	names: SlackNameReader;
}

/** What {@link approvalServiceFor} takes besides the env and the chat; each defaults to the deployment's. */
export interface ApprovalServiceOptions {
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/** Calls the Messages API for the materials; defaults to `ANTHROPIC_API_KEY`'s. */
	messages?: MessagesClient;
	/** Where the materials' tokens are recorded; defaults to D1's `llm_usage`. */
	ledger?: UsageLedger;
	/** Reads the materials' requests and candidates; defaults to {@link AnthropicApprovalEvidenceModel}. */
	model?: ApprovalEvidenceModel;
	/** Searches the registered folders; defaults to Drive with D1's folders and the requesters' Google links. */
	documents?: DocumentSearchDeps;
	/** Looks up people in Slack; defaults to `slackPeopleFor(env)`. */
	people?: SlackPeople;
}

/**
 * Builds the approvals' store and desk over the deployment: D1's `approvals`, Slack with `SLACK_BOT_TOKEN`
 * (`slackPeopleFor`), the materials gathered from the Slack folders an admin registered (`document_folder`), searched
 * with the requester's Google link, and from the past approvals, read by the model on `ANTHROPIC_API_KEY`, posting
 * through `chat`. Used by the conversation's `approval` in a thread's Agent, and by the cards' buttons, the decision
 * modal and the sweep in the ingress Agent.
 */
export function approvalServiceFor(
	env: Env,
	chat: ApprovalChat,
	options: ApprovalServiceOptions = {},
): ApprovalService {
	const now = options.now ?? Date.now;
	const store = new D1ApprovalStore(env.DB, now);
	const people = options.people ?? slackPeopleFor(env);
	const names: SlackNameReader = {
		names: async (userIds) => {
			const profiles = await people.profiles(userIds);
			return new Map(
				[...profiles].map(([userId, profile]) => [userId, profile.name]),
			);
		},
	};
	const documents: DocumentSearchDeps = options.documents ?? {
		folders: documentFoldersFor(env, "slack", now),
		tokens: googleAccessTokensFor(env, { now, locale: () => DEFAULT_LOCALE }),
	};
	let model: ApprovalEvidenceModel | undefined = options.model;
	const desk = new StoreApprovalDesk({
		store,
		poster: new ChatApprovalPoster(chat),
		names,
		gatherer: (approval) => {
			model ??= new AnthropicApprovalEvidenceModel({
				messages: options.messages ?? anthropicMessages(env.ANTHROPIC_API_KEY),
				ledger: options.ledger ?? usageLedgerFor(env),
			});
			return gatherApprovalEvidence(
				{
					searchDocuments: (input) => searchDocuments(documents, input),
					approvals: store,
					model,
				},
				approval,
			);
		},
		now,
	});
	return { store, desk, people, names };
}

/**
 * Tells whether approvals are turned off (the `approvals` group) in the channel `approval` was asked in: by the
 * channel's own setting, or else by the deployment's.
 *
 * @throws If the settings cannot be read.
 */
export async function approvalsTurnedOff(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	approval: Pick<Approval, "threadId">,
): Promise<boolean> {
	const channel = platformOfThread(approval.threadId)?.parseThreadId(
		approval.threadId,
	)?.channel;
	if (channel === undefined) {
		return false;
	}
	const [deployment, own] = await Promise.all([
		settings.disabledTools(),
		settings.channelDisabledTools(channel),
	]);
	return disabledGroupsFor(deployment, own, channel.platform).has(
		APPROVALS_GROUP,
	);
}

/**
 * Runs the sweep of the approvals (`patrolApprovals`) over `service`, dropping what it would post for an approval asked
 * where approvals were turned off since (`approvalsTurnedOff`).
 *
 * @returns What the sweep did, for the log.
 */
export async function sweepApprovals(
	service: ApprovalService,
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	now?: () => number,
): Promise<ApprovalPatrolReport> {
	return patrolApprovals({
		store: service.store,
		desk: service.desk,
		allowed: async (approval) =>
			!(await approvalsTurnedOff(settings, approval)),
		...(now === undefined ? {} : { now }),
	});
}
