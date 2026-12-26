import { getAgentByName } from "agents";
import { discordGatewayFor } from "./agents/discord-gateway-handle";
import { INGRESS_NAME } from "./agents/ingress-name";
import { createApp, type Ingress, mailReplySettledListener } from "./app";
import { workersImapConnect } from "./imap/socket";
import { investigationJobsFor } from "./investigations/jobs";
import type { MailReplyPoster } from "./mail-replies/types";
import { mailReplyJobsFor } from "./mail-replies/worker";
import type { PlannerWebhook } from "./planner/types";
import { proposalJobsFor } from "./proposals/jobs";
import { runScheduled } from "./scheduled";
import type { AgentStatus } from "./status";
import type { Env } from "./types";

// Durable Object classes, including sub-agents, must be exported from the entry module for the runtime to find
// them. Nothing else is exported: the runtime takes every named export of the entry as an entrypoint.
export { ChatSdkStateAgent } from "agents/chat-sdk";
export { DiscordGateway } from "./agents/discord-gateway";
export { IngressAgent } from "./agents/ingress";
export { ThreadAgent } from "./agents/thread";

async function ingressFor(env: Env): Promise<Ingress> {
	const agent = await getAgentByName(env.INGRESS, INGRESS_NAME);
	return {
		fetch: (request) => agent.fetch(request),
		receivePlannerResult: (threadId: string, webhook: PlannerWebhook) =>
			agent.receivePlannerResult(threadId, webhook),
		receiveResult: (issue, envelope) => agent.receiveResult(issue, envelope),
		receiveGitHubEvent: (issue, event) =>
			agent.receiveGitHubEvent(issue, event),
		notifyStalledPullRequest: (notice) =>
			agent.notifyStalledPullRequest(notice),
		watchConflicts: (repo) => agent.watchConflicts(repo),
		postCardToChannel: (channel, card) =>
			agent.postCardToChannel(channel, card),
		deleteFromChannel: (channel, messageId) =>
			agent.deleteFromChannel(channel, messageId),
		postCardToThread: (threadId, card) =>
			agent.postCardToThread(threadId, card),
		postToThread: (threadId, markdown) =>
			agent.postToThread(threadId, markdown),
		postToChannel: (channel, markdown) =>
			agent.postToChannel(channel, markdown),
		runUnattended: (input) =>
			agent.runUnattended(input) as Promise<string | null>,
		takeApiTurn: (job) => agent.takeApiTurn(job),
		watchRuns: () => agent.watchRuns(),
		receiveSlackJoin: (payload) => agent.receiveSlackJoin(payload),
		checkChecklistLink: (user, kind) => agent.checkChecklistLink(user, kind),
		status: () => agent.status() as Promise<AgentStatus>,
	};
}

const app = createApp(ingressFor, { imapConnect: workersImapConnect });

export default {
	fetch: app.fetch,
	async scheduled(controller, env, ctx) {
		const ingress = () => getAgentByName(env.INGRESS, INGRESS_NAME);
		const mailPoster: MailReplyPoster = {
			postToChannel: async (channel, markdown) =>
				(await ingress()).postToChannel(channel, markdown),
			postToThread: async (threadId, markdown) =>
				(await ingress()).postToThread(threadId, markdown),
		};
		ctx.waitUntil(
			runScheduled(controller, {
				postOpenPullRequests: async () =>
					(
						await getAgentByName(env.INGRESS, INGRESS_NAME)
					).postOpenPullRequests(),
				postMergedPullRequests: async (window) =>
					(
						await getAgentByName(env.INGRESS, INGRESS_NAME)
					).postMergedPullRequests(window),
				keepDiscordGateway: async () => {
					await discordGatewayFor(env)?.ensureRunning();
				},
				patrolSurveys: async () => (await ingress()).patrolSurveys(),
				patrolChecklists: async () => (await ingress()).patrolChecklists(),
				patrolApprovals: async () => (await ingress()).patrolApprovals(),
				...proposalJobsFor(env),
				...investigationJobsFor(
					env,
					{
						post: async (threadId, markdown) =>
							(await ingress()).postToThread(threadId, markdown),
					},
					mailReplySettledListener(env, mailPoster, workersImapConnect),
				),
				...mailReplyJobsFor(env, mailPoster, {
					imapConnect: workersImapConnect,
				}),
			}),
		);
	},
} satisfies ExportedHandler<Env>;
