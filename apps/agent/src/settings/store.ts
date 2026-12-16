import type { ChatChannel } from "../channels/resolver";
import { PLATFORMS, parsePlatform } from "../chat/platforms";
import { isToolGroup, type ToolGroup } from "../conversation/tool-groups";
import type { ChannelBinding, Platform } from "../types";

/** Who may use the agent and who is a root admin besides the platform's own admins. */
export interface AccessSettings {
	/** Whether the Slack workspace's guests (multi- and single-channel) may use the agent. */
	slackAllowGuests: boolean;
	/** The IDs of the Discord roles whose members may use the agent; empty, every member of the server may. */
	discordAllowedRoles: readonly string[];
	/**
	 * The IDs of the Discord roles whose members are root admins of the agent, besides the server's owner and those
	 * with Administrator or Manage Server.
	 */
	discordAdminRoles: readonly string[];
}

/** The {@link AccessSettings} of a deployment none were set on: no guests, every member, no extra admin roles. */
export const DEFAULT_ACCESS: AccessSettings = {
	slackAllowGuests: false,
	discordAllowedRoles: [],
	discordAdminRoles: [],
};

/** Where the deployment's tool groups are turned off: on every platform, or on one alone. */
export type DisabledToolScope = "everywhere" | Platform;

/** The tool groups the deployment turned off, as {@link SettingsStore.disabledTools} reads them. */
export type DisabledToolSettings = Readonly<
	Partial<Record<DisabledToolScope, readonly ToolGroup[]>>
>;

/**
 * The deployment's settings that the admins change in chat (migrations/0015_settings.sql): who may use the agent,
 * and which tool groups are turned off, for the deployment and per channel. Get the deployment's with
 * {@link settingsStoreFor}.
 *
 * Every setter records the GitHub login of the person who changed it.
 */
export interface SettingsStore {
	/**
	 * @returns The access settings, with {@link DEFAULT_ACCESS}'s value for each one never set.
	 * @throws If a stored value is not of its shape.
	 */
	access(): Promise<AccessSettings>;
	/** Sets the access settings `change` names, leaving the rest. @returns The settings as they now are. */
	setAccess(
		change: Partial<AccessSettings>,
		actor: string,
	): Promise<AccessSettings>;
	/**
	 * @returns The groups turned off per scope; a scope never set is left out.
	 * @throws If the stored value is not of its shape. A group the agent no longer has is logged and dropped.
	 */
	disabledTools(): Promise<DisabledToolSettings>;
	/** Replaces the groups turned off in `scope`. */
	setDisabledTools(
		scope: DisabledToolScope,
		groups: readonly ToolGroup[],
		actor: string,
	): Promise<void>;
	/**
	 * @returns The groups turned off in `channel` in place of the deployment's, or `null` when the channel follows
	 *   the deployment's.
	 * @throws If the stored value is not a JSON array. A group the agent no longer has is logged and dropped.
	 */
	channelDisabledTools(channel: ChatChannel): Promise<ToolGroup[] | null>;
	/** Sets the groups turned off in `channel`; `null` makes it follow the deployment's again. */
	setChannelDisabledTools(
		channel: ChatChannel,
		groups: readonly ToolGroup[] | null,
		actor: string,
	): Promise<void>;
}

type AccessKey =
	| "slack_allow_guests"
	| "discord_allowed_roles"
	| "discord_admin_roles";

const ACCESS_KEYS = {
	slackAllowGuests: "slack_allow_guests",
	discordAllowedRoles: "discord_allowed_roles",
	discordAdminRoles: "discord_admin_roles",
} as const satisfies Record<keyof AccessSettings, AccessKey>;

const DISABLED_TOOLS_KEY = "disabled_tools";

/** {@link SettingsStore} over D1's `deployment_settings` and `channel_tool_settings`. */
export class D1SettingsStore implements SettingsStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async access(): Promise<AccessSettings> {
		const { results } = await this.#db
			.prepare(
				"SELECT key, value FROM deployment_settings WHERE key IN (?, ?, ?)",
			)
			.bind(...Object.values(ACCESS_KEYS))
			.all<{ key: string; value: string }>();
		const stored = new Map(results.map((row) => [row.key, row.value]));
		const read = <T>(key: AccessKey, parse: (value: unknown) => T | null) => {
			const raw = stored.get(key);
			if (raw === undefined) {
				return null;
			}
			const value = parse(JSON.parse(raw));
			if (value === null) {
				throw new Error(`deployment_settings.${key} is not of its shape`);
			}
			return value;
		};
		return {
			slackAllowGuests:
				read(ACCESS_KEYS.slackAllowGuests, booleanOf) ??
				DEFAULT_ACCESS.slackAllowGuests,
			discordAllowedRoles:
				read(ACCESS_KEYS.discordAllowedRoles, stringsOf) ??
				DEFAULT_ACCESS.discordAllowedRoles,
			discordAdminRoles:
				read(ACCESS_KEYS.discordAdminRoles, stringsOf) ??
				DEFAULT_ACCESS.discordAdminRoles,
		};
	}

	async setAccess(
		change: Partial<AccessSettings>,
		actor: string,
	): Promise<AccessSettings> {
		const at = this.#now();
		const statements = Object.entries(change)
			.filter(([, value]) => value !== undefined)
			.map(([name, value]) =>
				this.#db
					.prepare(
						`INSERT INTO deployment_settings (key, value, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4)
						ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by,
							updated_at = excluded.updated_at`,
					)
					.bind(
						ACCESS_KEYS[name as keyof AccessSettings],
						JSON.stringify(value),
						actor,
						at,
					),
			);
		if (statements.length > 0) {
			await this.#db.batch(statements);
		}
		return this.access();
	}

	async disabledTools(): Promise<DisabledToolSettings> {
		const raw = await this.#db
			.prepare("SELECT value FROM deployment_settings WHERE key = ?")
			.bind(DISABLED_TOOLS_KEY)
			.first<string>("value");
		if (raw === null) {
			return {};
		}
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			throw new Error(
				`deployment_settings.${DISABLED_TOOLS_KEY} is not a JSON object`,
			);
		}
		const settings: Partial<Record<DisabledToolScope, ToolGroup[]>> = {};
		for (const [scope, groups] of Object.entries(value)) {
			const known = scope === "everywhere" ? scope : parsePlatform(scope);
			if (known === null) {
				console.warn(
					`deployment_settings.${DISABLED_TOOLS_KEY} names ${scope}, not a platform the agent talks on; ignored`,
				);
				continue;
			}
			settings[known] = groupsOf(
				groups,
				`deployment_settings.${DISABLED_TOOLS_KEY}.${scope}`,
			);
		}
		return settings;
	}

	async setDisabledTools(
		scope: DisabledToolScope,
		groups: readonly ToolGroup[],
		actor: string,
	): Promise<void> {
		// json_set on the stored object, rather than a read and a write, so that two changes to different scopes at
		// once both stay.
		await this.#db
			.prepare(
				`INSERT INTO deployment_settings (key, value, updated_by, updated_at)
				VALUES (?1, json_object(?2, json(?3)), ?4, ?5)
				ON CONFLICT (key) DO UPDATE SET value = json_set(value, '$.' || ?2, json(?3)),
					updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
			)
			.bind(
				DISABLED_TOOLS_KEY,
				scope,
				JSON.stringify(unique(groups)),
				actor,
				this.#now(),
			)
			.run();
	}

	async channelDisabledTools(
		channel: ChatChannel,
	): Promise<ToolGroup[] | null> {
		const raw = await this.#db
			.prepare(
				"SELECT disabled_groups FROM channel_tool_settings WHERE platform = ? AND channel_id = ?",
			)
			.bind(channel.platform, channel.channelId)
			.first<string>("disabled_groups");
		return raw === null
			? null
			: groupsOf(
					JSON.parse(raw),
					`channel_tool_settings of ${channel.platform}:${channel.channelId}`,
				);
	}

	async setChannelDisabledTools(
		channel: ChatChannel,
		groups: readonly ToolGroup[] | null,
		actor: string,
	): Promise<void> {
		if (groups === null) {
			await this.#db
				.prepare(
					"DELETE FROM channel_tool_settings WHERE platform = ? AND channel_id = ?",
				)
				.bind(channel.platform, channel.channelId)
				.run();
			return;
		}
		await this.#db
			.prepare(
				`INSERT INTO channel_tool_settings (platform, channel_id, disabled_groups, updated_by, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5)
				ON CONFLICT (platform, channel_id) DO UPDATE SET disabled_groups = excluded.disabled_groups,
					updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
			)
			.bind(
				channel.platform,
				channel.channelId,
				JSON.stringify(unique(groups)),
				actor,
				this.#now(),
			)
			.run();
	}
}

/** Returns the {@link D1SettingsStore} over the Worker's D1. */
export function settingsStoreFor(env: { DB: D1Database }): SettingsStore {
	return new D1SettingsStore(env.DB);
}

/**
 * Decides which tool groups are off in a conversation: the channel's own when it has them, or else those turned
 * off everywhere and those turned off on the conversation's platform.
 *
 * @param deployment The deployment's, as {@link SettingsStore.disabledTools} reads them.
 * @param channel The channel's, as {@link SettingsStore.channelDisabledTools} reads them.
 * @param platform The conversation's platform, or `null` if it is not known.
 * @returns The groups off, which the conversation takes as `ConversationDeps.disabledTools`.
 * @feature set_disabled_tools
 */
export function disabledGroupsFor(
	deployment: DisabledToolSettings,
	channel: readonly ToolGroup[] | null,
	platform: Platform | null,
): Set<ToolGroup> {
	if (channel !== null) {
		return new Set(channel);
	}
	return new Set([
		...(deployment.everywhere ?? []),
		...(platform === null ? [] : (deployment[platform] ?? [])),
	]);
}

/**
 * Returns the channels of `bindings` that have not turned `group` off (the channel's own setting, or else the
 * deployment's for the channel's platform), in the order given. A feature that posts to a repo's channels on its own
 * (the proposals, the release demos) posts only to these, which is how a channel opts out of it.
 *
 * @throws If the settings cannot be read.
 */
export async function channelsWithGroupOn(
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">,
	bindings: readonly ChannelBinding[],
	group: ToolGroup,
): Promise<ChannelBinding[]> {
	if (bindings.length === 0) {
		return [];
	}
	const deployment = await settings.disabledTools();
	const on: ChannelBinding[] = [];
	for (const binding of bindings) {
		const off = disabledGroupsFor(
			deployment,
			await settings.channelDisabledTools({
				platform: binding.platform,
				channelId: binding.channelId,
			}),
			binding.platform,
		);
		if (!off.has(group)) {
			on.push(binding);
		}
	}
	return on;
}

/** The scopes of {@link DisabledToolSettings}, in the order they are shown. */
export const DISABLED_TOOL_SCOPES: readonly DisabledToolScope[] = [
	"everywhere",
	...PLATFORMS,
];

function groupsOf(value: unknown, where: string): ToolGroup[] {
	if (!Array.isArray(value)) {
		throw new Error(`${where} is not a JSON array`);
	}
	const groups: ToolGroup[] = [];
	for (const each of value) {
		if (typeof each === "string" && isToolGroup(each)) {
			groups.push(each);
		} else {
			console.warn(
				`${where} names ${JSON.stringify(each)}, not a tool group; ignored`,
			);
		}
	}
	return groups;
}

function unique<T>(values: readonly T[]): T[] {
	return [...new Set(values)];
}

function booleanOf(value: unknown): boolean | null {
	return typeof value === "boolean" ? value : null;
}

function stringsOf(value: unknown): string[] | null {
	return Array.isArray(value) && value.every((each) => typeof each === "string")
		? value
		: null;
}
