import type { Locale } from "../i18n/locale";
import { type GitHubWords, githubWords, type RateLimitWait } from "./messages";

/**
 * A failed GitHub operation, carrying a reason that can be posted to the chat thread as is.
 *
 * Every method of `GitHubClient` throws this (and nothing else) when GitHub refuses a request or cannot be
 * reached. Post {@link reason} to the thread; log {@link message}, which names the endpoint and GitHub's own
 * message.
 */
export class GitHubError extends Error {
	override readonly name = "GitHubError";

	readonly #inLocale: ((locale: Locale) => GitHubError) | undefined;

	/**
	 * @param operation What was being done, as it appears in {@link reason} (`Issue の作成`).
	 * @param reason The sentence for the thread, in its language: what failed and, where known, why.
	 * @param status GitHub's HTTP status, or `null` if no response came back (network error, or the request was
	 *   not sent because its input could not be put into a URL). For a GraphQL error, which GitHub answers with
	 *   200, it is the status of the matching REST error (404 for `NOT_FOUND`, 403 for `FORBIDDEN`, 429 for
	 *   `RATE_LIMITED`), and otherwise the status GitHub answered with.
	 * @param message The endpoint and GitHub's response, for logs.
	 * @param options `inLocale` builds the same error in another language, for {@link GitHubError.inLocale}; an
	 *   error built with {@link gitHubError} has it.
	 */
	constructor(
		readonly operation: string,
		readonly reason: string,
		readonly status: number | null,
		message: string,
		options?: {
			cause?: unknown;
			inLocale?: (locale: Locale) => GitHubError;
		},
	) {
		super(
			message,
			options !== undefined && "cause" in options
				? { cause: options.cause }
				: undefined,
		);
		this.#inLocale = options?.inLocale;
	}

	/**
	 * Returns this error with its operation and reason in `locale`. Use it where one failure is handed to callers
	 * of several languages (a request shared by concurrent callers); an error that cannot be rebuilt is returned
	 * as is.
	 */
	inLocale(locale: Locale): GitHubError {
		return this.#inLocale?.(locale) ?? this;
	}
}

/** What a GitHub request was doing, as one of the phrases of {@link GitHubWords}. */
export type Operation = (words: GitHubWords) => string;

/**
 * Builds a {@link GitHubError} whose operation and reason are written in `locale`, and that can be rebuilt in
 * another language with {@link GitHubError.inLocale}.
 *
 * @param input `reason` writes the reason from the language's words and the operation already written in it,
 *   usually `words.failed(operation, why)`.
 */
export function gitHubError(
	input: {
		operation: Operation;
		reason: (words: GitHubWords, operation: string) => string;
		status: number | null;
		message: string;
		cause?: unknown;
	},
	locale: Locale,
): GitHubError {
	const words = githubWords(locale);
	const operation = input.operation(words);
	const error: GitHubError = new GitHubError(
		operation,
		input.reason(words, operation),
		input.status,
		input.message,
		{
			...("cause" in input ? { cause: input.cause } : {}),
			inLocale: (other) =>
				other === locale ? error : gitHubError(input, other),
		},
	);
	return error;
}

/** Re-throws `error` in `locale` if it is a {@link GitHubError}, and as is otherwise. */
export function inLocale(error: unknown, locale: Locale): unknown {
	return error instanceof GitHubError ? error.inLocale(locale) : error;
}

/** The body GitHub's REST API returns with an error status. */
interface GitHubErrorBody {
	message?: string;
	errors?: ({ message?: string; code?: string; field?: string } | string)[];
}

/**
 * Builds the {@link GitHubError} for an error response.
 *
 * @param operation What was being done.
 * @param request The method and path, for the log message.
 * @param response GitHub's response; its body is read here.
 * @param locale The language of the reason.
 */
export async function errorFromResponse(
	operation: Operation,
	request: string,
	response: Response,
	locale: Locale,
): Promise<GitHubError> {
	const text = await response.text().catch(() => "");
	let body: GitHubErrorBody = {};
	try {
		body = JSON.parse(text) as GitHubErrorBody;
	} catch {
		// GitHub's 5xx pages are not always JSON; the status alone still gives a reason.
	}
	const detail = githubMessage(body);
	const logged =
		detail !== ""
			? `: ${detail}`
			: text !== ""
				? `: ${text.slice(0, 500)}`
				: "";
	const { status, headers } = response;
	return gitHubError(
		{
			operation,
			reason: (words, name) =>
				words.failed(name, describe(words, status, headers, detail)),
			status,
			message: `${request} → ${status}${logged}`,
		},
		locale,
	);
}

/** One entry of the `errors` array in a GraphQL response. */
export interface GraphQLError {
	type?: string;
	message?: string;
}

/**
 * Builds the {@link GitHubError} for a GraphQL response that carries `errors`.
 *
 * @param operation What was being done.
 * @param request The method and path, for the log message.
 * @param response GitHub's response; only its status and headers are read.
 * @param errors The response's `errors`.
 * @param locale The language of the reason.
 */
export function errorFromGraphQL(
	operation: Operation,
	request: string,
	response: Response,
	errors: readonly GraphQLError[],
	locale: Locale,
): GitHubError {
	const types = new Set(errors.map((error) => error.type));
	const status = types.has("RATE_LIMITED")
		? 429
		: types.has("FORBIDDEN")
			? 403
			: types.has("NOT_FOUND")
				? 404
				: response.status;
	const detail = errors
		.map((error) => error.message ?? error.type ?? "")
		.filter((message) => message !== "")
		.join(" / ");
	const { headers } = response;
	return gitHubError(
		{
			operation,
			reason: (words, name) =>
				words.failed(name, describe(words, status, headers, detail)),
			status,
			message: `${request} → ${response.status}: ${detail}`,
		},
		locale,
	);
}

/** Builds the {@link GitHubError} for a request that got no response, with its reason in `locale`. */
export function errorFromNetwork(
	operation: Operation,
	request: string,
	cause: unknown,
	locale: Locale,
): GitHubError {
	return gitHubError(
		{
			operation,
			reason: (words, name) => words.failed(name, words.unreachable),
			status: null,
			message: `${request} → ${cause instanceof Error ? cause.message : String(cause)}`,
			cause,
		},
		locale,
	);
}

function githubMessage(body: GitHubErrorBody): string {
	const details = (body.errors ?? [])
		.map((error) =>
			typeof error === "string"
				? error
				: (error.message ??
					[error.field, error.code].filter(Boolean).join(" ")),
		)
		.filter((detail) => detail !== "");
	return [body.message, ...details].filter(Boolean).join(" / ");
}

function describe(
	words: GitHubWords,
	status: number,
	headers: Headers,
	detail: string,
): string {
	const suffix = detail === "" ? "" : words.githubSays(detail);
	if (
		status === 429 ||
		(status === 403 &&
			(headers.get("x-ratelimit-remaining") === "0" ||
				headers.has("retry-after")))
	) {
		return `${words.rateLimited(rateLimitWait(headers))}${suffix}`;
	}
	switch (status) {
		case 401:
			return `${words.unauthorized}${suffix}`;
		case 403:
			return `${words.forbidden}${suffix}`;
		case 404:
			return `${words.notFound}${suffix}`;
		case 409:
			return `${words.conflict}${suffix}`;
		case 410:
			return `${words.issuesDisabled}${suffix}`;
		case 422:
			return `${words.unprocessable}${suffix}`;
		default:
			return status >= 500
				? `${words.serverError(status)}${suffix}`
				: `${words.otherError(status)}${suffix}`;
	}
}

function rateLimitWait(headers: Headers): RateLimitWait {
	const retryAfter = Number(headers.get("retry-after"));
	if (Number.isFinite(retryAfter) && retryAfter > 0) {
		return { minutes: Math.ceil(retryAfter / 60) };
	}
	const reset = Number(headers.get("x-ratelimit-reset"));
	if (Number.isFinite(reset) && reset > 0) {
		return { after: new Date(reset * 1000).toISOString() };
	}
	return null;
}
