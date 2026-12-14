import { Hono } from "hono";
import { gitHubClientFor } from "../github/client";
import { DEFAULT_LOCALE } from "../i18n/locale";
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
import {
	D1ResultDeliveryLog,
	type ResultDeliveryKey,
	type ResultDeliveryLog,
} from "./deliveries";
import {
	type ActionsKeySource,
	type ActionsTokenVerification,
	bearerToken,
	githubActionsKeys,
	verifyActionsToken,
} from "./oidc";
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
	/** The keys that sign the senders' OIDC tokens. Defaults to GitHub Actions' (`githubActionsKeys`). */
	keys?: ActionsKeySource;
	/** Defaults to D1's `result_deliveries`. */
	deliveriesFor?: (env: Env) => ResultDeliveryLog;
}

/**
 * The receiver of the workflows' results, `POST /webhooks/results`.
 *
 * It checks `Authorization: Bearer <GitHub Actions OIDC token>` with `verifyActionsToken` (signed by GitHub,
 * issued for a workflow of omni-stove, unexpired, and with `aud` the URL of this request), then the body against
 * post-json.schema.json and its `result` against the schema of its `kind` (issue-worker or ci-gate), and that
 * the body's `repo` and `run_id` are the token's `repository` and `run_id`. The body itself is not signed; TLS
 * keeps it from being altered. From then on the token's values are used, as only they are signed by GitHub.
 *
 * A result whose run (`repo`, `run_id`, `run_attempt`, all from the token) and `kind` was delivered before is
 * answered as a duplicate without going further. Otherwise it finds the issues the result is about:
 *
 * - issue-worker: `result.issue` in `repo`. Without a result (the job ended before returning one), the issue of
 *   the run `run_id` in D1's `runs`, which the run's `workflow_run` events recorded.
 * - ci-gate: the issues `result.pr` closes, read from GitHub. Without a result there is no PR to go by.
 *
 * Of those, the ones the agent filed (in `issue_links` or `threads`) are kept. For issue-worker the run is then
 * recorded as started in `runs` (see `RunLedger.start`, which leaves a run that `workflow_run.completed` already
 * finished as it is, so that the result and the event may arrive in either order), and finally the envelope is
 * passed to `receiverFor(env).receiveResult` once per issue, and the delivery recorded in `result_deliveries`.
 * Responses, all JSON, as the planner webhook's:
 *
 * - 200 `{ status: "delivered" }`: the threads' Agents took it.
 * - 200 `{ status: "duplicate" }`: the same result was delivered before; nothing is passed on.
 * - 200 `{ status: "ignored" }`: the result is about no issue the agent filed; nothing is recorded.
 * - 401: the token is missing or refused, or the body's `repo` or `run_id` is not the token's. 400: the body is
 *   not JSON, does not match the schemas (the violations in `errors`), or has a `kind` the agent does not take.
 *   500: GitHub's keys could not be fetched, or reading GitHub or D1, recording or the delivery failed; the sender
 *   may retry, as every write is idempotent and a delivered result is not delivered again.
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
	// What GitHub refuses here fails the delivery with a 500 and is logged; no thread reads the reason.
	const githubFor =
		deps.githubFor ?? ((env) => gitHubClientFor(env, () => DEFAULT_LOCALE));
	const deliveriesFor =
		deps.deliveriesFor ?? ((env) => new D1ResultDeliveryLog(env.DB));
	const webhook = new Hono<{ Bindings: Env }>();

	webhook.post(RESULTS_WEBHOOK_PATH, async (c) => {
		const token = bearerToken(c.req.header("Authorization"));
		if (token === null) {
			return c.json({ error: "missing Authorization: Bearer token" }, 401);
		}
		let verified: ActionsTokenVerification;
		try {
			verified = await verifyActionsToken({
				token,
				audience: c.req.url,
				keys: deps.keys ?? githubActionsKeys(),
			});
		} catch (error) {
			console.error("fetching GitHub Actions' signing keys failed", error);
			return c.json({ error: "the token could not be verified" }, 500);
		}
		if (!verified.ok) {
			return c.json({ error: verified.error }, 401);
		}
		const claims = verified.claims;

		let body: unknown;
		try {
			const decoder = new TextDecoder("utf-8", {
				fatal: true,
				ignoreBOM: false,
			});
			body = JSON.parse(decoder.decode(await c.req.arrayBuffer()));
		} catch {
			return c.json({ error: "the body is not UTF-8 JSON" }, 400);
		}
		const parsed = parseResultEnvelope(body);
		if (!parsed.ok) {
			return c.json({ error: parsed.error, errors: parsed.errors }, 400);
		}
		// GitHub treats repo names case-insensitively, so only the spelling may differ from the token's.
		if (
			parsed.envelope.repo.toLowerCase() !== claims.repository.toLowerCase() ||
			parsed.envelope.run_id !== claims.runId
		) {
			return c.json(
				{ error: "repo and run_id are not those of the token's run" },
				401,
			);
		}
		const envelope: WorkflowResultEnvelope = {
			...parsed.envelope,
			repo: claims.repository,
			run_id: claims.runId,
			run_attempt: claims.runAttempt,
		};
		const label = `${envelope.kind} result of run ${claims.runId} (attempt ${claims.runAttempt}) in ${claims.repository}`;
		const key: ResultDeliveryKey = {
			repo: claims.repository,
			runId: claims.runId,
			runAttempt: claims.runAttempt,
			kind: envelope.kind,
		};
		const deliveries = deliveriesFor(c.env);
		try {
			if (await deliveries.delivered(key)) {
				console.info(`${label}: already delivered, duplicate`);
				return c.json({ status: "duplicate" });
			}
		} catch (error) {
			console.error(`${label}: reading past deliveries failed`, error);
			return c.json({ error: "past deliveries could not be read" }, 500);
		}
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
		try {
			await deliveries.record(key);
		} catch (error) {
			// The threads have taken it; a 500 would make the sender retry and the threads tell it twice.
			console.error(`${label}: recording the delivery failed`, error);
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
