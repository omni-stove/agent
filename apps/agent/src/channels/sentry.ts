import { channelsConfig } from "../config";
import type { ChannelsConfig, SentryProject } from "../types";

/**
 * Finds the Sentry project that reports `repo`'s errors, from the `sentry` of the channel bindings of the repo.
 *
 * @param repo `owner/name`, matched case-insensitively as GitHub does.
 * @param config The bindings; defaults to the ones bundled into the Worker (apps/agent/config/channels.json),
 *   which `validateChannelsConfig` keeps from naming two projects for one repo.
 * @returns The project, or `null` if no binding of the repo names one.
 */
export function sentryProjectFor(
	repo: string,
	config: ChannelsConfig = channelsConfig,
): SentryProject | null {
	const wanted = repo.toLowerCase();
	for (const binding of config.channels) {
		if (binding.repo.toLowerCase() === wanted && binding.sentry !== undefined) {
			return { org: binding.sentry.org, project: binding.sentry.project };
		}
	}
	return null;
}
