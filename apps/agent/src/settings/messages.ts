import type { ToolGroup } from "../conversation/tool-groups";
import { dictionary } from "../i18n/locale";
import type { Platform } from "../types";
import type { AccessSettings } from "./store";

/** Where `set_disabled_tools` changes the groups turned off, as the model names it. */
export type ToolSettingScope = "channel" | "platform" | "everywhere";

/** What `show_help` and the setters show of the tool groups turned off. */
export interface ToolSettingsView {
	everywhere: readonly ToolGroup[];
	/** The actor's platform and the groups turned off on it alone. */
	platform: { name: Platform; groups: readonly ToolGroup[] };
	/** The channel's own groups, or `null` when it follows the deployment's. */
	channel: readonly ToolGroup[] | null;
	/** The groups off in the channel as things stand. */
	effective: readonly ToolGroup[];
}

/** How each platform is named to people, in every language. */
export const PLATFORM_NAMES: Record<Platform, string> = {
	slack: "Slack",
	discord: "Discord",
	teams: "Teams",
};

/**
 * The words of the settings the admins change in chat, in each language: the reasons a change is refused, and the
 * lines `access`'s `set_rules`, `set_disabled_tools` and `show_help` post.
 *
 * @example
 *   settingsWords(locale).toolsView(view);
 */
export const settingsWords = dictionary({
	ja: {
		groupNames: {
			documents: "資料づくり（Notion・Google）",
			expenses: "経費申請（freee）",
			bookings: "飲食店の予約",
			hotels: "宿探し",
			restaurants: "飲食店探し",
			web: "Web 検索",
			chat_search: "過去の投稿の検索",
			catch_up: "チャンネルの振り返り・自分宛ての未返信（Slack）",
			images: "画像",
			meetings: "日程調整・予定の確認と変更",
			reminders: "リマインダー・朝の予定まとめ・別のチャンネルへの投稿",
			surveys: "質問と回答集め（新しい質問と催促）",
			checklists: "手順のチェックリスト（参加や定期での開始と催促）",
			approvals:
				"社内承認・材料のフォルダ（文書の抜粋が公開チャンネルに出る）",
			tasks: "ToDo（Google Tasks）",
			mail: "メールの返信の下書き・メールの見張り（Gmail）",
			proposals: "毎朝の改善提案",
			release_demos: "リリースのデモ動画",
			notes: "チャンネルの覚え書き",
			channels: "チャンネルの作成",
			pages: "社内ページ",
			api: "外からの API",
		} satisfies Record<ToolGroup, string>,
		notRootAdmin:
			"誰が使えるか・誰が管理者かの設定は、Slack ならワークスペースの管理者かオーナー、Discord ならサーバーの管理権限を持つ人だけが変えられます",
		noAccessOnTeams:
			"Teams には変えられるアクセスの設定がありません。テナントの外の人は使えず、ルート管理者は TEAMS_ADMINS で決まります",
		notOnPlatform: (platform: Platform, fields: readonly string[]) =>
			`${fields.join("、")} は ${PLATFORM_NAMES[platform]} では変えられません`,
		nothingToChange: "変える設定が指定されていません",
		invalidRoles: (roles: readonly string[]) =>
			`${roles.map((role) => JSON.stringify(role)).join("、")} は Discord のロール ID として読めませんでした。ロールのメンションか「ロールIDをコピー」の数字で指定してください`,
		accessSet: (platform: Platform, access: AccessSettings) =>
			`${PLATFORM_NAMES[platform]} のアクセスの設定を変えました（反映まで最大5分かかります）\n${accessLines("ja", platform, access).join("\n")}`,
		unknownGroups: (groups: readonly string[]) =>
			`${groups.map((group) => JSON.stringify(group)).join("、")} はツールのグループではありません`,
		bothOnAndOff: (groups: readonly ToolGroup[]) =>
			`${groups.join("、")} を止めると同時に使えるようにはできません`,
		followOnlyChannel:
			"全体の設定に戻せるのはチャンネルの設定だけです。全体やプラットフォームの設定を変えるときは、止める・使えるようにするグループを指定してください",
		followWithChanges:
			"全体の設定に戻すときは、止める・使えるようにするグループを一緒に指定できません",
		alreadyFollowing: "このチャンネルはすでに全体の設定に従っています",
		toolsSet: (scope: ToolSettingScope, view: ToolSettingsView) =>
			`${scopeName("ja", scope, view.platform.name)}で止めるツールを変えました\n${toolLines("ja", view).join("\n")}`,
		channelFollowing: (view: ToolSettingsView) =>
			`このチャンネルを全体の設定に戻しました\n${toolLines("ja", view).join("\n")}`,
		shown: (view: ToolSettingsView, access: AccessSettings | null) =>
			[
				"ツールの設定",
				...toolLines("ja", view),
				...(access === null
					? []
					: [
							`${PLATFORM_NAMES[view.platform.name]} のアクセスの設定`,
							...accessLines("ja", view.platform.name, access),
						]),
			].join("\n"),
	},
	en: {
		groupNames: {
			documents: "documents (Notion and Google)",
			expenses: "expense applications (freee)",
			bookings: "restaurant bookings",
			hotels: "hotel search",
			restaurants: "restaurant search",
			web: "web search",
			chat_search: "search of past posts",
			catch_up: "catching up on channels and unanswered mentions (Slack)",
			images: "images",
			meetings: "meeting scheduling and calendar",
			reminders: "reminders, morning agendas and posts to other channels",
			surveys:
				"questions to people and collecting answers (new questions and reminders)",
			checklists:
				"checklists of steps (starting on joins or schedules, and reminders)",
			approvals: "approvals and their folders (excerpts go to public channels)",
			tasks: "to-dos (Google Tasks)",
			mail: "email reply drafts and mail watches (Gmail)",
			proposals: "weekday-morning improvement proposals",
			release_demos: "release demo videos",
			notes: "channel notes",
			channels: "channel creation",
			pages: "internal pages",
			api: "the outside API",
		},
		notRootAdmin:
			"Only the workspace's admins and owners on Slack, or those who can manage the server on Discord, can change who may use the agent and who is an admin.",
		noAccessOnTeams:
			"Teams has no access settings to change: people outside the tenant cannot use the agent, and TEAMS_ADMINS sets the root admins.",
		notOnPlatform: (platform, fields) =>
			`${fields.join(", ")} cannot be changed on ${PLATFORM_NAMES[platform]}.`,
		nothingToChange: "No setting to change was given.",
		invalidRoles: (roles) =>
			`${roles.map((role) => JSON.stringify(role)).join(", ")} could not be read as Discord role IDs. Mention the roles or give the numbers "Copy Role ID" copies.`,
		accessSet: (platform, access) =>
			`Changed the access settings of ${PLATFORM_NAMES[platform]} (it takes up to 5 minutes to apply).\n${accessLines("en", platform, access).join("\n")}`,
		unknownGroups: (groups) =>
			`${groups.map((group) => JSON.stringify(group)).join(", ")} ${groups.length === 1 ? "is not a tool group" : "are not tool groups"}.`,
		bothOnAndOff: (groups) =>
			`${groups.join(", ")} cannot be turned off and on at once.`,
		followOnlyChannel:
			"Only a channel can go back to the deployment's settings. To change the deployment's or a platform's, name the groups to turn off or on.",
		followWithChanges:
			"Groups to turn off or on cannot be given with going back to the deployment's settings.",
		alreadyFollowing: "This channel already follows the deployment's settings.",
		toolsSet: (scope, view) =>
			`Changed the tools turned off ${scopeName("en", scope, view.platform.name)}.\n${toolLines("en", view).join("\n")}`,
		channelFollowing: (view) =>
			`This channel follows the deployment's settings again.\n${toolLines("en", view).join("\n")}`,
		shown: (view, access) =>
			[
				"Tool settings",
				...toolLines("en", view),
				...(access === null
					? []
					: [
							`Access settings of ${PLATFORM_NAMES[view.platform.name]}`,
							...accessLines("en", view.platform.name, access),
						]),
			].join("\n"),
	},
});

function scopeName(
	locale: "ja" | "en",
	scope: ToolSettingScope,
	platform: Platform,
): string {
	const name = PLATFORM_NAMES[platform];
	if (locale === "ja") {
		return { channel: "このチャンネル", platform: name, everywhere: "全体" }[
			scope
		];
	}
	return {
		channel: "in this channel",
		platform: `on ${name}`,
		everywhere: "everywhere",
	}[scope];
}

function toolLines(locale: "ja" | "en", view: ToolSettingsView): string[] {
	const names = settingsWords(locale).groupNames;
	const list = (groups: readonly ToolGroup[]) =>
		groups.length === 0
			? locale === "ja"
				? "なし"
				: "none"
			: groups
					.map((group) =>
						locale === "ja"
							? `${group}（${names[group]}）`
							: `${group} (${names[group]})`,
					)
					.join(locale === "ja" ? "、" : ", ");
	const platform = PLATFORM_NAMES[view.platform.name];
	if (locale === "ja") {
		return [
			`- 全体で止めているもの: ${list(view.everywhere)}`,
			`- ${platform} だけで止めているもの: ${list(view.platform.groups)}`,
			`- このチャンネル: ${view.channel === null ? "全体の設定に従う" : `独自の設定（${list(view.channel)}）`}`,
			`- このチャンネルで今止まっているもの: ${list(view.effective)}`,
		];
	}
	return [
		`- Off everywhere: ${list(view.everywhere)}`,
		`- Off on ${platform} alone: ${list(view.platform.groups)}`,
		`- This channel: ${view.channel === null ? "follows the deployment's settings" : `its own settings (${list(view.channel)})`}`,
		`- Off in this channel now: ${list(view.effective)}`,
	];
}

function accessLines(
	locale: "ja" | "en",
	platform: Platform,
	access: AccessSettings,
): string[] {
	// Role IDs are shown as code rather than as role mentions, which would notify every member of the roles.
	const roles = (ids: readonly string[], none: string) =>
		ids.length === 0 ? none : ids.map((id) => `\`${id}\``).join(", ");
	if (platform === "slack") {
		return locale === "ja"
			? [`- ゲスト: ${access.slackAllowGuests ? "使える" : "使えない"}`]
			: [
					`- Guests: ${access.slackAllowGuests ? "may use the agent" : "may not use the agent"}`,
				];
	}
	if (platform === "discord") {
		return locale === "ja"
			? [
					`- 使えるロール: ${roles(access.discordAllowedRoles, "指定なし（サーバーのメンバー全員）")}`,
					`- 管理者のロール: ${roles(access.discordAdminRoles, "指定なし（サーバーの管理権限を持つ人だけ）")}`,
				]
			: [
					`- Roles that may use the agent: ${roles(access.discordAllowedRoles, "none set (every member of the server)")}`,
					`- Admin roles: ${roles(access.discordAdminRoles, "none set (only those who can manage the server)")}`,
				];
	}
	return [];
}
