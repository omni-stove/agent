import type { Locale } from "../i18n/locale";
import { errorFromNetwork, errorFromResponse, type Operation } from "./errors";

/** The `fetch` the GitHub code calls; tests pass a fake. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export const GITHUB_API_URL = "https://api.github.com";

/**
 * Sends one GitHub REST API request and returns the response if its status is 2xx or in `accept`.
 *
 * @param fetcher Sends the request.
 * @param request `operation` names what is done in the error's reason, which is written in `locale`;
 *   `authorization` is the whole header value (`Bearer <JWT>` or `token <installation token>`); `body` is sent
 *   as JSON; `redirect` is fetch's, `follow` when omitted.
 * @throws {GitHubError} If GitHub cannot be reached or answers with any other status.
 */
export async function sendGitHubRequest(
	fetcher: Fetch,
	request: {
		apiUrl: string;
		operation: Operation;
		locale: Locale;
		method: string;
		path: string;
		authorization: string;
		body?: unknown;
		accept?: readonly number[];
		redirect?: "follow" | "manual";
	},
): Promise<Response> {
	const label = `${request.method} ${request.path}`;
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		Authorization: request.authorization,
		"X-GitHub-Api-Version": "2022-11-28",
		// GitHub rejects requests without a User-Agent.
		"User-Agent": "omni-stove-agent",
	};
	if (request.body !== undefined) {
		headers["Content-Type"] = "application/json";
	}
	let response: Response;
	try {
		response = await fetcher(`${request.apiUrl}${request.path}`, {
			method: request.method,
			headers,
			body:
				request.body === undefined ? undefined : JSON.stringify(request.body),
			...(request.redirect === undefined ? {} : { redirect: request.redirect }),
		});
	} catch (cause) {
		throw errorFromNetwork(request.operation, label, cause, request.locale);
	}
	if (response.ok || request.accept?.includes(response.status)) {
		return response;
	}
	throw await errorFromResponse(
		request.operation,
		label,
		response,
		request.locale,
	);
}
