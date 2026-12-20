import {
	Modal,
	type ModalElement,
	Select,
	SelectOption,
	TextInput,
} from "chat";
import type { ChatChannel } from "../channels/resolver";
import { isToolGroup, TOOL_GROUPS } from "../conversation/tool-groups";
import { DEFAULT_LOCALE, type Locale, parseLocale } from "../i18n/locale";
import {
	DEFAULT_TIME_ZONE,
	formatClock,
	parseTimeZone,
	type TimeZone,
} from "../i18n/time-zone";
import type { ChatUser, UserRegistry } from "../types";
import { checkAdmin } from "../users/access";
import type { AdminCheck } from "../users/admins";
import {
	changeAccess,
	changeToolSettings,
	type ToolSettingsChange,
	toolSettingsView,
} from "./change";
import { configWords } from "./config-messages";
import { settingsWords, type ToolSettingsView } from "./messages";
import type { SettingsStore } from "./store";
import type { UserSettingsStore } from "./user-settings";

/** The callback ID of {@link configModal}. */
export const CONFIG_MODAL = "config";

const TIME_ZONE_FIELD = "time_zone";
const OTHER_ZONE_FIELD = "other_time_zone";
const TOOLS_FIELD = "tools";
const GUESTS_FIELD = "guests";
const FOLLOW = "follow";
const ALLOWED = "allowed";
const REFUSED = "refused";
// Slack's limit of an option's text.
const MAX_OPTION_LABEL = 75;

/** The zones offered to choose from, west to east; any other is typed. */
const OFFERED_ZONES: readonly TimeZone[] = [
	"Pacific/Honolulu",
	"America/Los_Angeles",
	"America/Denver",
	"America/Chicago",
	"America/New_York",
	"America/Sao_Paulo",
	"UTC",
	"Europe/London",
	"Europe/Paris",
	"Europe/Berlin",
	"Europe/Helsinki",
	"Africa/Nairobi",
	"Asia/Dubai",
	"Asia/Kolkata",
	"Asia/Bangkok",
	"Asia/Jakarta",
	"Asia/Singapore",
	"Asia/Shanghai",
	"Asia/Taipei",
	"Asia/Seoul",
	DEFAULT_TIME_ZONE,
	"Australia/Sydney",
	"Pacific/Auckland",
];

/** What the settings modal reads and changes. */
export interface ConfigDeps {
	users: UserRegistry;
	/** Everyone who may change the channel's tools (`anyAdmin`). */
	admins: AdminCheck;
	/** Who may change who may use the agent (`rootAdminCheckFor`). */
	root: AdminCheck;
	settings: SettingsStore;
	userSettings: UserSettingsStore;
}

/** What the modal shows of the settings as they are. */
export interface ConfigView {
	timeZone: TimeZone;
	/** The tool groups as seen from the channel; `null` for a user who may not change them. */
	tools: ToolSettingsView | null;
	/** Whether Slack guests may use the agent; `null` for a user who may not change it, and off Slack. */
	guests: boolean | null;
}

/** Where the modal was opened: the command's channel (the Chat SDK's ID) and `CommandSupport.receipt`. */
export interface ConfigOrigin {
	channelId: string;
	locale: Locale;
	receipt: object;
}

/** The private metadata of the modal: its origin, and the values it showed, so that only those changed are set. */
export interface ConfigMetadata extends ConfigOrigin {
	timeZone: TimeZone;
	guests: boolean | null;
}

/** Reads what {@link configModal} shows `user` in `channel`. */
export async function configView(
	deps: ConfigDeps,
	user: ChatUser,
	channel: ChatChannel,
): Promise<ConfigView> {
	const allowed = async (admins: AdminCheck) =>
		(await checkAdmin({ users: deps.users, admins }, user, DEFAULT_LOCALE)).ok;
	const [timeZone, tools, guests] = await Promise.all([
		deps.userSettings.timeZone(user),
		allowed(deps.admins).then((ok) =>
			ok ? toolSettingsView(deps.settings, channel) : null,
		),
		user.platform === "slack"
			? allowed(deps.root).then(async (ok) =>
					ok ? (await deps.settings.access()).slackAllowGuests : null,
				)
			: null,
	]);
	return { timeZone, tools, guests };
}

/**
 * Builds the settings modal `/config` opens: the user's own time zone, chosen or typed; for the agent's admins, one
 * tool group to turn off or on in the channel; and for Slack's root admins, whether guests may use the agent. Apply
 * what was submitted with {@link applyConfig}.
 *
 * @param now Unix epoch milliseconds, at which each zone's time is shown.
 * @feature user_settings
 */
export function configModal(
	view: ConfigView,
	origin: ConfigOrigin,
	now: number,
): ModalElement {
	const { locale } = origin;
	const words = configWords(locale);
	// The runtime may write a zone by another of its names, so the zones are compared as it writes them.
	const zones = OFFERED_ZONES.map((zone) => parseTimeZone(zone) ?? zone);
	if (!zones.includes(view.timeZone)) {
		zones.unshift(view.timeZone);
	}
	const metadata: ConfigMetadata = {
		...origin,
		timeZone: view.timeZone,
		guests: view.guests,
	};
	return Modal({
		callbackId: CONFIG_MODAL,
		title: words.title,
		submitLabel: words.submit,
		closeLabel: words.close,
		privateMetadata: JSON.stringify(metadata),
		children: [
			Select({
				id: TIME_ZONE_FIELD,
				label: words.timeZone,
				initialOption: view.timeZone,
				options: zones.map((zone) =>
					SelectOption({
						label: `${zone}（${formatClock(now, zone)}）`,
						value: zone,
					}),
				),
			}),
			TextInput({
				id: OTHER_ZONE_FIELD,
				label: words.otherZone,
				placeholder: words.otherZoneHint,
				optional: true,
			}),
			...(view.tools === null
				? []
				: [
						Select({
							id: TOOLS_FIELD,
							label: words.tools,
							placeholder: words.toolsHint,
							optional: true,
							options: toolOptions(view.tools, locale),
						}),
					]),
			...(view.guests === null
				? []
				: [
						Select({
							id: GUESTS_FIELD,
							label: words.guests,
							initialOption: view.guests ? ALLOWED : REFUSED,
							options: [
								SelectOption({ label: words.guestsAllowed, value: ALLOWED }),
								SelectOption({ label: words.guestsRefused, value: REFUSED }),
							],
						}),
					]),
		],
	});
}

/**
 * Reads the private metadata of {@link configModal}.
 *
 * @returns `null` if it does not parse.
 */
export function parseConfigMetadata(
	metadata: string | undefined,
): ConfigMetadata | null {
	let parsed: Partial<Record<keyof ConfigMetadata, unknown>> | null;
	try {
		parsed = JSON.parse(metadata ?? "null");
	} catch {
		return null;
	}
	const { channelId, locale, receipt, timeZone, guests } = parsed ?? {};
	return typeof channelId !== "string" ||
		typeof receipt !== "object" ||
		receipt === null ||
		typeof timeZone !== "string"
		? null
		: {
				channelId,
				locale: parseLocale(locale) ?? DEFAULT_LOCALE,
				receipt,
				timeZone,
				guests: typeof guests === "boolean" ? guests : null,
			};
}

/**
 * Sets what `user` changed in a submitted {@link configModal}; who may change the tools and the guests is checked
 * again here.
 *
 * @param input `values` are the modal's, and `shown` its metadata.
 * @returns The text to tell the user, the time zone's change first; or, when something is refused, the field and the
 *   reason to show on it. The tools are then set already if it is the guests that are refused, and the time zone is
 *   not set.
 * @feature user_settings
 */
export async function applyConfig(
	deps: ConfigDeps,
	input: {
		user: ChatUser;
		channel: ChatChannel;
		values: Readonly<Record<string, string>>;
		shown: ConfigMetadata;
		now: number;
	},
): Promise<
	{ ok: true; reply: string } | { ok: false; field: string; reason: string }
> {
	const { user, channel, values, shown } = input;
	const { locale } = shown;
	const words = configWords(locale);
	const typed = values[OTHER_ZONE_FIELD]?.trim() ?? "";
	const given = typed === "" ? (values[TIME_ZONE_FIELD] ?? "") : typed;
	const zone = given === "" ? shown.timeZone : parseTimeZone(given);
	if (zone === null) {
		return {
			ok: false,
			field: typed === "" ? TIME_ZONE_FIELD : OTHER_ZONE_FIELD,
			reason: words.unknownZone(given),
		};
	}
	const lines: string[] = [];
	const change = toolChange(values[TOOLS_FIELD]);
	if (change !== null) {
		const changed = await changeToolSettings(
			deps,
			{ actor: user, channel, change },
			locale,
		);
		if (!changed.ok) {
			return { ok: false, field: TOOLS_FIELD, reason: changed.reason };
		}
		lines.push(
			change.followDeployment === true
				? settingsWords(locale).channelFollowing(changed.view)
				: settingsWords(locale).toolsSet("channel", changed.view),
		);
	}
	const guests = values[GUESTS_FIELD];
	if (
		shown.guests !== null &&
		(guests === ALLOWED || guests === REFUSED) &&
		(guests === ALLOWED) !== shown.guests
	) {
		const changed = await changeAccess(
			deps,
			{ actor: user, change: { allowGuests: guests === ALLOWED } },
			locale,
		);
		if (!changed.ok) {
			return { ok: false, field: GUESTS_FIELD, reason: changed.reason };
		}
		lines.push(settingsWords(locale).accessSet(user.platform, changed.access));
	}
	// Set last, as a refusal above keeps the modal open with `shown.timeZone` as it was, and a zone set already would
	// then make changing it back read as no change. Comparing with the stored zone instead would let a modal left
	// open overwrite a zone changed elsewhere since.
	if (zone !== shown.timeZone) {
		await deps.userSettings.setTimeZone(user, zone);
		lines.unshift(words.timeZoneSet(zone, formatClock(input.now, zone)));
	}
	return {
		ok: true,
		reply: lines.length === 0 ? words.nothingChanged : lines.join("\n\n"),
	};
}

function toolOptions(view: ToolSettingsView, locale: Locale) {
	const words = configWords(locale);
	const names = settingsWords(locale).groupNames;
	const off = new Set(view.effective);
	const options = Object.keys(TOOL_GROUPS)
		.filter(isToolGroup)
		.map((group) =>
			SelectOption({
				label: (off.has(group)
					? words.turnOn(names[group])
					: words.turnOff(names[group])
				).slice(0, MAX_OPTION_LABEL),
				value: `${off.has(group) ? "on" : "off"}:${group}`,
			}),
		);
	return view.channel === null
		? options
		: [SelectOption({ label: words.follow, value: FOLLOW }), ...options];
}

function toolChange(value: string | undefined): ToolSettingsChange | null {
	if (value === FOLLOW) {
		return { scope: "channel", followDeployment: true };
	}
	const [state, group] = value?.split(":") ?? [];
	if (group === undefined) {
		return null;
	}
	return state === "on"
		? { scope: "channel", turnOn: [group] }
		: { scope: "channel", turnOff: [group] };
}
