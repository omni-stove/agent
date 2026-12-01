import type { PreviewLogin, RepoName } from "../types";

/**
 * The `PREVIEW_LOGINS` secret cannot be read. The message never quotes the secret, so that it can be logged.
 */
export class PreviewLoginsError extends Error {
	override readonly name = "PreviewLoginsError";
}

/**
 * Finds how to sign in to `repo`'s previews in the `PREVIEW_LOGINS` secret (JSON keyed by `owner/name`, see
 * `PreviewLogins`). The key is matched without regard to case, as GitHub matches repo names.
 *
 * @param raw The secret, or `undefined` when it is not set.
 * @returns The repo's entry, or `null` when the secret is unset or has no entry for the repo (its previews are
 *   shot signed out).
 * @throws {PreviewLoginsError} If the secret is not JSON of that shape, or the repo's entry is malformed (no
 *   `loginPath` starting with `/`, `fields` that are not non-empty selectors mapped to strings, or an empty
 *   `submit`). The error does not quote the secret.
 */
export function previewLoginFor(
	raw: string | undefined,
	repo: RepoName,
): PreviewLogin | null {
	if (raw === undefined || raw.trim() === "") {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		// JSON.parse's message quotes the text around the error, which may be a password.
		throw new PreviewLoginsError("PREVIEW_LOGINS is not valid JSON");
	}
	if (!isObject(parsed)) {
		throw new PreviewLoginsError("PREVIEW_LOGINS is not a JSON object");
	}
	const key = Object.keys(parsed).find(
		(each) => each.toLowerCase() === repo.toLowerCase(),
	);
	if (key === undefined) {
		return null;
	}
	const entry = parsed[key];
	if (!isObject(entry)) {
		throw new PreviewLoginsError(`PREVIEW_LOGINS["${key}"] is not an object`);
	}
	const { loginPath, fields, submit } = entry;
	if (
		typeof loginPath !== "string" ||
		!loginPath.startsWith("/") ||
		loginPath.startsWith("//")
	) {
		throw new PreviewLoginsError(
			`PREVIEW_LOGINS["${key}"].loginPath is not a path starting with a single /`,
		);
	}
	if (
		!isObject(fields) ||
		Object.entries(fields).some(
			([selector, value]) =>
				selector.trim() === "" || typeof value !== "string",
		)
	) {
		throw new PreviewLoginsError(
			`PREVIEW_LOGINS["${key}"].fields is not an object of CSS selectors to strings`,
		);
	}
	if (typeof submit !== "string" || submit.trim() === "") {
		throw new PreviewLoginsError(
			`PREVIEW_LOGINS["${key}"].submit is not a CSS selector`,
		);
	}
	return { loginPath, fields: fields as Record<string, string>, submit };
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
