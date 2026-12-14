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
	/** Answered as `null` (as GitHub does for an empty body) when omitted. */
	body?: string;
	/** GitHub's ID for the issue; answered as the issue number when omitted. */
	id?: number;
	/** Answered as `Issue <number>` when omitted. */
	title?: string;
}

/** A workflow run the fake GitHub holds, in the shape of GitHub's REST API. */
export interface FakeRun {
	status: string;
	conclusion: string | null;
	/** Answered as 1 when omitted. */
	run_attempt?: number;
}

/**
 * A pull request the fake GitHub holds: the issues it closes, each as `owner/name#number`, in link order, its
 * state (`OPEN` when omitted), the SHA of its head commit and the SHAs of the other commits it contains (both
 * omitted for a pull request whose commits no test asks about).
 */
export interface FakePull {
	closingIssues: string[];
	state?: "OPEN" | "CLOSED" | "MERGED";
	headSha?: string;
	commits?: string[];
}

/** A file on a branch of a {@link FakeRepo}: its text and its blob SHA. */
export interface FakeFile {
	content: string;
	sha: string;
	/** Answered by the contents endpoint without its content, as GitHub does for a file over 1 MB. */
	large?: boolean;
}

/** A branch of a {@link FakeRepo}: the SHA of its head commit and its files, keyed by path. */
export interface FakeBranch {
	sha: string;
	files: Map<string, FakeFile>;
}

/**
 * A repo the fake GitHub holds for the file, branch, pull request and workflow endpoints. Build one with
 * {@link fakeRepo}; tests inspect `branches`, `openedPulls` and `dispatches` after the calls.
 */
export interface FakeRepo {
	defaultBranch: string;
	branches: Map<string, FakeBranch>;
	/** The file names in `.github/workflows` that take `workflow_dispatch`. */
	workflows: string[];
	/** The pull requests opened through the fake, in order. */
	openedPulls: {
		number: number;
		title: string;
		body: string;
		head: string;
		base: string;
	}[];
	/** The dispatches the fake took, in order. */
	dispatches: {
		workflow: string;
		ref: string;
		inputs: Record<string, string>;
	}[];
}

/**
 * Returns a {@link FakeRepo} whose only branch is `defaultBranch` (head commit `c0`) holding `files` (path to
 * text; blob SHAs `b0-<path>`), with the workflows `workflows`.
 */
export function fakeRepo(
	options: {
		defaultBranch?: string;
		files?: Record<string, string>;
		workflows?: string[];
	} = {},
): FakeRepo {
	const defaultBranch = options.defaultBranch ?? "main";
	const files = new Map<string, FakeFile>(
		Object.entries(options.files ?? {}).map(([path, content]) => [
			path,
			{ content, sha: `b0-${path}` },
		]),
	);
	return {
		defaultBranch,
		branches: new Map([[defaultBranch, { sha: "c0", files }]]),
		workflows: options.workflows ?? [],
		openedPulls: [],
		dispatches: [],
	};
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
 * an issue), `subIssues` (keyed by the parent's `owner/name#number`, holding its sub-issues as
 * `owner/name#number` in order, each of which must be in `issues`; `GET …/sub_issues` paged by `per_page` and
 * `page`, and `DELETE …/sub_issue` by `sub_issue_id`), `blockedBy` (keyed by the waiting issue's
 * `owner/name#number`, holding its blockers in the same way; `GET …/dependencies/blocked_by` paged likewise),
 * `runs` (keyed `owner/name/runId`; `GET` of a run) and `pulls` (keyed `owner/name#number`; the GraphQL queries
 * for a pull request's closing issues and for an issue's closing pull requests, which lists every pull request
 * in `pulls` naming the issue, in key order, paged by their `first` and `after` variables; and `GET
 * …/commits/{sha}/pulls`, which lists every pull request of the repo in `pulls` whose `headSha` or `commits`
 * holds the SHA, in key order, paged by `per_page` and `page`), which tests fill and inspect. A `PATCH` or `DELETE` changes what is held as GitHub would. A parent or waiting issue not in
 * `issues`, and a `sub_issue_id` not among its sub-issues, are answered 404. A pull request not in `pulls`, and
 * an issue not in `issues` asked for its pull requests, are answered as GitHub does: status 200 with a
 * `NOT_FOUND` error.
 *
 * `repos` (keyed `owner/name`, each built with {@link fakeRepo}) answers `GET` of the repo, `GET` and `PUT` of
 * `…/contents/{path}` (read on the `ref` branch or else the default one, 404 for a `ref` that is no branch; written
 * on the body's `branch`, refusing a missing or stale
 * `sha` with 422 or 409), `GET …/git/blobs/{sha}`, `GET …/git/ref/heads/{branch}`, `POST …/git/refs` (422 for
 * a branch that exists or a SHA that is no branch's head), `POST …/pulls` (422 for a missing branch or a head
 * with no new commits) and `POST …/actions/workflows/{file}/dispatches` (404 for a file not in `workflows`).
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
	const subIssues = new Map<string, string[]>();
	const blockedBy = new Map<string, string[]>();
	const repos = new Map<string, FakeRepo>();
	let tokens = 0;
	let commits = 0;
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
					body?: string | null;
				};
				if (body.state !== undefined) {
					issue.state = body.state;
					issue.state_reason =
						body.state === "closed"
							? (body.state_reason ?? "completed")
							: "reopened";
				}
				if (body.body !== undefined) {
					issue.body = body.body ?? undefined;
				}
			}
			if (method === "GET" || method === "PATCH") {
				return respond({
					status: 200,
					body: issueAnswer(issuePath[1], Number(issuePath[2]), issue),
				});
			}
		}
		const subIssuesPath =
			/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/sub_issues(?:\?(.*))?$/.exec(
				path,
			);
		if (subIssuesPath !== null && method === "GET") {
			const parent = `${subIssuesPath[1]}#${subIssuesPath[2]}`;
			if (!issues.has(parent)) {
				return respond({ status: 404, body: { message: "Not Found" } });
			}
			const query = new URLSearchParams(subIssuesPath[3] ?? "");
			const perPage = Number(query.get("per_page") ?? 30);
			const page = Number(query.get("page") ?? 1);
			const children = (subIssues.get(parent) ?? []).slice(
				(page - 1) * perPage,
				page * perPage,
			);
			return respond({
				status: 200,
				body: children.map((child) => heldIssueAnswer(issues, child)),
			});
		}
		const blockedByPath =
			/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/dependencies\/blocked_by(?:\?(.*))?$/.exec(
				path,
			);
		if (blockedByPath !== null && method === "GET") {
			const waiting = `${blockedByPath[1]}#${blockedByPath[2]}`;
			if (!issues.has(waiting)) {
				return respond({ status: 404, body: { message: "Not Found" } });
			}
			const query = new URLSearchParams(blockedByPath[3] ?? "");
			const perPage = Number(query.get("per_page") ?? 30);
			const page = Number(query.get("page") ?? 1);
			const blockers = (blockedBy.get(waiting) ?? []).slice(
				(page - 1) * perPage,
				page * perPage,
			);
			return respond({
				status: 200,
				body: blockers.map((blocker) => heldIssueAnswer(issues, blocker)),
			});
		}
		const subIssuePath =
			/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/sub_issue$/.exec(path);
		if (subIssuePath !== null && method === "DELETE") {
			const parent = `${subIssuePath[1]}#${subIssuePath[2]}`;
			const { sub_issue_id: id } = JSON.parse(String(init.body)) as {
				sub_issue_id: number;
			};
			const children = subIssues.get(parent) ?? [];
			const index = children.findIndex(
				(child) => heldIssueAnswer(issues, child).id === id,
			);
			const held = issues.get(parent);
			if (held === undefined || index === -1) {
				return respond({ status: 404, body: { message: "Not Found" } });
			}
			children.splice(index, 1);
			return respond({
				status: 200,
				body: issueAnswer(subIssuePath[1], Number(subIssuePath[2]), held),
			});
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
		const commitPullsPath =
			/^\/repos\/([^/]+\/[^/]+)\/commits\/([^/?]+)\/pulls(?:\?(.*))?$/.exec(
				path,
			);
		if (commitPullsPath !== null && method === "GET") {
			const [, repo, sha] = commitPullsPath;
			const query = new URLSearchParams(commitPullsPath[3] ?? "");
			const perPage = Number(query.get("per_page") ?? 30);
			const page = Number(query.get("page") ?? 1);
			const containing = [...pulls.entries()]
				.filter(
					([key, pull]) =>
						key.startsWith(`${repo}#`) &&
						(pull.headSha === sha || (pull.commits ?? []).includes(sha)),
				)
				.sort(([a], [b]) => a.localeCompare(b))
				.slice((page - 1) * perPage, page * perPage);
			return respond({
				status: 200,
				body: containing.map(([key, pull]) =>
					commitPullAnswer(repo, Number(key.split("#")[1]), pull),
				),
			});
		}
		const repoPathMatch = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
		const repo =
			repoPathMatch === null ? undefined : repos.get(repoPathMatch[1]);
		if (repoPathMatch !== null && repo !== undefined) {
			const answer = repoAnswer({
				name: repoPathMatch[1],
				repo,
				method,
				rest: repoPathMatch[2] ?? "",
				body: typeof init.body === "string" ? JSON.parse(init.body) : {},
				nextCommit: () => {
					commits += 1;
					return commits;
				},
			});
			if (answer !== null) {
				return respond(answer);
			}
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
			if (query.includes("closedByPullRequestsReferences")) {
				return respond({
					status: 200,
					body: closingPullRequestsAnswer(issues, pulls, variables),
				});
			}
		}
		return respond({ status: 404, body: { message: "Not Found" } });
	};
	return { fetch, requests, issues, subIssues, blockedBy, runs, pulls, repos };
}

/**
 * Answers a request on a repo held in `repos` (`rest` is the path after `/repos/owner/name`) as GitHub would,
 * changing `repo` for the writes, or returns `null` for an endpoint it does not serve.
 */
function repoAnswer(request: {
	name: string;
	repo: FakeRepo;
	method: string;
	rest: string;
	body: Record<string, unknown>;
	nextCommit: () => number;
}): FakeResponse | null {
	const { name, repo, method, rest, body } = request;
	const notFound: FakeResponse = {
		status: 404,
		body: { message: "Not Found" },
	};
	const defaultBranch = repo.branches.get(repo.defaultBranch);
	if (defaultBranch === undefined) {
		throw new Error(`fakeGitHub: ${name} has no ${repo.defaultBranch}`);
	}
	if (rest === "" && method === "GET") {
		return {
			status: 200,
			body: { full_name: name, default_branch: repo.defaultBranch },
		};
	}
	const contents = /^\/contents\/([^?]+)(?:\?ref=([^&]+))?$/.exec(rest);
	if (contents !== null && method === "GET") {
		const path = decodePath(contents[1]);
		const readBranch =
			contents[2] === undefined
				? defaultBranch
				: repo.branches.get(decodeURIComponent(contents[2]));
		if (readBranch === undefined) {
			return notFound;
		}
		const file = readBranch.files.get(path);
		if (file !== undefined) {
			return {
				status: 200,
				body: {
					type: "file",
					path,
					sha: file.sha,
					encoding: file.large === true ? "none" : "base64",
					content: file.large === true ? "" : wrappedBase64(file.content),
				},
			};
		}
		const inside = [...readBranch.files.keys()].filter((key) =>
			key.startsWith(`${path}/`),
		);
		return inside.length === 0
			? notFound
			: {
					status: 200,
					body: inside.map((key) => ({ type: "file", path: key })),
				};
	}
	const blob = /^\/git\/blobs\/([^/?]+)$/.exec(rest);
	if (blob !== null && method === "GET") {
		for (const branch of repo.branches.values()) {
			for (const file of branch.files.values()) {
				if (file.sha === blob[1]) {
					return {
						status: 200,
						body: {
							sha: file.sha,
							encoding: "base64",
							content: wrappedBase64(file.content),
						},
					};
				}
			}
		}
		return notFound;
	}
	const ref = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
	if (ref !== null && method === "GET") {
		const branchName = decodePath(ref[1]);
		const branch = repo.branches.get(branchName);
		return branch === undefined
			? notFound
			: {
					status: 200,
					body: {
						ref: `refs/heads/${branchName}`,
						object: { type: "commit", sha: branch.sha },
					},
				};
	}
	if (rest === "/git/refs" && method === "POST") {
		const branchName = String(body.ref).replace(/^refs\/heads\//, "");
		if (repo.branches.has(branchName)) {
			return { status: 422, body: { message: "Reference already exists" } };
		}
		const source = [...repo.branches.values()].find(
			(branch) => branch.sha === body.sha,
		);
		if (source === undefined) {
			return { status: 422, body: { message: "Object does not exist" } };
		}
		repo.branches.set(branchName, {
			sha: source.sha,
			files: new Map(source.files),
		});
		return {
			status: 201,
			body: { ref: body.ref, object: { type: "commit", sha: source.sha } },
		};
	}
	if (contents !== null && method === "PUT") {
		const path = decodePath(contents[1]);
		const branchName =
			typeof body.branch === "string" ? body.branch : repo.defaultBranch;
		const branch = repo.branches.get(branchName);
		if (branch === undefined) {
			return {
				status: 404,
				body: { message: `Branch ${branchName} not found` },
			};
		}
		const existing = branch.files.get(path);
		if (existing !== undefined && body.sha === undefined) {
			return {
				status: 422,
				body: { message: `Invalid request.\n\n"sha" wasn't supplied.` },
			};
		}
		if (existing !== undefined && body.sha !== existing.sha) {
			return {
				status: 409,
				body: { message: `${path} does not match ${String(body.sha)}` },
			};
		}
		if (existing === undefined && body.sha !== undefined) {
			return { status: 422, body: { message: "Invalid request." } };
		}
		const commit = request.nextCommit();
		const file = {
			content: Buffer.from(String(body.content), "base64").toString("utf8"),
			sha: `b${commit}-${path}`,
		};
		branch.files.set(path, file);
		branch.sha = `c${commit}`;
		return {
			status: existing === undefined ? 201 : 200,
			body: {
				content: { path, sha: file.sha },
				commit: {
					sha: branch.sha,
					html_url: `https://github.com/${name}/commit/${branch.sha}`,
				},
			},
		};
	}
	if (rest === "/pulls" && method === "POST") {
		const head = repo.branches.get(String(body.head));
		const base = repo.branches.get(String(body.base));
		if (head === undefined || base === undefined) {
			return {
				status: 422,
				body: {
					message: "Validation Failed",
					errors: [{ resource: "PullRequest", field: "head", code: "invalid" }],
				},
			};
		}
		if (head.sha === base.sha) {
			return {
				status: 422,
				body: {
					message: "Validation Failed",
					errors: [
						{
							resource: "PullRequest",
							code: "custom",
							message: `No commits between ${String(body.base)} and ${String(body.head)}`,
						},
					],
				},
			};
		}
		const number = 100 + repo.openedPulls.length + 1;
		repo.openedPulls.push({
			number,
			title: String(body.title),
			body: String(body.body),
			head: String(body.head),
			base: String(body.base),
		});
		return {
			status: 201,
			body: { number, html_url: `https://github.com/${name}/pull/${number}` },
		};
	}
	const dispatch = /^\/actions\/workflows\/([^/]+)\/dispatches$/.exec(rest);
	if (dispatch !== null && method === "POST") {
		if (!repo.workflows.includes(dispatch[1])) {
			return notFound;
		}
		repo.dispatches.push({
			workflow: dispatch[1],
			ref: String(body.ref),
			inputs: (body.inputs ?? {}) as Record<string, string>,
		});
		return { status: 204 };
	}
	return null;
}

function decodePath(path: string): string {
	return path.split("/").map(decodeURIComponent).join("/");
}

// GitHub's contents endpoint wraps its base64 at 60 characters.
function wrappedBase64(text: string): string {
	const base64 = Buffer.from(text, "utf8").toString("base64");
	return `${base64.match(/.{1,60}/g)?.join("\n") ?? ""}\n`;
}

/** Returns `issue` in the shape of GitHub's REST issue object, with the fields GitHubClient reads. */
function issueAnswer(repo: string, number: number, issue: FakeIssue) {
	return {
		id: issue.id ?? number,
		number,
		title: issue.title ?? `Issue ${number}`,
		html_url: `https://github.com/${repo}/issues/${number}`,
		repository_url: `${API_URL}/repos/${repo}`,
		state: issue.state,
		state_reason: issue.state_reason,
		labels: issue.labels.map((name) => ({ name })),
		body: issue.body ?? null,
	};
}

/** Returns `pull` in the shape of GitHub's REST pull request object, with the fields GitHubClient reads. */
function commitPullAnswer(repo: string, number: number, pull: FakePull) {
	const state = pull.state ?? "OPEN";
	return {
		number,
		html_url: `https://github.com/${repo}/pull/${number}`,
		state: state === "OPEN" ? "open" : "closed",
		merged_at: state === "MERGED" ? "2026-01-01T00:00:00Z" : null,
		head: { sha: pull.headSha ?? "0".repeat(40) },
		base: { repo: { full_name: repo } },
	};
}

function heldIssueAnswer(issues: Map<string, FakeIssue>, ref: string) {
	const issue = issues.get(ref);
	if (issue === undefined) {
		throw new Error(`fakeGitHub: sub-issue ${ref} is not in issues`);
	}
	const [repo, number] = ref.split("#");
	return issueAnswer(repo, Number(number), issue);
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

// Cursors are the index of the next pull request, as a string.
function closingPullRequestsAnswer(
	issues: Map<string, FakeIssue>,
	pulls: Map<string, FakePull>,
	variables: ClosingIssuesVariables,
) {
	const ref = `${variables.owner}/${variables.name}#${variables.number}`;
	if (!issues.has(ref)) {
		return {
			data: { repository: { issue: null } },
			errors: [
				{
					type: "NOT_FOUND",
					path: ["repository", "issue"],
					message: `Could not resolve to an Issue with the number of ${variables.number}.`,
				},
			],
		};
	}
	const closing = [...pulls.entries()]
		.filter(([, pull]) => pull.closingIssues.includes(ref))
		.sort(([a], [b]) => a.localeCompare(b));
	const start = variables.after === null ? 0 : Number(variables.after);
	const end = start + variables.first;
	const nodes = closing.slice(start, end).map(([key, pull]) => {
		const [pullRepo, number] = key.split("#");
		return {
			number: Number(number),
			url: `https://github.com/${pullRepo}/pull/${number}`,
			state: pull.state ?? "OPEN",
			mergedAt: pull.state === "MERGED" ? "2026-01-01T00:00:00Z" : null,
			repository: { nameWithOwner: pullRepo },
		};
	});
	return {
		data: {
			repository: {
				issue: {
					closedByPullRequestsReferences: {
						nodes,
						pageInfo: {
							hasNextPage: end < closing.length,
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
