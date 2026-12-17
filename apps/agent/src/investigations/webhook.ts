import { Hono } from "hono";
import { usageLedgerFor } from "../metrics/ledger";
import { workflowUsage } from "../metrics/workflow-usage";
import type { Env, RepoName, UsageLedger } from "../types";
import { readSignedJson } from "../webhook-signature";
import { investigationAnswer } from "./answer";
import { investigationWords } from "./messages";
import {
	type InvestigationSettledListener,
	type InvestigationSettlement,
	tellSettled,
} from "./settled";
import {
	type InvestigationRecord,
	type InvestigationStore,
	investigationStoreFor,
} from "./store";
import type { InvestigatorWebhook } from "./types";
import { parseInvestigatorWebhook } from "./validate";

/** Where investigator.yml posts its result (its `webhook-url`). */
export const INVESTIGATIONS_WEBHOOK_PATH = "/webhooks/investigations";

/** The header investigator.yml signs its body in, as `sha256=<hex>`. */
export const INVESTIGATOR_SIGNATURE_HEADER = "X-Investigator-Signature";

/** Posts what is said about a question in its thread. */
export interface InvestigationPoster {
	/** Posts Markdown in the thread `threadId`. */
	post(threadId: string, markdown: string): Promise<void>;
}

/** Where the webhook reads and records, all in D1 by default (see {@link d1InvestigationsWebhookStores}). */
export interface InvestigationsWebhookStores {
	investigations: Pick<InvestigationStore, "find" | "settle" | "restore">;
	ledger: UsageLedger;
}

/** Returns the {@link InvestigationsWebhookStores} over the Worker's D1. */
export function d1InvestigationsWebhookStores(
	env: Env,
): InvestigationsWebhookStores {
	return {
		investigations: investigationStoreFor(env),
		ledger: usageLedgerFor(env),
	};
}

const REPO = /^[^/\s]+\/[^/\s]+$/;
const INVESTIGATION_ID = /^[0-9a-f]{32}$/;
// A SHA-1 commit, or a SHA-256 one in a repo that uses them; the answer's links are pinned to it.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * The receiver of investigator.yml's webhook, `POST /webhooks/investigations`.
 *
 * It checks `X-Investigator-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`,
 * then the body against investigator-webhook.schema.json, and looks up the question `investigation_id` names. A
 * question still waiting (`dispatched`, or `timed_out` when the result came late) is settled with the run, then:
 *
 * - `answered`: the answer ({@link investigationAnswer}: the answer, each requirement's verdict and reason, and the
 *   sources linked at `commit` with their lines) is posted in the question's thread, in its language.
 * - `failed`: that it could not be answered, with `error` and the run, is posted in the thread.
 *
 * If the post fails, the question is put back as it was and 500 is answered, so that investigator.yml's retry posts
 * it. Responses, all JSON:
 *
 * - 200 `{ status: "answered" }` or `{ status: "failed" }`: posted as above.
 * - 200 `{ status: "duplicate" }`: the question was already settled by a result; nothing is done.
 * - 200 `{ status: "ignored" }`: no question has the id (it was never recorded, or its dispatch failed).
 * - 401: the signature is missing or wrong. 400: the body is not JSON, does not match the schema (with the
 *   violations in `errors`), `repo` is not `owner/name` or not the question's repo, `investigation_id` is not 32 hex
 *   digits, or an `answered` body has no `result` or no commit SHA. 500: `AGENT_WEBHOOK_SECRET` is unset, D1 failed,
 *   or the post failed.
 *
 * The body's `usage`, when there is one, is appended to `llm_usage` as an `investigator` row of `repo`, `run_id` and
 * the question's thread just before each 200 other than a duplicate and only then, so that a retry does not count the
 * run twice.
 *
 * Once the answer or the failure is posted, the listener of `settledListenerFor`, when given, is told of it with the
 * question and the result; its failure is logged and changes neither the post nor the response. In the Worker the
 * response does not wait for it: it goes on in the request's `waitUntil`.
 *
 * Mount it on the Worker's app with `app.route("/", investigationsWebhook(connect))`.
 *
 * @param connect Returns the poster for the Worker's environment.
 * @param storesFor Returns where the webhook reads and records; defaults to D1 ({@link d1InvestigationsWebhookStores}).
 * @param settledListenerFor Returns what is told of each settled question for the Worker's environment; none when
 *   omitted.
 */
export function investigationsWebhook(
	connect: (env: Env) => { poster: InvestigationPoster },
	storesFor: (
		env: Env,
	) => InvestigationsWebhookStores = d1InvestigationsWebhookStores,
	settledListenerFor?: (env: Env) => InvestigationSettledListener,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.post(INVESTIGATIONS_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error(
				"AGENT_WEBHOOK_SECRET is not set; refusing investigator webhooks",
			);
			return c.json(
				{ error: "the investigations webhook is not configured" },
				500,
			);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: INVESTIGATOR_SIGNATURE_HEADER,
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const parsed = parseInvestigatorWebhook(body.value);
		if (!parsed.ok) {
			return c.json(
				{
					error: "the body does not match investigator-webhook.schema.json",
					errors: parsed.errors,
				},
				400,
			);
		}
		const webhook = parsed.webhook;
		const invalid = invalidBody(webhook);
		if (invalid !== null) {
			return c.json({ error: invalid }, 400);
		}
		const repo = webhook.repo as RepoName;
		const stores = storesFor(c.env);
		const recordUsage = async (threadId: string | null) => {
			if (webhook.usage === null) {
				return;
			}
			const usage = workflowUsage(webhook.usage, {
				source: "investigator",
				threadId,
				repo,
				issueNumber: null,
				runId: webhook.run_id,
			});
			if (usage !== null) {
				await stores.ledger.record(usage);
			}
		};

		let investigation: InvestigationRecord | null;
		try {
			investigation = await stores.investigations.find(
				webhook.investigation_id,
			);
		} catch (error) {
			console.error(
				`the investigation ${webhook.investigation_id} of ${repo} could not be read`,
				error,
			);
			return c.json({ error: "the investigation could not be read" }, 500);
		}
		if (investigation === null) {
			console.info(
				`investigation ${webhook.investigation_id} of ${repo} (${webhook.run_url}) is not recorded; ignored`,
			);
			await recordUsage(null);
			return c.json({ status: "ignored" });
		}
		if (investigation.repo.toLowerCase() !== repo.toLowerCase()) {
			return c.json(
				{
					error: `the investigation ${investigation.id} was asked of ${investigation.repo}, not ${repo}`,
				},
				400,
			);
		}
		const outcome = webhook.status;
		let settled: InvestigationRecord | null = null;
		let previous: "dispatched" | "timed_out" = "dispatched";
		try {
			// A time-out can move the question between the read and the settle, so the second try reads it again.
			let current: InvestigationRecord | null = investigation;
			for (let attempt = 0; attempt < 2 && settled === null; attempt++) {
				if (
					current === null ||
					(current.status !== "dispatched" && current.status !== "timed_out")
				) {
					break;
				}
				previous = current.status;
				settled = await stores.investigations.settle({
					id: current.id,
					from: previous,
					to: outcome,
					runUrl: webhook.run_url,
				});
				if (settled === null) {
					current = await stores.investigations.find(current.id);
				}
			}
		} catch (error) {
			console.error(
				`the investigation ${investigation.id} of ${repo} could not be settled`,
				error,
			);
			return c.json({ error: "the investigation could not be recorded" }, 500);
		}
		if (settled === null) {
			console.info(
				`investigation ${investigation.id} of ${repo} is already settled; the result of ${webhook.run_url} is ignored`,
			);
			return c.json({ status: "duplicate" });
		}

		try {
			await connect(c.env).poster.post(
				settled.threadId,
				resultMarkdown(webhook, settled),
			);
		} catch (error) {
			console.error(
				`the result of the investigation ${settled.id} of ${repo} could not be posted to ${settled.threadId}`,
				error,
			);
			try {
				await stores.investigations.restore({
					id: settled.id,
					from: outcome,
					previous,
				});
			} catch (restoreError) {
				console.error(
					`the investigation ${settled.id} stays ${outcome} without its result posted`,
					restoreError,
				);
			}
			return c.json({ error: "the result could not be posted" }, 500);
		}
		if (outcome === "failed") {
			console.warn(
				`the investigator of ${repo} failed on ${settled.id} (${webhook.run_url}): ${webhook.error}`,
			);
		}
		if (settledListenerFor !== undefined) {
			const telling = tellSettled(
				listenerOf(settledListenerFor, c.env),
				settlementOf(webhook, settled),
			);
			// A listener may write a mail reply with a model, longer than investigator.yml waits for the response; what it
			// leaves unfinished when the Worker stops is taken up by the mail replies' 5-minute sweep.
			if (!deferred(c, telling)) {
				await telling;
			}
		}
		await recordUsage(settled.threadId);
		return c.json({ status: outcome });
	});

	return app;
}

/**
 * Hands `task` to the request's `waitUntil`, and returns whether it could; it cannot without an ExecutionContext, as
 * under Node in tests, where the caller awaits `task` instead.
 */
function deferred(
	c: { executionCtx: Pick<ExecutionContext, "waitUntil"> },
	task: Promise<unknown>,
): boolean {
	let context: Pick<ExecutionContext, "waitUntil">;
	try {
		context = c.executionCtx;
	} catch {
		return false;
	}
	context.waitUntil(task);
	return true;
}

/**
 * Returns the listener of `settledListenerFor` for `env`, or one that rejects with why it could not be had, so that
 * {@link tellSettled} logs a failure to build it like a failure of the listener itself.
 */
function listenerOf(
	settledListenerFor: (env: Env) => InvestigationSettledListener,
	env: Env,
): InvestigationSettledListener {
	try {
		return settledListenerFor(env);
	} catch (error) {
		return () => Promise.reject(error);
	}
}

/** What the listener is told of `investigation`, settled by `webhook`. */
function settlementOf(
	webhook: InvestigatorWebhook,
	investigation: InvestigationRecord,
): InvestigationSettlement {
	if (webhook.status === "answered" && webhook.result !== null) {
		return {
			outcome: "answered",
			investigation,
			commit: webhook.commit,
			result: webhook.result,
			runUrl: webhook.run_url,
		};
	}
	return {
		outcome: "failed",
		investigation,
		error: webhook.error.trim(),
		runUrl: webhook.run_url,
	};
}

/** Returns why a body that matches the schema still cannot be taken, or `null`. */
function invalidBody(webhook: InvestigatorWebhook): string | null {
	if (!REPO.test(webhook.repo)) {
		return `repo ${JSON.stringify(webhook.repo)} is not owner/name`;
	}
	if (!INVESTIGATION_ID.test(webhook.investigation_id)) {
		return `investigation_id ${JSON.stringify(webhook.investigation_id)} is not 32 hex digits`;
	}
	if (webhook.status === "answered") {
		if (webhook.result === null) {
			return "an answered result has no result";
		}
		if (!COMMIT.test(webhook.commit)) {
			return `commit ${JSON.stringify(webhook.commit)} is not a commit SHA`;
		}
	}
	return null;
}

/** What is posted in the question's thread for `webhook`: the answer, or that it could not be answered. */
function resultMarkdown(
	webhook: InvestigatorWebhook,
	investigation: InvestigationRecord,
): string {
	const { locale, repo } = investigation;
	if (webhook.status === "answered" && webhook.result !== null) {
		return investigationAnswer({
			repo,
			commit: webhook.commit,
			result: webhook.result,
			runUrl: webhook.run_url,
			locale,
		});
	}
	const words = investigationWords(locale);
	const error = webhook.error.trim();
	return error === ""
		? words.failedWithoutReason(repo, webhook.run_url)
		: words.failed(repo, error, webhook.run_url);
}
