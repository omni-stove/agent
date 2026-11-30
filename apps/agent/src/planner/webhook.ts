import { Hono } from "hono";
import { D1ThreadDirectory } from "../conversation/thread-directory";
import type { Env } from "../types";
import type { PlannerWebhook } from "./types";
import { parsePlannerWebhook } from "./validate";

/** Where planner.yml posts its result (its `webhook-url`). */
export const PLANNER_WEBHOOK_PATH = "/webhooks/planner";

const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;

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
 * `threads`, and passes the body to `receiverFor(env).receive`. Responses, all JSON:
 *
 * - 200 `{ status: "delivered" }`: the thread's Agent took it.
 * - 200 `{ status: "ignored" }`: no thread has this issue, e.g. a parent issue made by hand. The planner
 *   must not retry these, hence not 404.
 * - 401: the signature is missing or wrong. 400: the body is not JSON or does not match the schema, with
 *   the violations in `errors`. 500: `AGENT_WEBHOOK_SECRET` is unset, or the delivery failed.
 *
 * Mount it on the Worker's app with `app.route("/", plannerWebhook(receiverFor))`.
 */
export function plannerWebhook(
	receiverFor: (env: Env) => PlannerResultReceiver,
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
		// The signature covers the bytes as sent, so the body is read raw and only parsed once it is verified.
		const body = new Uint8Array(await c.req.arrayBuffer());
		const signature = SIGNATURE.exec(
			c.req.header("X-Planner-Signature")?.trim() ?? "",
		);
		if (
			signature === null ||
			!(await signatureMatches(secret, body, signature[1]))
		) {
			return c.json({ error: "missing or invalid X-Planner-Signature" }, 401);
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(
				new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
					body,
				),
			);
		} catch {
			return c.json({ error: "the body is not UTF-8 JSON" }, 400);
		}
		const result = parsePlannerWebhook(parsed);
		if (!result.ok) {
			return c.json(
				{
					error: "the body does not match planner-webhook.schema.json",
					errors: result.errors,
				},
				400,
			);
		}
		const { repo, issue } = result.webhook;

		const threadId = await new D1ThreadDirectory(c.env.DB).find({
			repo,
			issueNumber: issue,
		});
		if (threadId === null) {
			console.info(`planner webhook for ${repo}#${issue}: no thread, ignored`);
			return c.json({ status: "ignored" });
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
		return c.json({ status: "delivered" });
	});

	return webhook;
}

/**
 * Verifies a hex HMAC-SHA256 of `body` keyed with `secret`.
 *
 * `crypto.subtle.verify` is used instead of computing the HMAC and comparing strings, because it compares
 * in constant time.
 */
async function signatureMatches(
	secret: string,
	body: Uint8Array,
	hex: string,
): Promise<boolean> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const expected = new Uint8Array(hex.length / 2);
	for (let index = 0; index < expected.length; index++) {
		expected[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	}
	return crypto.subtle.verify("HMAC", key, expected, body);
}
