import { dictionary } from "../i18n/locale";

/**
 * The reasons a Teams meeting's transcript cannot be read (`MeetingTranscriptError`'s message), written so that
 * the conversation can relay them to the requester as they are.
 *
 * @example
 *   meetingTranscriptWords(locale).transcriptsDisabled;
 */
export const meetingTranscriptWords = dictionary({
	ja: {
		notMeetingChat:
			"このスレッドは Teams の会議チャットではないため、会議の文字起こしを読めません",
		chatNotFound:
			"この会議チャットが Microsoft Graph で見つかりません。Bot がこの会議に追加されているか確かめてください",
		meetingNotFound:
			"この会議チャットの会議が Microsoft Graph で見つかりません",
		otherTenant:
			"この会議は別のテナントの会議のため、文字起こしを読めません",
		noTranscript:
			"この会議の文字起こしはまだありません。会議で文字起こしを開始し、会議が終わってからやり直してください",
		transcriptsDisabled:
			"テナントの設定で、Microsoft Graph からの会議の文字起こしの読み取りがオフになっています。Teams の管理者にオンにしてもらってください",
		forbidden:
			"Bot に会議の文字起こしを読む権限がありません。管理者に Teams アプリの権限（OnlineMeetingTranscript.Read.Chat、OnlineMeeting.ReadBasic.Chat、ChatSettings.Read.Chat）が会議チャットで許可されているか確かめてもらってください",
		credentialsRejected:
			"Bot の資格情報で Microsoft Graph に接続できませんでした。管理者に Teams の Bot の Entra アプリの設定を確かめてもらってください",
		unreachable:
			"Microsoft Graph に接続できませんでした。しばらくしてからやり直してください",
		rateLimited:
			"Microsoft Graph の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
		failed: (status: number) =>
			`Microsoft Graph から会議の文字起こしを読めませんでした（${status}）。しばらくしてからやり直してください`,
	},
	en: {
		notMeetingChat:
			"This thread isn't a Teams meeting chat, so there's no meeting transcript to read",
		chatNotFound:
			"Microsoft Graph can't find this meeting chat. Check that the bot has been added to the meeting",
		meetingNotFound: "Microsoft Graph can't find this meeting chat's meeting",
		otherTenant:
			"This meeting belongs to another tenant, so its transcript can't be read",
		noTranscript:
			"This meeting has no transcript yet. Start transcription in the meeting, and try again after the meeting ends",
		transcriptsDisabled:
			"Reading meeting transcripts through Microsoft Graph is turned off in the tenant's settings. Ask a Teams administrator to turn it on",
		forbidden:
			"The bot has no permission to read the meeting's transcript. Ask an administrator to check that the Teams app's permissions (OnlineMeetingTranscript.Read.Chat, OnlineMeeting.ReadBasic.Chat, ChatSettings.Read.Chat) are granted in the meeting chat",
		credentialsRejected:
			"Couldn't connect to Microsoft Graph with the bot's credentials. Ask an administrator to check the Teams bot's Entra app",
		unreachable:
			"Couldn't connect to Microsoft Graph. Try again in a while",
		rateLimited:
			"Microsoft Graph's rate limit was reached. Try again in a while",
		failed: (status: number) =>
			`Couldn't read the meeting's transcript from Microsoft Graph (${status}). Try again in a while`,
	},
});
