import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Env } from "../types";
import type { PlannerReferences } from "./types";

/** Where the planner lists a parent issue's materials (`agent-api-url` is the origin + `/api`). */
export const PLANNER_REFERENCES_PATH = "/api/planner/references";

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const ISSUE = /^[1-9][0-9]*$/;
const REFERENCE_ID = /^[A-Za-z0-9_-]+$/;
const BEARER = /^Bearer[ \t]+(\S+)[ \t]*$/i;

interface ReferenceRow {
	id: string;
	title: string;
	url: string;
	content_type: string;
}

const requireApiToken = createMiddleware<{ Bindings: Env }>(async (c, next) => {
	const expected = c.env.AGENT_API_TOKEN ?? "";
	// With an empty secret, whether a request gets in would hinge on how an empty bearer token is parsed.
	if (expected === "") {
		console.error("AGENT_API_TOKEN is not set; refusing the planner API");
		return c.json({ error: "the planner API is not configured" }, 500);
	}
	const match = BEARER.exec(c.req.header("Authorization") ?? "");
	if (match === null || !(await tokensEqual(match[1], expected))) {
		c.header("WWW-Authenticate", 'Bearer realm="planner"');
		return c.json({ error: "missing or invalid bearer token" }, 401);
	}
	await next();
});

/**
 * The planner's read API, authenticated with `Authorization: Bearer AGENT_API_TOKEN`:
 *
 * - `GET /api/planner/references?repo=owner/name&issue=N` returns the parent issue's materials from D1's
 *   `issue_references` as planner-references.schema.json, in the order they were registered. An issue with no
 *   materials gets an empty list. Each `download_url` is `/api/planner/references/{id}` on the request's
 *   origin, which takes the same token.
 * - `GET /api/planner/references/{id}` returns the material's original as stored, read from the `SNAPSHOTS`
 *   R2 bucket at its `snapshot_key`, with the registered `content_type`. It answers 404 for an unknown ID and
 *   for a material whose original is not in the bucket.
 *
 * A missing or wrong token gets 401, malformed `repo` / `issue` / `id` 400, and an unset `AGENT_API_TOKEN`
 * 500. Errors are JSON `{ error }`. Mount it on the Worker's app with `app.route("/", plannerApi())`.
 */
export function plannerApi(): Hono<{ Bindings: Env }> {
	const api = new Hono<{ Bindings: Env }>();

	api.get(PLANNER_REFERENCES_PATH, requireApiToken, async (c) => {
		const repo = c.req.query("repo") ?? "";
		const issue = c.req.query("issue") ?? "";
		if (!REPO.test(repo)) {
			return c.json({ error: "repo must be owner/name" }, 400);
		}
		const issueNumber = Number(issue);
		if (!ISSUE.test(issue) || !Number.isSafeInteger(issueNumber)) {
			return c.json({ error: "issue must be a positive integer" }, 400);
		}
		// repo is case-insensitive on GitHub, and the stored one may be spelled differently from the planner's.
		const { results } = await c.env.DB.prepare(
			`SELECT id, title, url, content_type FROM issue_references
			WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2
			ORDER BY position`,
		)
			.bind(repo, issueNumber)
			.all<ReferenceRow>();
		const body: PlannerReferences = {
			references: results.map((row) => ({
				id: row.id,
				title: row.title,
				url: row.url,
				content_type: row.content_type,
				download_url: new URL(
					`${PLANNER_REFERENCES_PATH}/${encodeURIComponent(row.id)}`,
					c.req.url,
				).href,
			})),
		};
		return c.json(body);
	});

	api.get(`${PLANNER_REFERENCES_PATH}/:id`, requireApiToken, async (c) => {
		const id = c.req.param("id");
		if (!REFERENCE_ID.test(id)) {
			return c.json({ error: "id must match ^[A-Za-z0-9_-]+$" }, 400);
		}
		const row = await c.env.DB.prepare(
			"SELECT content_type, snapshot_key FROM issue_references WHERE id = ?1",
		)
			.bind(id)
			.first<{ content_type: string; snapshot_key: string }>();
		if (row === null) {
			return c.json({ error: `reference ${id} does not exist` }, 404);
		}
		const snapshot = await c.env.SNAPSHOTS.get(row.snapshot_key);
		if (snapshot === null) {
			console.error(
				`reference ${id} has no original at ${row.snapshot_key} in SNAPSHOTS`,
			);
			return c.json(
				{ error: `the original of reference ${id} is not stored` },
				404,
			);
		}
		return new Response(snapshot.body, {
			headers: { "Content-Type": row.content_type },
		});
	});

	return api;
}

/**
 * Returns whether a presented token equals the expected one, in time independent of where they differ.
 *
 * Both are hashed first, so the loop runs over equal-length digests and does not reveal the expected
 * token's length either.
 */
async function tokensEqual(
	presented: string,
	expected: string,
): Promise<boolean> {
	const encoder = new TextEncoder();
	const [a, b] = await Promise.all(
		[presented, expected].map(
			async (token) =>
				new Uint8Array(
					await crypto.subtle.digest("SHA-256", encoder.encode(token)),
				),
		),
	);
	let difference = 0;
	for (let index = 0; index < a.length; index++) {
		difference |= a[index] ^ b[index];
	}
	return difference === 0;
}
