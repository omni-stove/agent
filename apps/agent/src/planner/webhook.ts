import { Hono } from "hono";
import { D1ThreadDirectory } from "../conversation/thread-directory";
import { usageLedgerFor } from "../metrics/ledger";
import { workflowUsage } from "../metrics/workflow-usage";
import { D1IssueThreadLookup, filedIssueLinks } from "../notify/issue-links";
import type { Env, RepoName, UsageLedger } from "../types";
import { readSignedJson } from "../webhook-signature";
import type { PlannerWebhook } from "./types";
import { parsePlannerWebhook } from "./validate";

/** Where planner.yml posts its result (its `webhook-url`). */
export const PLANNER_WEBHOOK_PATH = "/webhooks/planner";

/** Hands a planner result to the Agent of the thread whose request it is. */
export interface PlannerResultReceiver {
	/**
	 * Delivers `webhook` to the thread `threadId` (a Chat SDK thread ID). Resolves once the thread has taken
	 * it; a rejection makes the webhook answer 500.
	 */
	receive(threadId: string, webhook: PlannerWebhook): Promise<void>;
}

/**
 * The receiver of planner.yml's webhook, `POST /webhooks/planner`.
 *
 * It checks `X-Planner-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`,
 * then the body against planner-webhook.schema.json, looks up the thread linked to `repo`#`issue` in D1's
 * `threads`, records the `filed` children and manual issue in `issue_links` under that thread, and passes the
 * body to `receiverFor(env).receive`. Responses, all JSON:
 *
 * - 200 `{ status: "delivered" }`: the thread's Agent took it.
 * - 200 `{ status: "ignored" }`: no thread has this issue, e.g. a parent issue made by hand. The planner
 *   must not retry these, hence not 404.
 * - 401: the signature is missing or wrong. 400: the body is not JSON or does not match the schema, with
 *   the violations in `errors`. 500: `AGENT_WEBHOOK_SECRET` is unset, or recording or the delivery failed.
 *
 * When the body carries the planner's `usage`, it is appended to `llm_usage` as a `planner` row of `repo`,
 * `issue` and `run_id` (with the thread when there is one, the cost estimated when the body has none, see
 * `workflowUsage`) just before either 200, and only then, as planner-report retries on any other answer and a row
 * per retry would count the run more than once. A failure to record does not change the answer.
 *
 * Mount it on the Worker's app with `app.route("/", plannerWebhook(receiverFor))`.
 *
 * @param ledgerFor Where the usage is recorded; defaults to D1's `llm_usage` (`usageLedgerFor`).
 */
export function plannerWebhook(
	receiverFor: (env: Env) => PlannerResultReceiver,
	ledgerFor: (env: Env) => UsageLedger = usageLedgerFor,
): Hono<{ Bindings: Env }> {
	const webhook = new Hono<{ Bindings: Env }>();

	webhook.post(PLANNER_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error(
				"AGENT_WEBHOOK_SECRET is not set; refusing planner webhooks",
			);
			return c.json({ error: "the planner webhook is not configured" }, 500);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: "X-Planner-Signature",
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const result = parsePlannerWebhook(body.value);
		if (!result.ok) {
			return c.json(
				{
					error: "the body does not match planner-webhook.schema.json",
					errors: result.errors,
				},
				400,
			);
		}
		const { repo, issue, run_id: runId, usage } = result.webhook;
		const recordUsage = async (threadId: string | null) => {
			if (usage === undefined || usage === null) {
				return;
			}
			const record = workflowUsage(usage, {
				source: "planner",
				threadId,
				repo: repo as RepoName,
				issueNumber: issue,
				runId,
			});
			if (record !== null) {
				await ledgerFor(c.env).record(record);
			}
		};

		const threadId = await new D1ThreadDirectory(c.env.DB).find({
			repo,
			issueNumber: issue,
		});
		if (threadId === null) {
			console.info(`planner webhook for ${repo}#${issue}: no thread, ignored`);
			await recordUsage(null);
			return c.json({ status: "ignored" });
		}
		// Linked before the thread hears of the plan, so that a child's notification arriving right after
		// already finds its thread.
		try {
			await new D1IssueThreadLookup(c.env.DB).link({
				threadId,
				repo: repo as RepoName,
				parentIssueNumber: issue,
				issues: filedIssueLinks(result.webhook),
			});
		} catch (error) {
			console.error(
				`planner webhook for ${repo}#${issue}: linking the filed issues to ${threadId} failed`,
				error,
			);
			return c.json({ error: "the filed issues could not be recorded" }, 500);
		}
		try {
			await receiverFor(c.env).receive(threadId, result.webhook);
		} catch (error) {
			console.error(
				`planner webhook for ${repo}#${issue}: delivery to ${threadId} failed`,
				error,
			);
			return c.json({ error: "the thread could not take the result" }, 500);
		}
		await recordUsage(threadId);
		return c.json({ status: "delivered" });
	});

	return webhook;
}
