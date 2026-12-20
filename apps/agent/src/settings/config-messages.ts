import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneLabel } from "../i18n/time-zone";

/**
 * The words of the settings modal (`/config`) and of `user_settings`, in each language.
 *
 * @example
 *   configWords(locale).timeZoneSet(zone, now);
 */
export const configWords = dictionary({
	ja: {
		title: "設定",
		submit: "保存",
		close: "閉じる",
		timeZone: "自分のタイムゾーン",
		otherZone: "一覧に無いタイムゾーン",
		otherZoneHint: "例: America/Denver（上の選択より優先）",
		tools: "このチャンネルのツール（管理者）",
		toolsHint: "止める・使えるようにするものを1つ選ぶ",
		turnOff: (group: string) => `止める: ${group}`,
		turnOn: (group: string) => `使えるようにする: ${group}`,
		follow: "全体の設定に戻す",
		guests: "Slack のゲスト（ルート管理者）",
		guestsAllowed: "使える",
		guestsRefused: "使えない",
		unknownZone: (given: string) =>
			`${given} というタイムゾーンはありません。America/New_York のように「地域/都市」で指定してください`,
		timeZoneShown: (zone: TimeZone, now: string) =>
			`あなたのタイムゾーンは ${zoneLabel(zone)}（今は ${now}）です`,
		timeZoneSet: (zone: TimeZone, now: string) =>
			`あなたのタイムゾーンを ${zoneLabel(zone)}（今は ${now}）にしました。設定済みのリマインダーは元のタイムゾーンのまま届きます`,
		nothingChanged: "設定は変わっていません",
		formFailed: (code: string) =>
			`設定の画面を開けませんでした（${code}）。もう一度試してください`,
	},
	en: {
		title: "Settings",
		submit: "Save",
		close: "Close",
		timeZone: "Your time zone",
		otherZone: "A time zone not listed",
		otherZoneHint: "e.g. America/Denver (used over the choice above)",
		tools: "Tools in this channel (admins)",
		toolsHint: "Choose one to turn off or on",
		turnOff: (group) => `Turn off: ${group}`,
		turnOn: (group) => `Turn on: ${group}`,
		follow: "Follow the deployment's settings",
		guests: "Slack guests (root admins)",
		guestsAllowed: "May use the agent",
		guestsRefused: "May not use the agent",
		unknownZone: (given) =>
			`There is no time zone ${given}. Give it as region/city, like America/New_York`,
		timeZoneShown: (zone, now) =>
			`Your time zone is ${zoneLabel(zone)} (now ${now})`,
		timeZoneSet: (zone, now) =>
			`Your time zone is now ${zoneLabel(zone)} (now ${now}). Reminders already set keep the time zone they were set in`,
		nothingChanged: "No setting was changed",
		formFailed: (code) =>
			`The settings form could not be opened (${code}). Please try again`,
	},
});
