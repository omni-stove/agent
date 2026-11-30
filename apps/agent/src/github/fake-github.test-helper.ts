import { generateKeyPairSync } from "node:crypto";
import type { Fetch } from "./http";

/** One request the fake GitHub received. */
export interface RecordedRequest {
	method: string;
	/** The path and query, without the API origin. */
	path: string;
	headers: Record<string, string>;
	/** The parsed JSON body, or `undefined` if none was sent. */
	body: unknown;
}

/** A canned answer: a status and a JSON body (or `null` for none). */
export interface FakeResponse {
	status: number;
	body?: unknown;
	headers?: Record<string, string>;
}

/** An issue the fake GitHub holds, in the shape of GitHub's REST API. */
export interface FakeIssue {
	state: "open" | "closed";
	state_reason: string | null;
	labels: string[];
}

/** A workflow run the fake GitHub holds, in the shape of GitHub's REST API. */
export interface FakeRun {
	status: string;
	conclusion: string | null;
	/** Answered as 1 when omitted. */
	run_attempt?: number;
}

/** A pull request the fake GitHub holds: the issues it closes, each as `owner/name#number`, in link order. */
export interface FakePull {
	closingIssues: string[];
}

export const API_URL = "https://github.test";

/**
 * A fake GitHub API for tests: answers each request from `routes` (keyed `METHOD /path`) and records it.
 *
 * App authentication is answered by default (installation 7, token `ghs_1`, `ghs_2`, … valid for an hour
 * from `now()`), so tests only list the endpoints they exercise. A route may be a list, answered in order and
 * then repeating its last entry.
 *
 * Requests no route matches are also answered from `issues` (keyed `owner/name#number`; `GET` and `PATCH` of
 * an issue), `runs` (keyed `owner/name/runId`; `GET` of a run) and `pulls` (keyed `owner/name#number`; the
 * GraphQL query for a pull request's closing issues, paged by its `first` and `after` variables), which tests
 * fill and inspect. A `PATCH` changes the held issue as GitHub would. A pull request not in `pulls` is answered
 * as GitHub does: status 200 with a `NOT_FOUND` error.
 */
export function fakeGitHub(
	routes: Record<string, FakeResponse | FakeResponse[]>,
	now: () => number = Date.now,
) {
	const requests: RecordedRequest[] = [];
	const served = new Map<string, number>();
	const issues = new Map<string, FakeIssue>();
	const runs = new Map<string, FakeRun>();
	const pulls = new Map<string, FakePull>();
	let tokens = 0;
	const fetch: Fetch = async (input, init) => {
		const path = input.slice(API_URL.length);
		const method = init.method ?? "GET";
		const headers = init.headers as Record<string, string>;
		requests.push({
			method,
			path,
			headers,
			body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
		});
		const key = `${method} ${path}`;
		const route = routes[key];
		if (route !== undefined) {
			const list = Array.isArray(route) ? route : [route];
			const index = served.get(key) ?? 0;
			served.set(key, index + 1);
			return respond(list[Math.min(index, list.length - 1)]);
		}
		if (
			method === "GET" &&
			/^\/repos\/[^/]+\/[^/]+\/installation$/.test(path)
		) {
			return respond({ status: 200, body: { id: 7 } });
		}
		if (method === "POST" && path === "/app/installations/7/access_tokens") {
			tokens += 1;
			return respond({
				status: 201,
				body: {
					token: `ghs_${tokens}`,
					expires_at: new Date(now() + 60 * 60 * 1000).toISOString(),
				},
			});
		}
		const issuePath = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(path);
		const issue =
			issuePath === null
				? undefined
				: issues.get(`${issuePath[1]}#${issuePath[2]}`);
		if (issuePath !== null && issue !== undefined) {
			if (method === "PATCH") {
				const body = JSON.parse(String(init.body)) as {
					state?: "open" | "closed";
					state_reason?: string | null;
				};
				if (body.state !== undefined) {
					issue.state = body.state;
					issue.state_reason =
						body.state === "closed"
							? (body.state_reason ?? "completed")
							: "reopened";
				}
			}
			if (method === "GET" || method === "PATCH") {
				return respond({
					status: 200,
					body: {
						number: Number(issuePath[2]),
						html_url: `https://github.com/${issuePath[1]}/issues/${issuePath[2]}`,
						state: issue.state,
						state_reason: issue.state_reason,
						labels: issue.labels.map((name) => ({ name })),
					},
				});
			}
		}
		const runPath = /^\/repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)$/.exec(
			path,
		);
		const run =
			runPath === null ? undefined : runs.get(`${runPath[1]}/${runPath[2]}`);
		if (runPath !== null && run !== undefined && method === "GET") {
			return respond({
				status: 200,
				body: {
					id: Number(runPath[2]),
					html_url: `https://github.com/${runPath[1]}/actions/runs/${runPath[2]}`,
					status: run.status,
					conclusion: run.conclusion,
					run_attempt: run.run_attempt ?? 1,
				},
			});
		}
		if (method === "POST" && path === "/graphql") {
			const { query, variables } = JSON.parse(String(init.body)) as {
				query: string;
				variables: ClosingIssuesVariables;
			};
			if (query.includes("closingIssuesReferences")) {
				return respond({
					status: 200,
					body: closingIssuesAnswer(pulls, variables),
				});
			}
		}
		return respond({ status: 404, body: { message: "Not Found" } });
	};
	return { fetch, requests, issues, runs, pulls };
}

interface ClosingIssuesVariables {
	owner: string;
	name: string;
	number: number;
	first: number;
	after: string | null;
}

// Cursors are the index of the next issue, as a string.
function closingIssuesAnswer(
	pulls: Map<string, FakePull>,
	variables: ClosingIssuesVariables,
) {
	const repo = `${variables.owner}/${variables.name}`;
	const pull = pulls.get(`${repo}#${variables.number}`);
	if (pull === undefined) {
		return {
			data: { repository: { pullRequest: null } },
			errors: [
				{
					type: "NOT_FOUND",
					path: ["repository", "pullRequest"],
					message: `Could not resolve to a PullRequest with the number of ${variables.number}.`,
				},
			],
		};
	}
	const start = variables.after === null ? 0 : Number(variables.after);
	const end = start + variables.first;
	const nodes = pull.closingIssues.slice(start, end).map((ref) => {
		const [issueRepo, number] = ref.split("#");
		return {
			number: Number(number),
			url: `https://github.com/${issueRepo}/issues/${number}`,
			repository: { nameWithOwner: issueRepo },
		};
	});
	const hasNextPage = end < pull.closingIssues.length;
	return {
		data: {
			repository: {
				pullRequest: {
					closingIssuesReferences: {
						nodes,
						pageInfo: {
							hasNextPage,
							endCursor: nodes.length === 0 ? null : String(end),
						},
					},
				},
			},
		},
	};
}

function respond(response: FakeResponse): Response {
	return new Response(
		response.body === undefined || response.body === null
			? null
			: JSON.stringify(response.body),
		{
			status: response.status,
			headers: { "Content-Type": "application/json", ...response.headers },
		},
	);
}

/** Generates an RSA key pair; the private key is PEM in the PKCS#1 form GitHub hands out. */
export function generateAppKey() {
	return generateKeyPairSync("rsa", {
		modulusLength: 2048,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs1", format: "pem" },
	});
}
