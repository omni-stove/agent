import type { CardElement } from "chat";
import { Hono } from "hono";
import type { ChatChannel } from "../channels/resolver";
import {
	type ChannelBindingStore,
	channelBindingsFor,
} from "../channels/store";
import type { ChannelPost } from "../chat/ingress";
import { platformOfThread } from "../chat/platforms";
import {
	D1ThreadDirectory,
	type ThreadDirectory,
} from "../conversation/thread-directory";
import {
	localizedParentIssueBody,
	openParentIssue,
	PROPOSAL_LABEL,
} from "../github/parent-issue";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { usageLedgerFor } from "../metrics/ledger";
import { workflowUsage } from "../metrics/workflow-usage";
import { type SettingsStore, settingsStoreFor } from "../settings/store";
import type {
	ChannelBinding,
	Env,
	GitHubOperations,
	RepoName,
	UsageLedger,
} from "../types";
import { readSignedJson } from "../webhook-signature";
import { proposalCard, proposalSummary } from "./card";
import { channelsTakingProposals } from "./dispatch";
import { type ProposerRunLog, proposerRunLogFor } from "./runs";
import {
	MAX_UNANSWERED_PROPOSALS,
	type ProposalStore,
	proposalStoreFor,
} from "./store";
import type { ProposerWebhook } from "./types";
import { parseProposerWebhook } from "./validate";

/** Where proposer.yml posts its result (its `webhook-url`). */
export const PROPOSALS_WEBHOOK_PATH = "/webhooks/proposals";

/** The header proposer.yml signs its body in, as `sha256=<hex>`. */
export const PROPOSER_SIGNATURE_HEADER = "X-Proposer-Signature";

/** Posts a proposal's card where people answer it, and takes it back. */
export interface ProposalCardPoster {
	/**
	 * Posts `card` at the top level of `channel`, outside of any thread (`ChatIngress.postCardToChannel`).
	 *
	 * @returns The thread ID of the replies to the card, and the card's message ID for {@link retract}.
	 */
	post(channel: ChatChannel, card: CardElement): Promise<ChannelPost>;
	/** Deletes the card `messageId` that {@link post} posted to `channel` (`ChatIngress.deleteFromChannel`). */
	retract(channel: ChatChannel, messageId: string): Promise<void>;
}

/** What the webhook reaches outside of D1: GitHub as the App, and the chat platforms. */
export interface ProposalsWebhookConnections {
	github: GitHubOperations;
	poster: ProposalCardPoster;
}

/** Where the webhook reads and records, all in D1 by default (see {@link d1ProposalsWebhookStores}). */
export interface ProposalsWebhookStores {
	channels: Pick<ChannelBindingStore, "load">;
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">;
	proposals: Pick<ProposalStore, "record" | "unansweredCount">;
	runs: ProposerRunLog;
	threads: Pick<ThreadDirectory, "link">;
	ledger: UsageLedger;
}

/** Returns the {@link ProposalsWebhookStores} over the Worker's D1. */
export function d1ProposalsWebhookStores(env: Env): ProposalsWebhookStores {
	return {
		channels: channelBindingsFor(env),
		settings: settingsStoreFor(env),
		proposals: proposalStoreFor(env),
		runs: proposerRunLogFor(env),
		threads: new D1ThreadDirectory(env.DB),
		ledger: usageLedgerFor(env),
	};
}

const REPO = /^[^/\s]+\/[^/\s]+$/;

/**
 * The receiver of proposer.yml's webhook, `POST /webhooks/proposals`.
 *
 * It checks `X-Proposer-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`,
 * then the body against proposer-webhook.schema.json. A run (`repo` and `run_id`) already taken is answered as a
 * duplicate without doing anything; the run is recorded as taken (in D1's `proposer_runs`) before anything else.
 * A `failed` run is only logged. For a `succeeded` one, the proposals go to the first channel bound to `repo` (in
 * the order bound, `repo` compared case-insensitively) that has not turned the `proposals` tool group off, in that
 * channel's language, as many as keep the repo's unanswered proposals (`unansweredCount`) within
 * {@link MAX_UNANSWERED_PROPOSALS}; the rest are logged and dropped. For each proposal, in order:
 *
 * 1. its parent issue is opened with {@link PROPOSAL_LABEL} and without `planning` (`openParentIssue` with
 *    `startPlanner: false`), its body being the proposal and the files it touches;
 * 2. its card ({@link proposalCard}: the issue's link, the summary, 「採用」 and 「不採用」) is posted at the top level
 *    of the channel;
 * 3. it is recorded in D1's `proposals`, and the card's thread is linked to the issue in `threads`, so that replies
 *    there and the planner's result once adopted reach that thread;
 * 4. the issue's body is rewritten with the card thread's link, which did not exist when the issue was opened.
 *
 * A proposal that fails is logged and the rest are still posted; if its card could not be posted, its issue is
 * closed as not planned, and if it could not be recorded, its card is also deleted, so that no proposal is left
 * with a card no button works on, or without a card. Responses, all JSON:
 *
 * - 200 `{ status: "posted", posted, failed, skipped }`: the proposals were handled (counts of each; `skipped` are
 *   those over {@link MAX_UNANSWERED_PROPOSALS}).
 * - 200 `{ status: "duplicate" }`: the run's result was already taken; nothing is done.
 * - 200 `{ status: "failed" }`: the run failed; its `error` is logged and nothing is posted.
 * - 200 `{ status: "ignored" }`: no channel takes the repo's proposals (none bound, or all turned them off).
 * - 401: the signature is missing or wrong. 400: the body is not JSON, does not match the schema (with the
 *   violations in `errors`), or `repo` is not `owner/name`. 500: `AGENT_WEBHOOK_SECRET` is unset, the run could not
 *   be recorded, or the bindings, settings or unanswered proposals could not be read (nothing was created, and the
 *   run is not left taken).
 *
 * The body's `usage`, when there is one, is appended to `llm_usage` as a `proposer` row of `repo` and `run_id` just
 * before each 200 other than a duplicate and only then, so that a retry does not count the run twice. A proposal
 * that failed does not make the answer other than 200, as retrying would file the others again.
 *
 * Mount it on the Worker's app with `app.route("/", proposalsWebhook(connect))`.
 *
 * @param connect Returns the GitHub client and the card poster for the Worker's environment.
 * @param storesFor Returns where the webhook reads and records; defaults to D1 ({@link d1ProposalsWebhookStores}).
 */
export function proposalsWebhook(
	connect: (env: Env) => ProposalsWebhookConnections,
	storesFor: (env: Env) => ProposalsWebhookStores = d1ProposalsWebhookStores,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.post(PROPOSALS_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error(
				"AGENT_WEBHOOK_SECRET is not set; refusing proposer webhooks",
			);
			return c.json({ error: "the proposals webhook is not configured" }, 500);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: PROPOSER_SIGNATURE_HEADER,
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const result = parseProposerWebhook(body.value);
		if (!result.ok) {
			return c.json(
				{
					error: "the body does not match proposer-webhook.schema.json",
					errors: result.errors,
				},
				400,
			);
		}
		const webhook = result.webhook;
		if (!REPO.test(webhook.repo)) {
			return c.json(
				{ error: `repo ${JSON.stringify(webhook.repo)} is not owner/name` },
				400,
			);
		}
		const repo = webhook.repo as RepoName;
		const stores = storesFor(c.env);
		const run = { repo, runId: webhook.run_id };
		if (!(await stores.runs.claim(run))) {
			console.info(
				`proposals of ${repo}: the result of run ${webhook.run_id} was already taken; ignored`,
			);
			return c.json({ status: "duplicate" });
		}
		const recordUsage = async () => {
			if (webhook.usage === null) {
				return;
			}
			const record = workflowUsage(webhook.usage, {
				source: "proposer",
				threadId: null,
				repo,
				issueNumber: null,
				runId: webhook.run_id,
			});
			if (record !== null) {
				await stores.ledger.record(record);
			}
		};

		if (webhook.status === "failed") {
			console.warn(
				`the proposer of ${repo} failed (${webhook.run_url}): ${webhook.error}`,
			);
			await recordUsage();
			return c.json({ status: "failed" });
		}

		let channel: ChannelBinding | undefined;
		let room: number;
		try {
			const bound = (await stores.channels.load()).channels.filter(
				(binding) => binding.repo.toLowerCase() === repo.toLowerCase(),
			);
			[channel] = await channelsTakingProposals(stores.settings, bound);
			room =
				MAX_UNANSWERED_PROPOSALS -
				(await stores.proposals.unansweredCount(repo));
		} catch (error) {
			console.error(
				`proposals of ${repo}: reading the channel bindings, settings or unanswered proposals failed`,
				error,
			);
			await stores.runs.release(run);
			return c.json(
				{ error: "the channels of the repo could not be read" },
				500,
			);
		}
		if (channel === undefined) {
			console.info(
				`proposals of ${repo}: no channel takes them, ${webhook.proposals.length} ignored`,
			);
			await recordUsage();
			return c.json({ status: "ignored" });
		}

		const connections = connect(c.env);
		let posted = 0;
		let recorded = 0;
		let failed = 0;
		let skipped = 0;
		for (const proposal of webhook.proposals) {
			if (recorded >= room) {
				skipped++;
				console.warn(
					`proposals of ${repo}: ${MAX_UNANSWERED_PROPOSALS} are unanswered; 「${proposal.title}」 is not posted`,
				);
				continue;
			}
			try {
				await postProposal({
					...connections,
					stores,
					channel,
					proposal,
					runUrl: webhook.run_url,
					onRecorded: () => {
						recorded++;
					},
				});
				posted++;
			} catch (error) {
				failed++;
				console.error(
					`proposals of ${repo}: posting「${proposal.title}」failed`,
					error,
				);
			}
		}
		await recordUsage();
		return c.json({ status: "posted", posted, failed, skipped });
	});

	return app;
}

/**
 * Files one proposal and posts its card to `channel` (steps 1–4 of {@link proposalsWebhook}).
 *
 * @throws If the issue cannot be opened, the card cannot be posted (the issue is then closed as not planned), the
 *   proposal cannot be recorded (the card is then deleted and the issue closed as not planned), or it cannot be
 *   linked.
 */
async function postProposal(input: {
	github: GitHubOperations;
	poster: ProposalCardPoster;
	stores: ProposalsWebhookStores;
	channel: ChannelBinding;
	proposal: ProposerWebhook["proposals"][number];
	runUrl: string;
	onRecorded: () => void;
}): Promise<void> {
	const { github, channel, proposal } = input;
	const repo = channel.repo as RepoName;
	const locale: Locale = channel.locale ?? DEFAULT_LOCALE;
	const request = proposalRequest(proposal);
	// The card carries the issue's number, so the issue comes first and points at the run until the card exists.
	const issue = await openParentIssue(github, {
		repo,
		title: proposal.title,
		request,
		threadUrl: input.runUrl,
		startPlanner: false,
		labels: [PROPOSAL_LABEL],
		locale,
	});
	const at: ChatChannel = {
		platform: channel.platform,
		channelId: channel.channelId,
	};
	let card: ChannelPost;
	try {
		card = await input.poster.post(
			at,
			proposalCard(
				{
					repo,
					issueNumber: issue.number,
					url: issue.url,
					title: proposal.title,
					summary: proposalSummary(proposal.body),
					status: "proposed",
					decidedBy: null,
				},
				locale,
			),
		);
	} catch (error) {
		await closeOrphan(github, repo, issue.number);
		throw error;
	}
	const { threadId } = card;
	try {
		await input.stores.proposals.record({
			repo,
			issueNumber: issue.number,
			channel: at,
			threadId,
		});
	} catch (error) {
		await retractCard(input.poster, at, card, `${repo}#${issue.number}`);
		await closeOrphan(github, repo, issue.number);
		throw error;
	}
	input.onRecorded();
	await input.stores.threads.link({
		threadId,
		repo,
		issueNumber: issue.number,
	});
	const threadUrl = platformOfThread(threadId)?.parseThreadId(threadId)?.url;
	if (threadUrl === undefined) {
		return;
	}
	try {
		await github.updateIssueBody({
			repo,
			issue: issue.number,
			body: localizedParentIssueBody({ request, threadUrl, locale }),
		});
	} catch (error) {
		console.warn(
			`the proposal ${repo}#${issue.number} still links to the proposer's run instead of its card's thread`,
			error,
		);
	}
}

/** The request a proposal's parent issue carries: its body, and the files it touches when it names any. */
export function proposalRequest(
	proposal: ProposerWebhook["proposals"][number],
): string {
	const files =
		proposal.files.length === 0
			? ""
			: `\n\n触るファイル:\n${proposal.files.map((file) => `- \`${file}\``).join("\n")}`;
	return `${proposal.body.trim()}${files}`;
}

/** Deletes the card of a proposal that could not be recorded, whose buttons would only answer that it is unknown. */
async function retractCard(
	poster: ProposalCardPoster,
	channel: ChatChannel,
	card: ChannelPost,
	proposal: string,
): Promise<void> {
	try {
		await poster.retract(channel, card.messageId);
	} catch (error) {
		console.error(
			`the card of the unrecorded proposal ${proposal} (${card.threadId}) could not be deleted; delete it by hand`,
			error,
		);
	}
}

/** Closes the issue of a proposal whose card could not be posted or recorded, which no one could otherwise answer. */
async function closeOrphan(
	github: GitHubOperations,
	repo: RepoName,
	issueNumber: number,
): Promise<void> {
	try {
		await github.closeIssue({
			repo,
			issue: issueNumber,
			reason: "not_planned",
		});
	} catch (error) {
		console.error(
			`the proposal ${repo}#${issueNumber} has no card and could not be closed; close it by hand`,
			error,
		);
	}
}
