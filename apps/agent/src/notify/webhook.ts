import { Hono } from "hono";
import type {
	Env,
	NotificationReceiver,
	RepoName,
	RunLedger,
	RunWorkflow,
} from "../types";
import { readSignedJson } from "../webhook-signature";
import { D1IssueThreadLookup } from "./issue-links";
import { D1RunLedger } from "./runs";
import type { AgentNotify } from "./types";
import { parseAgentNotify } from "./validate";

/** Where omni-stove/.github's notify-agent action posts. */
export const NOTIFY_WEBHOOK_PATH = "/webhooks/notify";

/**
 * The receiver of the workflows' notifications, `POST /webhooks/notify`.
 *
 * It checks `X-Agent-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`,
 * then the body against agent-notify.schema.json, and finds the thread of `repo`#`issue` (a child or manual
 * issue in D1's `issue_links`, or a parent issue in `threads`). For the planner's and issue-worker's
 * `run_started` and `run_finished` it then moves the run along in D1's `runs`, and finally passes the
 * notification to `receiverFor(env).receive`. Responses, all JSON, as the planner webhook's:
 *
 * - 200 `{ status: "delivered" }`: the thread's Agent took it.
 * - 200 `{ status: "ignored" }`: the agent did not file the issue; nothing is recorded. Not 404, so that the
 *   sender does not retry.
 * - 401: the signature is missing or wrong. 400: the body is not JSON, does not match the schema (the
 *   violations in `errors`), or tracks a run without a run ID. 500: `AGENT_WEBHOOK_SECRET` is unset, or
 *   recording or the delivery failed; the sender may retry, as every write is idempotent.
 *
 * Mount it on the Worker's app with `app.route("/", notifyWebhook(receiverFor))`.
 *
 * @param ledgerFor Returns the run ledger; defaults to D1's `runs` of the environment.
 */
export function notifyWebhook(
	receiverFor: (env: Env) => NotificationReceiver,
	ledgerFor: (env: Env) => RunLedger = (env) => new D1RunLedger(env.DB),
): Hono<{ Bindings: Env }> {
	const webhook = new Hono<{ Bindings: Env }>();

	webhook.post(NOTIFY_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error("AGENT_WEBHOOK_SECRET is not set; refusing notifications");
			return c.json(
				{ error: "the notification webhook is not configured" },
				500,
			);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: "X-Agent-Signature",
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const result = parseAgentNotify(body.value);
		if (!result.ok) {
			return c.json(
				{
					error: "the body does not match agent-notify.schema.json",
					errors: result.errors,
				},
				400,
			);
		}
		const notification = result.notification;
		const { repo, issue, event, workflow, run_id: runId } = notification;
		const tracked = trackedWorkflow(notification);
		// The schema allows an empty run ID, which runs.run_id refuses and which could not tell two runs apart.
		if (tracked !== null && runId === "") {
			return c.json({ error: `${event} of ${workflow} needs a run_id` }, 400);
		}

		const link = await new D1IssueThreadLookup(c.env.DB).find({
			repo,
			issueNumber: issue,
		});
		if (link === null) {
			console.info(
				`notification ${event} of ${workflow} for ${repo}#${issue}: no thread, ignored`,
			);
			return c.json({ status: "ignored" });
		}

		if (tracked !== null) {
			try {
				const ledger = ledgerFor(c.env);
				const run = {
					repo: repo as RepoName,
					issueNumber: issue,
					workflow: tracked,
					runId,
				};
				if (event === "run_started") {
					await ledger.start(run);
				} else {
					await ledger.finish(run);
				}
			} catch (error) {
				console.error(
					`notification ${event} of ${workflow} for ${repo}#${issue}: recording run ${runId} failed`,
					error,
				);
				return c.json({ error: "the run could not be recorded" }, 500);
			}
		}

		try {
			await receiverFor(c.env).receive(link, notification);
		} catch (error) {
			console.error(
				`notification ${event} of ${workflow} for ${repo}#${issue}: delivery to ${link.threadId} failed`,
				error,
			);
			return c.json(
				{ error: "the thread could not take the notification" },
				500,
			);
		}
		return c.json({ status: "delivered" });
	});

	return webhook;
}

/** Returns the workflow whose run the notification moves along in `runs`, or `null` if it moves none. */
function trackedWorkflow(notification: AgentNotify): RunWorkflow | null {
	if (
		notification.event !== "run_started" &&
		notification.event !== "run_finished"
	) {
		return null;
	}
	return notification.workflow === "planner" ||
		notification.workflow === "issue-worker"
		? notification.workflow
		: null;
}
