import { Hono } from "hono";
import { gitHubClientFor } from "../github/client";
import { DEFAULT_LOCALE } from "../i18n/locale";
import { usageLedgerFor } from "../metrics/ledger";
import { type RunArtifacts, readRunUsage } from "../metrics/run-usage";
import { workflowUsage } from "../metrics/workflow-usage";
import { D1IssueThreadLookup } from "../notify/issue-links";
import { D1RunLedger } from "../notify/runs";
import { D1StallNoticeLog, type StallNoticeLog } from "../pulls/stall-notices";
import { linkedIssues } from "../results/webhook";
import type {
	Env,
	GitHubEventReceiver,
	GitHubOperations,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
	RunLedger,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
	UsageLedger,
} from "../types";
import { readSignedJson } from "../webhook-signature";
import { readBotComment } from "./bot-comments";
import {
	type AppEvent,
	parseRunName,
	readAppEvent,
	workflowOfLabel,
} from "./payload";

/** Where the agent App's webhook is delivered (the App's Webhook URL). */
export const GITHUB_WEBHOOK_PATH = "/webhooks/github";

/** What the GitHub webhook reads from GitHub as the agent App. */
export interface AppGitHub
	extends Pick<GitHubOperations, "listClosingIssues" | "pullRequestsOfCommit">,
		RunArtifacts {
	/** The App's own login as a webhook `sender` (`<slug>[bot]`), see `GitHubClient.appBotLogin`. */
	appBotLogin(): Promise<string>;
}

/** What {@link githubWebhook} needs besides the receiver; each defaults to the environment's own. */
export interface GitHubWebhookDeps {
	/** Defaults to D1's `runs`. */
	ledgerFor?: (env: Env) => RunLedger;
	/** Defaults to D1's `issue_links` and `threads`. */
	lookupFor?: (env: Env) => IssueThreadLookup;
	/** Defaults to the agent App's `GitHubClient`. */
	githubFor?: (env: Env) => AppGitHub;
	/** Defaults to D1's `stall_notices`. */
	stallNoticesFor?: (env: Env) => StallNoticeLog;
	/** Defaults to D1's `llm_usage`. */
	usageFor?: (env: Env) => UsageLedger;
}

/** The JSON a handled event answers with, and its status. */
type Outcome =
	| { status: 200; body: { status: "delivered" | "recorded" | "ignored" } }
	| { status: 500; body: { error: string } };

/**
 * The receiver of the agent App's webhook, `POST /webhooks/github`.
 *
 * It checks `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body, keyed with GITHUB_WEBHOOK_SECRET>`,
 * reads the event named by `X-GitHub-Event`, and acts on the ones about an issue the agent filed (in D1's
 * `issue_links` or `threads`):
 *
 * - `workflow_run` `requested` / `in_progress` / `completed`: the workflow and issue are read from
 *   `display_title` (the caller's `run-name`, `issue-worker #12 implementation`, with the label that started it); the run becomes `running`, then `finished`
 *   in `runs`. Only `completed` is passed on, as `run_finished`. On `completed` of an issue-worker run, the
 *   usage its attempt uploaded (`readRunUsage`) is also appended to `llm_usage` as an `issue-worker` row of the
 *   run and attempt, with the thread when there is one; recording it is a side matter whose failure is logged
 *   and does not change the answer.
 * - `issues.labeled` with a label that starts the planner or issue-worker, added by the App itself: the issue's
 *   run becomes `expected` in `runs`; threads are not told, since the run tells its own outcome. Labels added by anyone else start no
 *   workflow, so nothing waits for them.
 * - `issues.closed`: passed on as `issue_closed`.
 * - `pull_request.closed` of a merged PR: the issues the PR closes are read from GitHub, and
 *   `pull_request_merged` is passed on once per issue the agent filed. Before that, `watchConflicts` has the repo's
 *   open PRs checked for conflicts with the moved base; failing to schedule it is logged and does not change the
 *   answer, as redelivering the merge would not tell the threads anything new.
 * - `deployment_status` of a successful preview deployment (not production, with a URL): the open PRs whose head
 *   is the deployed commit are read from GitHub, then the issues each closes, and `preview_ready` is passed on
 *   once per PR and issue the agent filed.
 * - `issue_comment.created` / `.edited` by a bot, read with `readBotComment`: issue-worker's comment that a run
 *   changed nothing is passed on as `worker_no_change`; CI Gate's comment that it left a PR for a person is
 *   passed on as `pull_request_stalled` once per issue the PR closes that the agent filed. When the PR closes no
 *   such issue (one opened by hand, for example), it is passed to `notifyStalledPullRequest` instead, once per PR
 *   and run (kept in `stall_notices`), for the channels bound to the repo.
 *
 * Events are passed to `receiverFor(env).receiveGitHubEvent` with `X-GitHub-Delivery` as their `deliveryId`.
 * Responses, all JSON, as the planner webhook's:
 *
 * - 200 `{ status: "delivered" }`: the threads' Agents took it.
 * - 200 `{ status: "recorded" }`: the run's start was recorded; threads are not told of starts.
 * - 200 `{ status: "ignored" }`: another event or action, a run or label the agent does not track, or an issue
 *   it did not file; nothing is recorded.
 * - 401: the signature is missing or wrong. 400: the body is not JSON, a header is missing, or an event acted
 *   on lacks a field. 500: `GITHUB_WEBHOOK_SECRET` is unset, or reading GitHub, recording or the delivery
 *   failed. GitHub does not redeliver by itself; every write is idempotent, so a manual redelivery is safe.
 *
 * Mount it on the Worker's app with `app.route("/", githubWebhook(receiverFor))`.
 */
export function githubWebhook(
	receiverFor: (env: Env) => GitHubEventReceiver,
	deps: GitHubWebhookDeps = {},
): Hono<{ Bindings: Env }> {
	const ledgerFor = deps.ledgerFor ?? ((env) => new D1RunLedger(env.DB));
	const lookupFor =
		deps.lookupFor ?? ((env) => new D1IssueThreadLookup(env.DB));
	// What GitHub refuses here fails the delivery with a 500 and is logged; no thread reads the reason.
	const githubFor =
		deps.githubFor ?? ((env) => gitHubClientFor(env, () => DEFAULT_LOCALE));
	const stallNoticesFor =
		deps.stallNoticesFor ?? ((env) => new D1StallNoticeLog(env.DB));
	const usageFor = deps.usageFor ?? usageLedgerFor;
	const webhook = new Hono<{ Bindings: Env }>();

	webhook.post(GITHUB_WEBHOOK_PATH, async (c) => {
		const secret = c.env.GITHUB_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error("GITHUB_WEBHOOK_SECRET is not set; refusing GitHub events");
			return c.json({ error: "the GitHub webhook is not configured" }, 500);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: "X-Hub-Signature-256",
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const name = c.req.header("X-GitHub-Event") ?? "";
		const deliveryId = c.req.header("X-GitHub-Delivery") ?? "";
		if (name === "" || deliveryId === "") {
			return c.json(
				{ error: "missing X-GitHub-Event or X-GitHub-Delivery" },
				400,
			);
		}
		const read = readAppEvent(name, body.value);
		if (!read.ok) {
			return c.json({ error: `${name}: ${read.error}` }, 400);
		}
		const outcome = await handle(read.event, {
			deliveryId,
			ledger: ledgerFor(c.env),
			lookup: lookupFor(c.env),
			stallNotices: stallNoticesFor(c.env),
			usage: () => usageFor(c.env),
			github: () => githubFor(c.env),
			receiver: () => receiverFor(c.env),
		});
		return c.json(outcome.body, outcome.status);
	});

	return webhook;
}

interface Context {
	deliveryId: string;
	ledger: RunLedger;
	lookup: IssueThreadLookup;
	stallNotices: StallNoticeLog;
	usage: () => UsageLedger;
	github: () => AppGitHub;
	receiver: () => GitHubEventReceiver;
}

async function handle(event: AppEvent, context: Context): Promise<Outcome> {
	switch (event.kind) {
		case "ignored":
			return ignored(`${event.reason}: ignored`);
		case "workflow_run":
			return handleWorkflowRun(event, context);
		case "issue_labeled":
			return handleLabeled(event, context);
		case "issue_closed":
			return handleClosed(event, context);
		case "pull_request_merged":
			return handleMerged(event, context);
		case "bot_comment":
			return handleBotComment(event, context);
		case "preview_deployed":
			return handlePreviewDeployed(event, context);
	}
}

async function handlePreviewDeployed(
	event: Extract<AppEvent, { kind: "preview_deployed" }>,
	context: Context,
): Promise<Outcome> {
	const { repo, sha, environmentUrl } = event.deployment;
	const label = `deployment_status of ${repo}@${sha.slice(0, 7)}`;
	const targets: { issue: IssueThreadLink; prNumber: number; prUrl: string }[] =
		[];
	try {
		const github = context.github();
		for (const pull of await github.pullRequestsOfCommit(repo, sha)) {
			const closing = await github.listClosingIssues({
				repo: pull.repo,
				pull: pull.number,
			});
			const issues = await linkedIssues(
				context.lookup,
				closing.map((issue) => ({
					repo: issue.repo,
					issueNumber: issue.number,
				})),
			);
			for (const issue of issues) {
				targets.push({ issue, prNumber: pull.number, prUrl: pull.url });
			}
		}
	} catch (error) {
		console.error(
			`${label}: finding the PRs and the issues they close failed`,
			error,
		);
		return {
			status: 500,
			body: { error: "the pull requests of the deployment could not be read" },
		};
	}
	if (targets.length === 0) {
		return ignored(
			`${label}: no open PR of it closes an issue with a thread, ignored`,
		);
	}
	return deliver(
		targets.map((target) => target.issue),
		(issue, index) => ({
			kind: "preview_ready",
			deliveryId: context.deliveryId,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			prNumber: targets[index].prNumber,
			prUrl: targets[index].prUrl,
			sha,
			environmentUrl,
		}),
		{ context, label },
	);
}

async function handleWorkflowRun(
	event: Extract<AppEvent, { kind: "workflow_run" }>,
	context: Context,
): Promise<Outcome> {
	const label = `workflow_run.${event.action} of run ${event.runId} (${JSON.stringify(event.displayTitle)}) in ${event.repo}`;
	const run = parseRunName(event.displayTitle);
	if (run === null) {
		return ignored(`${label}: not a tracked run, ignored`);
	}
	const found = await findIssue(context.lookup, {
		repo: event.repo,
		issueNumber: run.issueNumber,
	});
	if (!found.ok) {
		return found.outcome;
	}
	if (event.conclusion !== null && run.workflow === "issue-worker") {
		await recordRunUsage(event, {
			run,
			threadId: found.link?.threadId ?? null,
			context,
			label,
		});
	}
	if (found.link === null) {
		return ignored(`${label}: no thread, ignored`);
	}
	const progress = {
		repo: found.link.repo,
		issueNumber: found.link.issueNumber,
		workflow: run.workflow,
		runId: event.runId,
		runAttempt: event.runAttempt,
		displayTitle: event.displayTitle,
	};
	const conclusion = event.conclusion;
	try {
		if (conclusion === null) {
			await context.ledger.start(progress);
		} else {
			await context.ledger.finish({ ...progress, conclusion });
		}
	} catch (error) {
		console.error(`${label}: recording the run failed`, error);
		return { status: 500, body: { error: "the run could not be recorded" } };
	}
	if (conclusion === null) {
		return { status: 200, body: { status: "recorded" } };
	}
	return deliver(
		[found.link],
		(issue) => ({
			kind: "run_finished",
			deliveryId: context.deliveryId,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			workflow: run.workflow,
			runId: event.runId,
			runAttempt: event.runAttempt,
			runUrl: event.runUrl,
			conclusion,
		}),
		{ context, label },
	);
}

/**
 * Appends the usage the completed run `event` (`run`, read from its title) uploaded for its attempt to
 * `llm_usage`, under `threadId` (`null` when the issue has no thread). Recording the same attempt again is
 * skipped by the ledger, so a redelivered event is not counted twice. Never rejects: a failure to read the usage
 * is logged.
 */
async function recordRunUsage(
	event: Extract<AppEvent, { kind: "workflow_run" }>,
	{
		run,
		threadId,
		context,
		label,
	}: {
		run: NonNullable<ReturnType<typeof parseRunName>>;
		threadId: string | null;
		context: Context;
		label: string;
	},
): Promise<void> {
	const repo = event.repo as RepoName;
	let usage: Awaited<ReturnType<typeof readRunUsage>>;
	try {
		usage = await readRunUsage(context.github(), {
			repo,
			runId: event.runId,
			attemptStartedAt: event.runStartedAt,
		});
	} catch (error) {
		console.error(`${label}: reading the run's usage failed`, error);
		return;
	}
	if (usage === null) {
		return;
	}
	const record = workflowUsage(usage, {
		source: run.workflow,
		threadId,
		repo,
		issueNumber: run.issueNumber,
		runId: event.runId,
		runAttempt: event.runAttempt,
	});
	if (record !== null) {
		await context.usage().record(record);
	}
}

async function handleLabeled(
	event: Extract<AppEvent, { kind: "issue_labeled" }>,
	context: Context,
): Promise<Outcome> {
	const label = `issues.labeled ${JSON.stringify(event.label)} on ${event.repo}#${event.issueNumber} by ${event.sender}`;
	const workflow = workflowOfLabel(event.label);
	if (workflow === null) {
		return ignored(`${label}: starts no tracked workflow, ignored`);
	}
	const found = await findIssue(context.lookup, event);
	if (!found.ok) {
		return found.outcome;
	}
	if (found.link === null) {
		return ignored(`${label}: no thread, ignored`);
	}
	const link = found.link;
	let botLogin: string;
	try {
		botLogin = await context.github().appBotLogin();
	} catch (error) {
		console.error(`${label}: reading the App's login failed`, error);
		return {
			status: 500,
			body: { error: "the App's login could not be read from GitHub" },
		};
	}
	// GitHub logins are case-insensitive.
	if (event.sender.toLowerCase() !== botLogin.toLowerCase()) {
		return ignored(`${label}: not added by ${botLogin}, ignored`);
	}
	try {
		await context.ledger.expect({
			repo: link.repo,
			issueNumber: link.issueNumber,
			workflow,
		});
	} catch (error) {
		console.error(`${label}: recording the expected run failed`, error);
		return { status: 500, body: { error: "the run could not be recorded" } };
	}
	return { status: 200, body: { status: "recorded" } };
}

async function handleClosed(
	event: Extract<AppEvent, { kind: "issue_closed" }>,
	context: Context,
): Promise<Outcome> {
	const label = `issues.closed of ${event.repo}#${event.issueNumber}`;
	const found = await findIssue(context.lookup, event);
	if (!found.ok) {
		return found.outcome;
	}
	if (found.link === null) {
		return ignored(`${label}: no thread, ignored`);
	}
	return deliver(
		[found.link],
		(issue) => ({
			kind: "issue_closed",
			deliveryId: context.deliveryId,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			closeReason: event.closeReason,
		}),
		{ context, label },
	);
}

async function handleMerged(
	event: Extract<AppEvent, { kind: "pull_request_merged" }>,
	context: Context,
): Promise<Outcome> {
	const label = `pull_request.closed (merged) of ${event.repo}#${event.prNumber}`;
	try {
		await context.receiver().watchConflicts(event.repo as RepoName);
	} catch (error) {
		console.error(`${label}: scheduling the conflict check failed`, error);
	}
	let issues: IssueThreadLink[];
	try {
		const closing = await context.github().listClosingIssues({
			repo: event.repo as RepoName,
			pull: event.prNumber,
		});
		issues = await linkedIssues(
			context.lookup,
			closing.map((issue) => ({ repo: issue.repo, issueNumber: issue.number })),
		);
	} catch (error) {
		console.error(`${label}: finding the issues it closes failed`, error);
		return {
			status: 500,
			body: { error: "the issues the pull request closes could not be read" },
		};
	}
	if (issues.length === 0) {
		return ignored(`${label}: closes no issue with a thread, ignored`);
	}
	return deliver(
		issues,
		(issue) => ({
			kind: "pull_request_merged",
			deliveryId: context.deliveryId,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			prNumber: event.prNumber,
			prUrl: event.prUrl,
		}),
		{ context, label },
	);
}

async function handleBotComment(
	event: Extract<AppEvent, { kind: "bot_comment" }>,
	context: Context,
): Promise<Outcome> {
	const label = `issue_comment ${event.commentId} on ${event.repo}#${event.issueNumber}`;
	const told = readBotComment({
		body: event.body,
		onPullRequest: event.onPullRequest,
		id: event.commentId,
		url: event.commentUrl,
	});
	if (told === null) {
		return ignored(`${label}: tells nothing, ignored`);
	}
	if (told.kind === "no_change") {
		const found = await findIssue(context.lookup, event);
		if (!found.ok) {
			return found.outcome;
		}
		if (found.link === null) {
			return ignored(`${label}: no thread, ignored`);
		}
		return deliver(
			[found.link],
			(issue) => ({
				kind: "worker_no_change",
				deliveryId: context.deliveryId,
				repo: issue.repo,
				issueNumber: issue.issueNumber,
				runId: told.runId,
				runUrl: told.runUrl,
				message: told.message,
			}),
			{ context, label },
		);
	}
	let issues: IssueThreadLink[];
	try {
		const closing = await context.github().listClosingIssues({
			repo: event.repo as RepoName,
			pull: event.issueNumber,
		});
		issues = await linkedIssues(
			context.lookup,
			closing.map((issue) => ({ repo: issue.repo, issueNumber: issue.number })),
		);
	} catch (error) {
		console.error(`${label}: finding the issues the PR closes failed`, error);
		return {
			status: 500,
			body: { error: "the issues the pull request closes could not be read" },
		};
	}
	if (issues.length === 0) {
		return notifyChannels(
			{
				repo: event.repo as RepoName,
				prNumber: event.issueNumber,
				stall: told.stall,
				runId: told.runId,
				runUrl: told.runUrl,
			},
			{ context, label },
		);
	}
	return deliver(
		issues,
		(issue) => ({
			kind: "pull_request_stalled",
			deliveryId: context.deliveryId,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			prNumber: event.issueNumber,
			stall: told.stall,
			runId: told.runId,
			runUrl: told.runUrl,
		}),
		{ context, label },
	);
}

async function notifyChannels(
	notice: StalledPullRequestNotice,
	{ context, label }: { context: Context; label: string },
): Promise<Outcome> {
	const key = {
		repo: notice.repo,
		prNumber: notice.prNumber,
		runId: notice.runId,
	};
	try {
		if (await context.stallNotices.notified(key)) {
			return ignored(`${label}: run ${notice.runId} was already told, ignored`);
		}
		await context.receiver().notifyStalledPullRequest(notice);
		await context.stallNotices.record(key);
	} catch (error) {
		console.error(`${label}: telling the channels failed`, error);
		return {
			status: 500,
			body: { error: "the stalled pull request could not be told" },
		};
	}
	return { status: 200, body: { status: "delivered" } };
}

async function findIssue(
	lookup: IssueThreadLookup,
	issue: { repo: string; issueNumber: number },
): Promise<
	{ ok: true; link: IssueThreadLink | null } | { ok: false; outcome: Outcome }
> {
	try {
		return { ok: true, link: await lookup.find(issue) };
	} catch (error) {
		console.error(
			`finding the thread of ${issue.repo}#${issue.issueNumber} failed`,
			error,
		);
		return {
			ok: false,
			outcome: {
				status: 500,
				body: { error: "the issue's thread could not be read" },
			},
		};
	}
}

/**
 * Passes one event per issue to its thread, stopping at the first thread that does not take it. `eventFor` is
 * given each issue with its index in `issues`.
 */
async function deliver(
	issues: readonly IssueThreadLink[],
	eventFor: (issue: IssueThreadLink, index: number) => ThreadGitHubEvent,
	options: { context: Context; label: string },
): Promise<Outcome> {
	const receiver = options.context.receiver();
	for (const [index, issue] of issues.entries()) {
		try {
			await receiver.receiveGitHubEvent(issue, eventFor(issue, index));
		} catch (error) {
			console.error(
				`${options.label}: delivery for ${issue.repo}#${issue.issueNumber} to ${issue.threadId} failed`,
				error,
			);
			return {
				status: 500,
				body: { error: "the thread could not take the event" },
			};
		}
	}
	return { status: 200, body: { status: "delivered" } };
}

function ignored(message: string): Outcome {
	console.info(message);
	return { status: 200, body: { status: "ignored" } };
}
