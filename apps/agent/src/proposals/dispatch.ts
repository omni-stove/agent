import type { ChatChannel } from "../channels/resolver";
import type { ToolGroup } from "../conversation/tool-groups";
import { disabledGroupsFor, type SettingsStore } from "../settings/store";
import type { ChannelBinding, GitHubOperations, RepoName } from "../types";
import { MAX_UNANSWERED_PROPOSALS, type ProposalStore } from "./store";

/** The caller workflow omni-stove/.github's `install.sh --proposer` writes, which the agent dispatches. */
export const PROPOSER_WORKFLOW = "proposer.yml";

/** The tool group whose being off in a channel keeps the proposals from it. */
export const PROPOSALS_GROUP: ToolGroup = "proposals";

/** What {@link dispatchProposers} did with each repo bound to a channel, for the log. */
export interface ProposerDispatchReport {
	/** Repos whose proposer was dispatched. */
	dispatched: RepoName[];
	/** Repos skipped because every channel bound to them turned the `proposals` group off. */
	disabled: RepoName[];
	/** Repos skipped because {@link MAX_UNANSWERED_PROPOSALS} of their proposals are still unanswered. */
	full: RepoName[];
	/** Repos skipped because they have no `proposer.yml` caller (GitHub answered 404); each is logged. */
	noWorkflow: RepoName[];
	/** Repos whose settings, proposals or dispatch failed; each is logged. */
	failed: RepoName[];
}

/**
 * Dispatches each bound repo's `proposer.yml` (`workflow_dispatch`) once, so that its proposals come back to
 * `POST /webhooks/proposals`. No model is involved.
 *
 * Run by the Worker's weekday-morning Cron Trigger. A repo bound to several channels is dispatched once, unless
 * every one of those channels has the `proposals` tool group off (`disabledGroupsFor`, the channel's own settings or
 * else the deployment's). A repo with {@link MAX_UNANSWERED_PROPOSALS} proposals still `proposed` or `rejecting`
 * (`unansweredCount`) is skipped, as is
 * one without the caller (logged). A repo that fails is logged and the others are still dispatched.
 *
 * @param deps `channels` are the channel bindings, in the order they were bound; `settings` reads the tool groups
 *   turned off; `store` counts the unanswered proposals.
 * @returns What was done with each repo.
 */
export async function dispatchProposers(deps: {
	github: Pick<GitHubOperations, "dispatchWorkflow">;
	channels: readonly ChannelBinding[];
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">;
	store: Pick<ProposalStore, "unansweredCount">;
}): Promise<ProposerDispatchReport> {
	const report: ProposerDispatchReport = {
		dispatched: [],
		disabled: [],
		full: [],
		noWorkflow: [],
		failed: [],
	};
	for (const [repo, channels] of channelsByRepo(deps.channels)) {
		try {
			if (!(await proposalsOnInAny(deps.settings, channels))) {
				report.disabled.push(repo);
				continue;
			}
			const unanswered = await deps.store.unansweredCount(repo);
			if (unanswered >= MAX_UNANSWERED_PROPOSALS) {
				report.full.push(repo);
				continue;
			}
			const dispatched = await deps.github.dispatchWorkflow({
				repo,
				workflow: PROPOSER_WORKFLOW,
				inputs: {},
			});
			if (dispatched === "no_workflow") {
				console.warn(
					`${repo} has no ${PROPOSER_WORKFLOW} caller that takes workflow_dispatch; no proposals for it`,
				);
				report.noWorkflow.push(repo);
				continue;
			}
			report.dispatched.push(repo);
		} catch (error) {
			report.failed.push(repo);
			console.error(`dispatching the proposer of ${repo} failed`, error);
		}
	}
	return report;
}

/**
 * Returns the channels of `bindings` that take the proposals of their repo: those without the `proposals` group
 * off, in the order given.
 *
 * @throws If the settings cannot be read.
 */
export async function channelsTakingProposals(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	bindings: readonly ChannelBinding[],
): Promise<ChannelBinding[]> {
	if (bindings.length === 0) {
		return [];
	}
	const deployment = await settings.disabledTools();
	const taking: ChannelBinding[] = [];
	for (const binding of bindings) {
		const channel: ChatChannel = {
			platform: binding.platform,
			channelId: binding.channelId,
		};
		const off = disabledGroupsFor(
			deployment,
			await settings.channelDisabledTools(channel),
			binding.platform,
		);
		if (!off.has(PROPOSALS_GROUP)) {
			taking.push(binding);
		}
	}
	return taking;
}

async function proposalsOnInAny(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	channels: readonly ChannelBinding[],
): Promise<boolean> {
	return (await channelsTakingProposals(settings, channels)).length > 0;
}

/**
 * Groups `bindings` by repo, compared case-insensitively as GitHub does, keeping the spelling and the order of the
 * first binding of each.
 */
function channelsByRepo(
	bindings: readonly ChannelBinding[],
): Map<RepoName, ChannelBinding[]> {
	const spelling = new Map<string, RepoName>();
	const grouped = new Map<RepoName, ChannelBinding[]>();
	for (const binding of bindings) {
		const key = binding.repo.toLowerCase();
		let repo = spelling.get(key);
		if (repo === undefined) {
			repo = binding.repo as RepoName;
			spelling.set(key, repo);
			grouped.set(repo, []);
		}
		grouped.get(repo)?.push(binding);
	}
	return grouped;
}
