import { channelBindingsFor } from "../channels/store";
import { gitHubClientFor } from "../github/client";
import { DEFAULT_LOCALE, type LocaleSource } from "../i18n/locale";
import type { ScheduledJobs } from "../scheduled";
import { settingsStoreFor } from "../settings/store";
import type { Env } from "../types";
import { dispatchProposers, type ProposerDispatchReport } from "./dispatch";
import { expireProposals, type ProposalExpiryReport } from "./expire";
import { proposalStoreFor } from "./store";

// What GitHub refuses here is only logged; no thread reads it, so it has no reader's language to follow.
const LOGGED_REASONS_LOCALE: LocaleSource = () => DEFAULT_LOCALE;

/**
 * Returns the weekday-morning proposal jobs of the Cron Trigger over the Worker's D1 and the agent App, each of
 * which logs what it did:
 *
 * - `expireProposals` closes the proposals left unanswered for 7 days ({@link expireProposals}).
 * - `dispatchProposers` dispatches proposer.yml on each repo bound to a channel that takes proposals
 *   ({@link dispatchProposers}).
 *
 * Pass them to `runScheduled` with the other jobs from the Worker's `scheduled` handler. Neither needs the ingress
 * Agent: the proposals come back to `POST /webhooks/proposals`, which posts their cards through it.
 *
 * @throws From each job, if D1 or the channel bindings cannot be read.
 */
export function proposalJobsFor(
	env: Env,
): Pick<ScheduledJobs, "expireProposals" | "dispatchProposers"> {
	return {
		async expireProposals(): Promise<ProposalExpiryReport> {
			const report = await expireProposals({
				github: gitHubClientFor(env, LOGGED_REASONS_LOCALE),
				store: proposalStoreFor(env),
			});
			console.log(
				`proposals: ${report.expired.length} expired, ${report.failed.length} could not be closed`,
			);
			return report;
		},
		async dispatchProposers(): Promise<ProposerDispatchReport> {
			const report = await dispatchProposers({
				github: gitHubClientFor(env, LOGGED_REASONS_LOCALE),
				channels: (await channelBindingsFor(env).load()).channels,
				settings: settingsStoreFor(env),
				store: proposalStoreFor(env),
			});
			console.log(`proposers: ${JSON.stringify(report)}`);
			return report;
		},
	};
}
