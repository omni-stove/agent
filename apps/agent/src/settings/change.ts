import type { ChatChannel } from "../channels/resolver";
import { isToolGroup, type ToolGroup } from "../conversation/tool-groups";
import type { Locale } from "../i18n/locale";
import type { ChatUser, UserRegistry } from "../types";
import { checkAdmin, type Outcome } from "../users/access";
import type { AdminCheck } from "../users/admins";
import { userWords } from "../users/messages";
import {
	settingsWords,
	type ToolSettingScope,
	type ToolSettingsView,
} from "./messages";
import {
	type AccessSettings,
	disabledGroupsFor,
	type SettingsStore,
} from "./store";

/** A change of the access settings as the model asks for it; each field left out stays as it is. */
export interface AccessChange {
	/** Slack alone. */
	allowGuests?: boolean;
	/** Discord alone: role IDs or role mentions. */
	allowedRoles?: readonly string[];
	/** Discord alone: role IDs or role mentions. */
	adminRoles?: readonly string[];
}

// Discord's IDs are snowflakes: 64-bit integers written in decimal.
const SNOWFLAKE = /^\d{1,20}$/;

/**
 * Changes the access settings of the actor's platform, for `input.actor`, who must be registered and a root admin
 * (`rootAdminCheckFor`): an appointed admin who could widen who is an admin would not need the root admins.
 * `set_access` calls it.
 *
 * @param input `change` may name only the settings of the actor's platform: `allowGuests` on Slack, the roles on
 *   Discord; Teams has none.
 * @param locale The language of the reason.
 * @returns The settings as they now are, or a reason: the actor is not a registered root admin, the platform has
 *   no such setting, nothing is named, or a role is not a Discord role ID.
 */
export async function changeAccess(
	deps: { users: UserRegistry; root: AdminCheck; settings: SettingsStore },
	input: { actor: ChatUser; change: AccessChange },
	locale: Locale,
): Promise<Outcome<{ access: AccessSettings }>> {
	const words = settingsWords(locale);
	const actor = await checkAdmin(
		{ users: deps.users, admins: deps.root },
		input.actor,
		locale,
	);
	if (!actor.ok) {
		return actor.reason === userWords(locale).notAdmin
			? { ok: false, reason: words.notRootAdmin }
			: actor;
	}
	const { platform } = input.actor;
	if (platform === "teams") {
		return { ok: false, reason: words.noAccessOnTeams };
	}
	const { allowGuests, allowedRoles, adminRoles } = input.change;
	const given = [
		...(allowGuests === undefined ? [] : (["allow_guests"] as const)),
		...(allowedRoles === undefined ? [] : (["allowed_roles"] as const)),
		...(adminRoles === undefined ? [] : (["admin_roles"] as const)),
	];
	if (given.length === 0) {
		return { ok: false, reason: words.nothingToChange };
	}
	const foreign = given.filter(
		(field) => (field === "allow_guests") !== (platform === "slack"),
	);
	if (foreign.length > 0) {
		return { ok: false, reason: words.notOnPlatform(platform, foreign) };
	}
	const invalid = [...(allowedRoles ?? []), ...(adminRoles ?? [])].filter(
		(role) => roleIdOf(role) === null,
	);
	if (invalid.length > 0) {
		return { ok: false, reason: words.invalidRoles(invalid) };
	}
	const ids = (roles: readonly string[]) => [
		...new Set(roles.map((role) => roleIdOf(role) as string)),
	];
	const access = await deps.settings.setAccess(
		{
			...(allowGuests === undefined ? {} : { slackAllowGuests: allowGuests }),
			...(allowedRoles === undefined
				? {}
				: { discordAllowedRoles: ids(allowedRoles) }),
			...(adminRoles === undefined
				? {}
				: { discordAdminRoles: ids(adminRoles) }),
		},
		actor.user.githubLogin,
	);
	return { ok: true, access };
}

/** A change of the tool groups turned off, as the model asks for it. */
export interface ToolSettingsChange {
	scope: ToolSettingScope;
	turnOff?: readonly string[];
	turnOn?: readonly string[];
	/** With `scope` `channel` alone: drops the channel's own groups, so that it follows the deployment's again. */
	followDeployment?: boolean;
}

/**
 * Turns tool groups off or on, for `input.actor`, who must be a registered admin of the agent (`checkAdmin`), as
 * binding a channel does. `set_disabled_tools` calls it.
 *
 * `scope` `everywhere` changes the groups off on every platform, `platform` those off on the actor's platform
 * alone, and `channel` the channel's own, which replace the deployment's there; a channel without them starts
 * from the groups off there as things stand.
 *
 * @param locale The language of the reason.
 * @returns The settings as they now are, seen from `input.channel`, or a reason: the actor is not a registered
 *   admin, a group is not one of `TOOL_GROUPS` or is both turned off and on, `followDeployment` is given with a
 *   scope other than `channel` or with groups, or the channel follows the deployment's already.
 */
export async function changeToolSettings(
	deps: { users: UserRegistry; admins: AdminCheck; settings: SettingsStore },
	input: { actor: ChatUser; channel: ChatChannel; change: ToolSettingsChange },
	locale: Locale,
): Promise<Outcome<{ view: ToolSettingsView }>> {
	const words = settingsWords(locale);
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const { scope, turnOff = [], turnOn = [], followDeployment } = input.change;
	const unknown = [...turnOff, ...turnOn].filter((each) => !isToolGroup(each));
	if (unknown.length > 0) {
		return { ok: false, reason: words.unknownGroups(unknown) };
	}
	const off = turnOff as ToolGroup[];
	const on = turnOn as ToolGroup[];
	const both = off.filter((group) => on.includes(group));
	if (both.length > 0) {
		return { ok: false, reason: words.bothOnAndOff(both) };
	}
	const { settings } = deps;
	const login = actor.user.githubLogin;
	if (followDeployment === true) {
		if (scope !== "channel") {
			return { ok: false, reason: words.followOnlyChannel };
		}
		if (off.length > 0 || on.length > 0) {
			return { ok: false, reason: words.followWithChanges };
		}
		if ((await settings.channelDisabledTools(input.channel)) === null) {
			return { ok: false, reason: words.alreadyFollowing };
		}
		await settings.setChannelDisabledTools(input.channel, null, login);
		return {
			ok: true,
			view: await toolSettingsView(settings, input.channel),
		};
	}
	if (off.length === 0 && on.length === 0) {
		return { ok: false, reason: words.nothingToChange };
	}
	const apply = (groups: readonly ToolGroup[]) => [
		...groups.filter((group) => !on.includes(group)),
		...off.filter((group) => !groups.includes(group)),
	];
	const before = await toolSettingsView(settings, input.channel);
	switch (scope) {
		case "channel":
			await settings.setChannelDisabledTools(
				input.channel,
				apply(before.channel ?? before.effective),
				login,
			);
			break;
		case "platform":
			await settings.setDisabledTools(
				input.channel.platform,
				apply(before.platform.groups),
				login,
			);
			break;
		case "everywhere":
			await settings.setDisabledTools(
				"everywhere",
				apply(before.everywhere),
				login,
			);
			break;
	}
	return { ok: true, view: await toolSettingsView(settings, input.channel) };
}

/**
 * Reads the tool groups turned off as seen from `channel`: everywhere, on its platform, in it alone, and in it
 * as things stand. `show_settings` shows it, and the setters return it.
 */
export async function toolSettingsView(
	settings: SettingsStore,
	channel: ChatChannel,
): Promise<ToolSettingsView> {
	const [deployment, ofChannel] = await Promise.all([
		settings.disabledTools(),
		settings.channelDisabledTools(channel),
	]);
	return {
		everywhere: deployment.everywhere ?? [],
		platform: {
			name: channel.platform,
			groups: deployment[channel.platform] ?? [],
		},
		channel: ofChannel,
		effective: [...disabledGroupsFor(deployment, ofChannel, channel.platform)],
	};
}

/** Reads a Discord role as typed: its ID, or its mention `<@&ID>`. @returns The ID, or `null`. */
function roleIdOf(value: string): string | null {
	const id = value.trim().replace(/^<@&(\d+)>$/, "$1");
	return SNOWFLAKE.test(id) ? id : null;
}
