import { channelsConfig } from "../config";
import {
	DEFAULT_LOCALE,
	LOCALES,
	type Locale,
	parseLocale,
} from "../i18n/locale";
import { SENTRY_SLUG } from "../sentry/api";
import type {
	ChannelBindingEntry,
	ChannelResolver,
	ChannelsConfig,
	ChannelsFile,
	Platform,
	RepoName,
	SentryProject,
} from "../types";
import type { Outcome } from "../users/access";
import { isPlatformId, PLATFORMS, parsePlatform } from "../users/registry";
import { channelWords } from "./messages";

/** A channel on a chat platform. */
export interface ChatChannel {
	platform: Platform;
	channelId: string;
}

// GitHub owners are at most 39 characters of letters, digits and inner hyphens; repo names allow `.` and `_`
// but cannot be `.` or `..`.
const REPO_NAME =
	/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/**
 * Normalizes a repo as a user typed it: `owner/name`, or its github.com URL (with or without `.git`).
 *
 * @returns The repo, or `null` if it cannot be a GitHub repo.
 */
export function parseRepoName(value: string): RepoName | null {
	const repo = value
		.trim()
		.replace(/^(?:https?:\/\/)?github\.com\//i, "")
		.replace(/\.git$/, "")
		.replace(/\/$/, "");
	return REPO_NAME.test(repo) ? (repo as RepoName) : null;
}

/**
 * Checks that `value` has the shape of apps/agent/config/channels.json: every binding names a known platform,
 * a channel ID and an `owner/name` repo, and optionally a Sentry project by its slugs and a `locale`; no channel is bound twice,
 * and bindings of the same repo do not name different Sentry projects.
 *
 * @param value The parsed JSON.
 * @returns `value`, typed.
 * @throws With every problem found, one per line.
 */
export function validateChannelsConfig(value: unknown): ChannelsConfig {
	const channels = (value as { channels?: unknown } | null)?.channels;
	if (!Array.isArray(channels)) {
		throw new Error('channels.json must be an object with a "channels" array');
	}
	const problems: string[] = [];
	const seen = new Set<string>();
	const sentryOfRepo = new Map<string, string>();
	for (const [index, entry] of channels.entries()) {
		const binding = entry as Partial<
			Record<keyof ChannelBindingEntry, unknown>
		>;
		const { platform, channelId, repo, sentry, locale } = binding ?? {};
		if (
			typeof platform !== "string" ||
			parsePlatform(platform) === null ||
			typeof channelId !== "string" ||
			!isPlatformId(channelId) ||
			typeof repo !== "string" ||
			parseRepoName(repo) !== repo
		) {
			problems.push(
				`channels[${index}] must be {"platform": one of ${PLATFORMS.join(", ")}, "channelId": "...", "repo": "owner/name"}`,
			);
			continue;
		}
		const key = channelKey({ platform, channelId });
		if (seen.has(key)) {
			problems.push(`channels[${index}] binds ${key} a second time`);
		}
		seen.add(key);
		if (locale !== undefined && parseLocale(locale) === null) {
			problems.push(
				`channels[${index}].locale must be one of ${LOCALES.join(", ")}`,
			);
		}
		if (sentry === undefined) {
			continue;
		}
		if (!isSentryProject(sentry)) {
			problems.push(
				`channels[${index}].sentry must be {"org": "<slug>", "project": "<slug>"} with lowercase slugs`,
			);
			continue;
		}
		const project = `${sentry.org}/${sentry.project}`;
		const repoKey = repo.toLowerCase();
		const earlier = sentryOfRepo.get(repoKey);
		if (earlier !== undefined && earlier !== project) {
			problems.push(
				`channels[${index}] names Sentry project ${project} for ${repo}, which another binding names ${earlier} for`,
			);
		}
		sentryOfRepo.set(repoKey, earlier ?? project);
	}
	if (problems.length > 0) {
		throw new Error(problems.join("\n"));
	}
	return value as ChannelsConfig;
}

function isSentryProject(value: unknown): value is SentryProject {
	const project = value as Partial<Record<keyof SentryProject, unknown>> | null;
	return (
		typeof project === "object" &&
		project !== null &&
		!Array.isArray(project) &&
		typeof project.org === "string" &&
		SENTRY_SLUG.test(project.org) &&
		typeof project.project === "string" &&
		SENTRY_SLUG.test(project.project)
	);
}

/** Returns the `platform:channelId` form a channel is named by in messages and keys. */
export function channelKey(channel: {
	platform: string;
	channelId: string;
}): string {
	return `${channel.platform}:${channel.channelId}`;
}

/** {@link ChannelResolver} over the bindings of channels.json. */
export class ConfigChannelResolver implements ChannelResolver {
	readonly #repos = new Map<string, RepoName>();

	/** @throws If `config` is not valid (see {@link validateChannelsConfig}). */
	constructor(config: ChannelsFile) {
		for (const binding of validateChannelsConfig(config).channels) {
			this.#repos.set(channelKey(binding), binding.repo as RepoName);
		}
	}

	resolve(channel: ChatChannel): RepoName | null {
		return this.#repos.get(channelKey(channel)) ?? null;
	}
}

let bundled: ConfigChannelResolver | null = null;

/**
 * Returns the resolver for the bindings bundled into the Worker (apps/agent/config/channels.json as deployed).
 *
 * Built on first use rather than at import, so that a broken file fails the requests that need it instead of
 * every route of the Worker.
 */
export function bundledChannelResolver(): ConfigChannelResolver {
	bundled ??= new ConfigChannelResolver(channelsConfig);
	return bundled;
}

/**
 * Finds the repo that requests in `channel` are filed in.
 *
 * @param locale The language of the reason.
 * @returns The repo, or a reason asking the user to have the channel bound.
 */
export function repoForChannel(
	resolver: ChannelResolver,
	channel: ChatChannel,
	// Still defaulted: a card action in agents/thread-session.ts reads only the repo and passes no language.
	locale: Locale = DEFAULT_LOCALE,
): Outcome<{ repo: RepoName }> {
	const repo = resolver.resolve(channel);
	if (repo === null) {
		return { ok: false, reason: channelWords(locale).notBound };
	}
	return { ok: true, repo };
}
