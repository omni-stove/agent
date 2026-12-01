import type { RepoName } from "../types";

/** A successful preview deployment, as read from a `deployment_status` webhook by {@link readPreviewDeployment}. */
export interface PreviewDeployment {
	/** `repository.full_name`. */
	repo: RepoName;
	/** The deployed commit's full SHA, in lower case. */
	sha: string;
	/** Where the deployment can be opened: `deployment_status.environment_url`, an `http(s)` URL. */
	environmentUrl: string;
}

// Hosts name their environments freely: "Production", "Production – app" (Vercel) or "app (Production)"
// (Cloudflare Pages). `production_environment` is set by the hosts that know it, but not by every one.
const PRODUCTION = /\bproduction\b/i;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * Reads a `deployment_status` webhook payload as a preview deployment.
 *
 * Only a status whose `state` is `success`, that has an `environment_url`, and whose environment is not
 * production counts; GitHub's payloads change over time, so only the fields used are checked.
 *
 * @param payload The parsed body of a webhook whose `X-GitHub-Event` is `deployment_status`.
 * @returns The deployment, or `null` for any other status, a production deployment, or a payload lacking a field
 *   this needs (nothing is to be shot for any of them).
 */
export function readPreviewDeployment(
	payload: unknown,
): PreviewDeployment | null {
	if (!isObject(payload)) {
		return null;
	}
	const status = payload.deployment_status;
	const deployment = payload.deployment;
	const repository = payload.repository;
	if (
		!isObject(status) ||
		!isObject(deployment) ||
		!isObject(repository) ||
		status.state !== "success"
	) {
		return null;
	}
	if (
		deployment.production_environment === true ||
		isProductionName(status.environment) ||
		isProductionName(deployment.environment)
	) {
		return null;
	}
	const repo = repository.full_name;
	if (typeof repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
		return null;
	}
	const sha = deployment.sha;
	if (typeof sha !== "string" || !SHA.test(sha)) {
		return null;
	}
	const environmentUrl = httpUrl(status.environment_url);
	if (environmentUrl === null) {
		return null;
	}
	return {
		repo: repo as RepoName,
		sha: sha.toLowerCase(),
		environmentUrl,
	};
}

function isProductionName(name: unknown): boolean {
	return typeof name === "string" && PRODUCTION.test(name);
}

function httpUrl(value: unknown): string | null {
	if (typeof value !== "string" || value === "") {
		return null;
	}
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:"
			? url.href
			: null;
	} catch {
		return null;
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
