/**
 * A failed GitHub operation, carrying a reason that can be posted to the chat thread as is.
 *
 * Every method of `GitHubClient` throws this (and nothing else) when GitHub refuses a request or cannot be
 * reached. Post {@link reason} to the thread; log {@link message}, which names the endpoint and GitHub's own
 * message.
 */
export class GitHubError extends Error {
	override readonly name = "GitHubError";

	/**
	 * @param operation What was being done, in Japanese (`Issue の作成`), as it appears in {@link reason}.
	 * @param reason The Japanese sentence for the thread: what failed and, where known, why.
	 * @param status GitHub's HTTP status, or `null` if no response came back (network error, or the request was
	 *   not sent because its input could not be put into a URL). For a GraphQL error, which GitHub answers with
	 *   200, it is the status of the matching REST error (404 for `NOT_FOUND`, 403 for `FORBIDDEN`, 429 for
	 *   `RATE_LIMITED`), and otherwise the status GitHub answered with.
	 * @param message The endpoint and GitHub's response, for logs.
	 */
	constructor(
		readonly operation: string,
		readonly reason: string,
		readonly status: number | null,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
	}
}

/** The body GitHub's REST API returns with an error status. */
interface GitHubErrorBody {
	message?: string;
	errors?: ({ message?: string; code?: string; field?: string } | string)[];
}

/**
 * Builds the {@link GitHubError} for an error response.
 *
 * @param operation What was being done, in Japanese.
 * @param request The method and path, for the log message.
 * @param response GitHub's response; its body is read here.
 */
export async function errorFromResponse(
	operation: string,
	request: string,
	response: Response,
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
	return new GitHubError(
		operation,
		`${operation}に失敗しました: ${describe(response.status, response.headers, detail)}`,
		response.status,
		`${request} → ${response.status}${logged}`,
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
 * @param operation What was being done, in Japanese.
 * @param request The method and path, for the log message.
 * @param response GitHub's response; only its status and headers are read.
 * @param errors The response's `errors`.
 */
export function errorFromGraphQL(
	operation: string,
	request: string,
	response: Response,
	errors: readonly GraphQLError[],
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
	return new GitHubError(
		operation,
		`${operation}に失敗しました: ${describe(status, response.headers, detail)}`,
		status,
		`${request} → ${response.status}: ${detail}`,
	);
}

/** Builds the {@link GitHubError} for a request that got no response. */
export function errorFromNetwork(
	operation: string,
	request: string,
	cause: unknown,
): GitHubError {
	return new GitHubError(
		operation,
		`${operation}に失敗しました: GitHub に接続できませんでした。しばらくしてからやり直してください`,
		null,
		`${request} → ${cause instanceof Error ? cause.message : String(cause)}`,
		{ cause },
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

function describe(status: number, headers: Headers, detail: string): string {
	const suffix = detail === "" ? "" : `（GitHub: ${detail}）`;
	if (
		status === 429 ||
		(status === 403 &&
			(headers.get("x-ratelimit-remaining") === "0" ||
				headers.has("retry-after")))
	) {
		return `GitHub の API の利用上限に達しました。${resetHint(headers)}やり直してください${suffix}`;
	}
	switch (status) {
		case 401:
			return `agent の GitHub App の認証が通りませんでした。App ID と秘密鍵の設定を確かめてください${suffix}`;
		case 403:
			return `agent の GitHub App にこの操作の権限がありません${suffix}`;
		case 404:
			return `repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません${suffix}`;
		case 409:
			return `repo の状態と食い違いました（空の repo や、同時に行われた変更など）${suffix}`;
		case 410:
			return `repo で Issue が無効になっています${suffix}`;
		case 422:
			return `GitHub が内容を受け付けませんでした${suffix}`;
		default:
			return status >= 500
				? `GitHub 側でエラーが起きました（${status}）。しばらくしてからやり直してください${suffix}`
				: `GitHub がエラーを返しました（${status}）${suffix}`;
	}
}

function resetHint(headers: Headers): string {
	const retryAfter = Number(headers.get("retry-after"));
	if (Number.isFinite(retryAfter) && retryAfter > 0) {
		return `${Math.ceil(retryAfter / 60)} 分ほど待ってから`;
	}
	const reset = Number(headers.get("x-ratelimit-reset"));
	if (Number.isFinite(reset) && reset > 0) {
		return `${new Date(reset * 1000).toISOString()} 以降に`;
	}
	return "しばらくしてから";
}
