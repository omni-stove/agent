import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { sentryWords } from "./messages";

/** The base URL of Sentry's REST API on sentry.io; paths given to {@link SentryApi.get} are relative to it. */
export const SENTRY_API = "https://sentry.io/api/0/";

/** Sentry's organization and project slugs; they go into API paths, so `.` (and with it `..`) is refused. */
export const SENTRY_SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/;

/**
 * Why a Sentry API call failed, as far as what to tell the user depends on it.
 *
 * - `notConfigured`: `SENTRY_TOKEN` is not set, so nothing was sent.
 * - `unreachable`: the request could not be sent or got no response.
 * - `invalidResponse`: Sentry answered a success without JSON.
 * - `rateLimited`: 429.
 * - `unauthorized`: the token was refused (401).
 * - `forbidden`: the token cannot see the organization or project, or lacks a scope (403).
 * - `notFound`: the organization, project, issue or event does not exist (404).
 * - `other`: anything else (5xx, 400…).
 */
export type SentryFailure =
	| "notConfigured"
	| "unreachable"
	| "invalidResponse"
	| "rateLimited"
	| "unauthorized"
	| "forbidden"
	| "notFound"
	| "other";

/**
 * A Sentry API call that failed, with why. `status` is the HTTP status (`0` when there was no response) and
 * `detail` is Sentry's own `detail`, in English, when it gave one.
 */
export class SentryApiError extends Error {
	override readonly name = "SentryApiError";
	readonly failure: SentryFailure;
	readonly status: number;
	readonly detail: string | undefined;

	constructor(
		failure: SentryFailure,
		status: number,
		detail: string | undefined,
		options?: ErrorOptions,
	) {
		super(
			`Sentry API failed: ${failure} ${status}${detail === undefined ? "" : ` ${detail}`}`,
			options,
		);
		this.failure = failure;
		this.status = status;
		this.detail = detail;
	}
}

/**
 * Returns the `detail` Sentry gives in an error response's JSON body (`{"detail": "..."}`). Reads the body.
 *
 * @returns `undefined` when the body is not JSON or has no string `detail`.
 */
export async function sentryErrorDetail(
	response: Response,
): Promise<string | undefined> {
	try {
		const body = (await response.json()) as { detail?: unknown } | null;
		return typeof body?.detail === "string" ? body.detail : undefined;
	} catch {
		return undefined;
	}
}

/** Classifies a Sentry API call that answered with the error `status`. */
export function classifySentryFailure(status: number): SentryFailure {
	switch (status) {
		case 429:
			return "rateLimited";
		case 401:
			return "unauthorized";
		case 403:
			return "forbidden";
		case 404:
			return "notFound";
		default:
			return "other";
	}
}

/**
 * Returns a short reason for `error` in `locale`, without a closing period, for the reader's and the regression
 * check's messages. A `notFound` is described by the caller, which knows what was missing.
 *
 * @param locale The language of the reason.
 */
export function sentryFailureReason(
	error: SentryApiError,
	// Optional because references/sentry.ts, outside this module, does not pass one yet.
	locale: Locale = DEFAULT_LOCALE,
): string {
	const words = sentryWords(locale);
	switch (error.failure) {
		case "notConfigured":
			return words.notConfigured;
		case "unreachable":
			return words.unreachable;
		case "invalidResponse":
			return words.invalidResponse(error.status);
		case "rateLimited":
			return words.rateLimited;
		case "unauthorized":
			return words.unauthorized;
		case "forbidden":
			return words.forbidden;
		case "notFound":
			return words.notFound;
		case "other":
			return words.other(error.status, error.detail);
	}
}

/**
 * Calls Sentry's REST API with one auth token (`SENTRY_TOKEN`, with the scopes `event:read`, `project:read` and
 * `org:read`). Shared by the reference reader and the regression check, which turn the errors into their own
 * messages.
 */
export class SentryApi {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #base: string;

	/**
	 * @param deps `token` is `SENTRY_TOKEN`; empty or unset, every call fails as `notConfigured` without being
	 *   sent. `fetch` defaults to the global one; tests pass a fake Sentry API. `baseUrl` defaults to
	 *   {@link SENTRY_API}.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		baseUrl?: string;
	}) {
		this.#token = deps.token?.trim() ?? "";
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#base = deps.baseUrl ?? SENTRY_API;
	}

	/** Whether a token is set, so that callers can say Sentry is not set up before doing other work. */
	get configured(): boolean {
		return this.#token !== "";
	}

	/**
	 * GETs `path` (relative to the base URL, without a query) with `query` and returns the JSON answer.
	 *
	 * @param query Repeated keys are given as arrays.
	 * @throws {SentryApiError} When the token is not set, Sentry cannot be reached, answers an error status, or
	 *   answers a success without JSON.
	 */
	async get<T>(
		path: string,
		query: Record<string, string | string[]> = {},
	): Promise<T> {
		if (!this.configured) {
			throw new SentryApiError("notConfigured", 0, undefined);
		}
		const search = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) {
			for (const item of Array.isArray(value) ? value : [value]) {
				search.append(key, item);
			}
		}
		const queryString = search.toString();
		const url = `${this.#base}${path}${queryString === "" ? "" : `?${queryString}`}`;
		let response: Response;
		try {
			response = await this.#fetch(url, {
				headers: { Authorization: `Bearer ${this.#token}` },
			});
		} catch (error) {
			console.error(`Sentry GET ${path} could not be called`, error);
			throw new SentryApiError("unreachable", 0, undefined, { cause: error });
		}
		if (!response.ok) {
			const detail = await sentryErrorDetail(response);
			console.warn(
				`Sentry GET ${path} failed: ${response.status} ${detail ?? ""}`.trim(),
			);
			throw new SentryApiError(
				classifySentryFailure(response.status),
				response.status,
				detail,
			);
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(
				`Sentry GET ${path} answered ${response.status} without JSON`,
			);
			throw new SentryApiError("invalidResponse", response.status, undefined);
		}
	}
}
