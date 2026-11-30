import { Hono } from "hono";
import { verifySlackSignature } from "./chat/slack-signature";
import { plannerApi } from "./planner/api";
import type { PlannerWebhook } from "./planner/types";
import { plannerWebhook } from "./planner/webhook";
import type { AgentStatus } from "./status";
import type { Env } from "./types";

/** Slack's Events API and Interactivity both post here (one Request URL for both). */
export const SLACK_WEBHOOK_PATH = "/webhooks/slack";

/** What the Worker's routes need of the ingress Agent (`IngressAgent`, instance `default`). */
export interface Ingress {
	/** Hands a Slack request, already verified, to the Chat SDK and returns its response. */
	fetch(request: Request): Promise<Response>;
	/** Hands a planner result to the thread `threadId` and posts what comes of it there. */
	receivePlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void>;
	status(): Promise<AgentStatus>;
}

/**
 * Builds the Worker's HTTP routes:
 *
 * - `GET /`: the ingress Agent's {@link AgentStatus}; 200 when ready, 503 when a secret is missing or the
 *   Agent does not answer.
 * - `POST /webhooks/slack`: Slack's Events API and Interactivity, passed to the ingress Agent.
 * - `GET /api/planner/references[/{id}]` ({@link plannerApi}) and `POST /webhooks/planner`
 *   ({@link plannerWebhook}), whose results go to the ingress Agent.
 *
 * Kept apart from src/index.ts so that tests can build it under Node with a stand-in Agent: the entry
 * imports `agents`, which needs the Workers runtime (`cloudflare:workers`).
 *
 * @param ingressFor Returns the ingress Agent for the request's environment.
 */
export function createApp(
	ingressFor: (env: Env) => Ingress | Promise<Ingress>,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.get("/", async (c) => {
		try {
			const status = await (await ingressFor(c.env)).status();
			return c.json(status, status.ready ? 200 : 503);
		} catch (error) {
			console.error("the ingress Agent did not answer its status", error);
			return c.json({ ready: false, error: "the agent did not answer" }, 503);
		}
	});

	app.post(SLACK_WEBHOOK_PATH, async (c) => {
		const secret = c.env.SLACK_SIGNING_SECRET ?? "";
		if (secret === "") {
			console.error("SLACK_SIGNING_SECRET is not set; refusing Slack requests");
			return c.json({ error: "the Slack webhook is not configured" }, 500);
		}
		// The Chat SDK's Slack adapter checks the signature too, but every Slack request lands on the single
		// `default` Agent; checking here keeps forged traffic from waking it.
		const body = new Uint8Array(await c.req.arrayBuffer());
		const verified = await verifySlackSignature({
			secret,
			timestamp: c.req.header("X-Slack-Request-Timestamp"),
			signature: c.req.header("X-Slack-Signature"),
			body,
		});
		if (!verified) {
			return c.json({ error: "missing or invalid X-Slack-Signature" }, 401);
		}
		// The body was consumed above, so the adapter gets a copy with the same bytes and headers.
		const forwarded = new Request(c.req.url, {
			method: "POST",
			headers: c.req.raw.headers,
			body,
		});
		try {
			return await (await ingressFor(c.env)).fetch(forwarded);
		} catch (error) {
			console.error("the ingress Agent failed on a Slack request", error);
			return c.json({ error: "the agent could not take the request" }, 500);
		}
	});

	app.route("/", plannerApi());
	app.route(
		"/",
		plannerWebhook((env) => ({
			async receive(threadId, webhook) {
				await (await ingressFor(env)).receivePlannerResult(threadId, webhook);
			},
		})),
	);

	return app;
}
