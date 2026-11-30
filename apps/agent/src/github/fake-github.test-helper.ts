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

export const API_URL = "https://github.test";

/**
 * A fake GitHub API for tests: answers each request from `routes` (keyed `METHOD /path`) and records it.
 *
 * App authentication is answered by default (installation 7, token `ghs_1`, `ghs_2`, … valid for an hour
 * from `now()`), so tests only list the endpoints they exercise. A route may be a list, answered in order and
 * then repeating its last entry.
 */
export function fakeGitHub(
	routes: Record<string, FakeResponse | FakeResponse[]>,
	now: () => number = Date.now,
) {
	const requests: RecordedRequest[] = [];
	const served = new Map<string, number>();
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
		return respond({ status: 404, body: { message: "Not Found" } });
	};
	return { fetch, requests };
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
