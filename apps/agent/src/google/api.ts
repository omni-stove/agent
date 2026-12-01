/** Google's JSON error body, as far as it is read here. */
interface GoogleErrorBody {
	error?: {
		status?: string;
		errors?: { reason?: string }[];
		details?: { reason?: string }[];
	};
}

/**
 * Why a Google API call failed, as far as what to tell the user depends on it.
 *
 * - `rateLimited`: the project's or the user's rate limit.
 * - `apiDisabled`: the API is not enabled on the Google Cloud project.
 * - `unauthorized`: the access token was refused (401).
 * - `insufficientScope`: the token lacks the OAuth scope the call needs.
 * - `forbiddenOrMissing`: the user cannot access the file, or it does not exist (other 403s and 404).
 * - `tooLarge`: the file is over Drive's export size limit.
 * - `other`: anything else (5xx, 400…).
 */
export type GoogleFailure =
	| "rateLimited"
	| "apiDisabled"
	| "unauthorized"
	| "insufficientScope"
	| "forbiddenOrMissing"
	| "tooLarge"
	| "other";

/**
 * Returns the reason Google gives in an error response's JSON body: the first `errors[].reason` (Drive's
 * v2-style errors), else the first `details[].reason` (`ErrorInfo`), else `status`. Reads the body.
 *
 * @returns `undefined` when the body is not JSON or names no reason.
 */
export async function errorReason(
	response: Response,
): Promise<string | undefined> {
	try {
		const body = (await response.json()) as GoogleErrorBody;
		return (
			body?.error?.errors?.[0]?.reason ??
			body?.error?.details?.[0]?.reason ??
			body?.error?.status
		);
	} catch {
		return undefined;
	}
}

/**
 * Classifies a failed Google API call from its HTTP `status` and the `reason` from {@link errorReason}.
 * When several apply, the first of rate limit, size, API disabled, 401, scope and 403/404 wins.
 */
export function classifyGoogleFailure(
	status: number,
	reason: string | undefined,
): GoogleFailure {
	// Drive reports its rate limits and the export size limit as 403, not as 429 or 413.
	if (
		status === 429 ||
		reason === "rateLimitExceeded" ||
		reason === "userRateLimitExceeded" ||
		reason === "RATE_LIMIT_EXCEEDED"
	) {
		return "rateLimited";
	}
	if (reason === "exportSizeLimitExceeded") {
		return "tooLarge";
	}
	if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
		return "apiDisabled";
	}
	if (status === 401) {
		return "unauthorized";
	}
	if (
		reason === "insufficientPermissions" ||
		reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT"
	) {
		return "insufficientScope";
	}
	if (status === 403 || status === 404) {
		return "forbiddenOrMissing";
	}
	return "other";
}
