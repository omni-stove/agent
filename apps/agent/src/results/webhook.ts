import { Hono } from "hono";
import { gitHubClientFor } from "../github/client";
import { D1IssueThreadLookup } from "../notify/issue-links";
import { D1RunLedger } from "../notify/runs";
import type {
	Env,
	GitHubOperations,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
	ResultReceiver,
	RunLedger,
	WorkflowResultEnvelope,
} from "../types";
import { readSignedJson } from "../webhook-signature";
import { parseResultEnvelope } from "./validate";

/** Where the callers' post-json action posts the workflows' results (its `url`). */
export const RESULTS_WEBHOOK_PATH = "/webhooks/results";

/** What {@link resultsWebhook} needs besides the receiver; each defaults to the environment's own. */
export interface ResultsWebhookDeps {
	/** Defaults to D1's `runs`. */
	ledgerFor?: (env: Env) => RunLedger;
	/** Defaults to D1's `issue_links` and `threads`. */
	lookupFor?: (env: Env) => IssueThreadLookup;
	/** Resolves the issues a CI Gate result's PR closes. Defaults to the agent App's `GitHubClient`. */
	githubFor?: (env: Env) => Pick<GitHubOperations, "listClosingIssues">;
}

/**
 * The receiver of the workflows' results, `POST /webhooks/results`.
 *
 * It checks `X-Signature-256: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`, then
 * the body against post-json.schema.json and its `result` against the schema of its `kind` (issue-worker or
 * ci-gate), and finds the issues the result is about:
 *
 * - issue-worker: `result.issue` in `repo`. Without a result (the job ended before returning one), the issue of
 *   the run `run_id` in D1's `runs`, which the run's `workflow_run` events recorded.
 * - ci-gate: the issues `result.pr` closes, read from GitHub. Without a result there is no PR to go by.
 *
 * Of those, the ones the agent filed (in `issue_links` or `threads`) are kept. For issue-worker the run is then
 * recorded as started in `runs` (see `RunLedger.start`, which leaves a run that `workflow_run.completed` already
 * finished as it is, so that the result and the event may arrive in either order), and finally the envelope is
 * passed to `receiverFor(env).receiveResult` once per issue. Responses, all JSON, as the planner webhook's:
 *
 * - 200 `{ status: "delivered" }`: the threads' Agents took it.
 * - 200 `{ status: "ignored" }`: the result is about no issue the agent filed; nothing is recorded.
 * - 401: the signature is missing or wrong. 400: the body is not JSON, does not match the schemas (the
 *   violations in `errors`), or has a `kind` the agent does not take. 500: `AGENT_WEBHOOK_SECRET` is unset, or
 *   reading GitHub, recording or the delivery failed; the sender may retry, as every write is idempotent.
 *
 * Mount it on the Worker's app with `app.route("/", resultsWebhook(receiverFor))`.
 */
export function resultsWebhook(
	receiverFor: (env: Env) => ResultReceiver,
	deps: ResultsWebhookDeps = {},
): Hono<{ Bindings: Env }> {
	const ledgerFor = deps.ledgerFor ?? ((env) => new D1RunLedger(env.DB));
	const lookupFor =
		deps.lookupFor ?? ((env) => new D1IssueThreadLookup(env.DB));
	const githubFor = deps.githubFor ?? gitHubClientFor;
	const webhook = new Hono<{ Bindings: Env }>();

	webhook.post(RESULTS_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error("AGENT_WEBHOOK_SECRET is not set; refusing results");
			return c.json({ error: "the result webhook is not configured" }, 500);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: "X-Signature-256",
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const parsed = parseResultEnvelope(body.value);
		if (!parsed.ok) {
			return c.json({ error: parsed.error, errors: parsed.errors }, 400);
		}
		const envelope = parsed.envelope;
		const label = `${envelope.kind} result of run ${envelope.run_id} in ${envelope.repo}`;
		const ledger = ledgerFor(c.env);

		let issues: IssueThreadLink[];
		try {
			const candidates = await issuesOf(envelope, {
				ledger,
				github: () => githubFor(c.env),
			});
			issues = await linkedIssues(lookupFor(c.env), candidates);
		} catch (error) {
			console.error(`${label}: finding its issues failed`, error);
			return c.json(
				{ error: "the issues of the result could not be read" },
				500,
			);
		}
		if (issues.length === 0) {
			console.info(`${label}: no thread, ignored`);
			return c.json({ status: "ignored" });
		}

		if (envelope.kind === "issue-worker") {
			try {
				for (const issue of issues) {
					await ledger.start({
						repo: issue.repo,
						issueNumber: issue.issueNumber,
						workflow: "issue-worker",
						runId: envelope.run_id,
					});
				}
			} catch (error) {
				console.error(`${label}: recording the run failed`, error);
				return c.json({ error: "the run could not be recorded" }, 500);
			}
		}

		const receiver = receiverFor(c.env);
		for (const issue of issues) {
			try {
				await receiver.receiveResult(issue, envelope);
			} catch (error) {
				console.error(
					`${label}: delivery for ${issue.repo}#${issue.issueNumber} to ${issue.threadId} failed`,
					error,
				);
				return c.json({ error: "the thread could not take the result" }, 500);
			}
		}
		return c.json({ status: "delivered" });
	});

	return webhook;
}

/** Returns the issues `envelope` is about, before checking which of them the agent filed. */
async function issuesOf(
	envelope: WorkflowResultEnvelope,
	deps: {
		ledger: RunLedger;
		github: () => Pick<GitHubOperations, "listClosingIssues">;
	},
): Promise<{ repo: string; issueNumber: number }[]> {
	if (envelope.kind === "issue-worker") {
		if (envelope.result !== null) {
			return [{ repo: envelope.repo, issueNumber: envelope.result.issue }];
		}
		const run = await deps.ledger.find(envelope.run_id);
		return run !== null && run.workflow === "issue-worker"
			? [{ repo: run.repo, issueNumber: run.issueNumber }]
			: [];
	}
	if (envelope.result === null) {
		return [];
	}
	const closing = await deps.github().listClosingIssues({
		repo: envelope.repo as RepoName,
		pull: envelope.result.pr,
	});
	return closing.map((issue) => ({
		repo: issue.repo,
		issueNumber: issue.number,
	}));
}

/**
 * Finds the thread of each issue, keeping only the issues the agent filed, each once (two spellings of a repo
 * name are one repo to GitHub).
 */
export async function linkedIssues(
	lookup: IssueThreadLookup,
	issues: readonly { repo: string; issueNumber: number }[],
): Promise<IssueThreadLink[]> {
	const links: IssueThreadLink[] = [];
	const seen = new Set<string>();
	for (const issue of issues) {
		const link = await lookup.find(issue);
		const key =
			link === null ? "" : `${link.repo.toLowerCase()}#${link.issueNumber}`;
		if (link !== null && !seen.has(key)) {
			seen.add(key);
			links.push(link);
		}
	}
	return links;
}
