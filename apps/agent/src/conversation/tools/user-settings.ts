import {
	formatClock,
	parseTimeZone,
	type TimeZone,
} from "../../i18n/time-zone";
import { configWords } from "../../settings/config-messages";
import type { UserSettingsStore } from "../../settings/user-settings";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";

const OPERATIONS = ["show", "set"] as const;

/** The input of `user_settings`, as the model sends it. `time_zone` is read by `set`. */
export interface UserSettingsInput {
	operation: (typeof OPERATIONS)[number];
	time_zone?: string;
}

/** What `user_settings` returns to the model. */
export interface UserSettingsOutput {
	/** The line to post to the thread. */
	reply: string;
	time_zone: TimeZone;
}

/**
 * Builds the conversation tool `user_settings`, with which a user sees (`show`) or changes (`set`) their own
 * settings. There is one so far: the time zone, by which the agent reads and shows that user's dates and times
 * (reminders, morning agendas, calendar events, meeting times within 10:00–19:00, deadlines of questions). JST until
 * they choose one, and theirs in every channel. Reminders already set keep the zone they were set in. Japanese
 * holidays are days off in every zone, and the channels' digests, restaurants and hotels stay in Japan time.
 * On Slack `/config` opens the same setting as a form.
 *
 * @throws {ToolError} From `run`, when the operation or the time zone cannot be read.
 * @feature user_settings
 */
export function userSettingsTool(deps: {
	userSettings: UserSettingsStore;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}): ConversationTool<UserSettingsInput, UserSettingsOutput> {
	return {
		name: "user_settings",
		description:
			"Show or set the settings of the user who posted: their time zone. It applies from the next turn; never set it only because a post mentions a time in another zone.",
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				time_zone: {
					type: "string",
					description:
						"For set: the IANA name of the zone of the place the user names, e.g. America/New_York.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) => input.operation === "show",
		async run(input, context) {
			const words = configWords(context.locale);
			const now = (deps.now ?? Date.now)();
			if (input.operation === "show") {
				const zone = context.timeZone;
				return {
					reply: words.timeZoneShown(zone, formatClock(now, zone)),
					time_zone: zone,
				};
			}
			const zone =
				input.operation === "set" && typeof input.time_zone === "string"
					? parseTimeZone(input.time_zone)
					: null;
			if (zone === null) {
				throw new ToolError(
					words.unknownZone(String(JSON.stringify(input.time_zone))),
				);
			}
			await deps.userSettings.setTimeZone(context.user, zone);
			return {
				reply: words.timeZoneSet(zone, formatClock(now, zone)),
				time_zone: zone,
			};
		},
	};
}
