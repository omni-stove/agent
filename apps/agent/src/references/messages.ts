import { dictionary } from "../i18n/locale";

/** Joins the names of what can be read into one phrase of the language. */
function listJa(names: readonly string[]): string {
	return names.join("、");
}

function listEn(names: readonly string[]): string {
	return new Intl.ListFormat("en", {
		style: "long",
		type: "conjunction",
	}).format(names);
}

function detail(status: number, reason: string | undefined): string {
	return `${status}${reason === undefined ? "" : `: ${reason}`}`;
}

/**
 * The words of the materials readers (`references/*`): the reasons a material cannot be read, which
 * `ReferenceReadError` carries to the thread, the names of the sources, the titles and Markdown of the
 * snapshots the planner reads, and the notes on a material read for the conversation model (`readable`).
 *
 * @example
 *   referenceWords(locale).notUrl(url);
 */
export const referenceWords = dictionary({
	ja: {
		notUrl: (url: string) => `${url} は URL として読めません`,
		unsupportedHost: (host: string, sourceNames: readonly string[]) =>
			sourceNames.length === 0
				? `${host} の資料はまだ読めません`
				: `${host} の資料はまだ読めません。読めるのは ${listJa(sourceNames)}だけです`,
		notConfigured: (service: string) => `${service} はまだ設定されていません`,
		rateLimited: (service: string) =>
			`${service} の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください`,
		unreachable: (service: string) =>
			`${service} に接続できませんでした。しばらくしてからやり直してください`,
		noAnswer: (service: string, status: number) =>
			`${service} の API が応答しませんでした（${status}）。しばらくしてからやり直してください`,
		untitled: "無題",
		readable: {
			truncated: (max: number) =>
				`長いため先頭の ${max} 文字だけを読みました。続きは読んでいません`,
			truncatedBySource:
				"資料が大きいため、読めたのは途中までです。続きは読んでいません",
			unsupportedType: (contentType: string) =>
				`この種類のファイル（${contentType}）は中身を読めません。読めるのは PDF・画像・テキストのファイルと、Google ドキュメント・スプレッドシート・スライドです`,
			imageTooLarge:
				"画像が 5MB を超えるため読めません。もっと小さい画像やフレームのリンクを渡してください",
			imageTooWide:
				"画像の縦か横が 8000 ピクセルを超えるため読めません。もっと小さいフレームのリンクを渡してください",
			fileNeedsRequest:
				"添付ファイルは、計画中か回答待ちの依頼の判断材料に足すときだけ受け取れます。読む資料はリンクで渡してください",
		},
		slack: {
			sourceName: "Slack のスレッド",
			reasons: {
				not_in_channel:
					"bot がそのチャンネルに入っていないため読めません。チャンネルに bot を招待してからやり直してください",
				channel_not_found:
					"そのチャンネルが見つからないか、bot が入っていないため読めません。チャンネルに bot を招待してからやり直してください",
				thread_not_found:
					"そのメッセージが見つかりません。削除されたかもしれません",
				message_not_found:
					"そのメッセージが見つかりません。削除されたかもしれません",
				missing_scope:
					"Slack App にチャンネルを読む権限がありません。管理者に Bot のスコープ（channels:read、groups:read、channels:history、groups:history）を確かめてもらってください",
			},
			slackUsersOnly: "Slack のスレッドは Slack のユーザーの依頼でだけ読めます",
			directMessage:
				"DM のメッセージは読めません。チャンネルのスレッドのリンクを渡してください",
			privateChannel:
				"依頼した人が入っていない非公開チャンネルのため読めません",
			guestNotMember:
				"依頼した人はゲストで、このチャンネルに入っていないため読めません",
			failed: (method: string, error: string) =>
				`Slack から読めませんでした（${method}: ${error}）`,
			notPermalink:
				"Slack のメッセージのリンク（メッセージの「リンクをコピー」で取れるもの）を渡してください",
			title: (channel: string, excerpt: string) =>
				`Slack #${channel} のスレッド${excerpt === "" ? "" : `: ${excerpt}`}`,
		},
		figma: {
			sourceName: "Figma のフレーム",
			unsupportedUrl:
				"Figma のデザインファイルのリンク（figma.com/design/... か figma.com/file/...）を渡してください",
			noNode: "Figma でフレームを選び、リンクをコピーして貼ってください",
			badToken:
				"Figma の token が通りませんでした。管理者に FIGMA_TOKEN が有効か確かめてもらってください",
			forbidden:
				"FIGMA_TOKEN の持ち主にこの Figma のファイルを見る権限がないため読めません。ファイルをその人に共有してください",
			fileNotFound:
				"その Figma のファイルが見つからないか、FIGMA_TOKEN の持ち主が見られないため読めません。リンクを確かめてください",
			nodeNotFound:
				"そのフレームがファイルに見つかりません。削除されたかもしれません。Figma でフレームを選び直し、リンクをコピーして貼ってください",
			notRendered:
				"Figma がこのフレームを画像にできませんでした。非表示や空のフレームでないか確かめてください",
			tooLarge:
				"フレームの画像が 10MB を超えるため読めません。もっと小さいフレームを選んでリンクを渡してください",
			imageFailed: (status: number) =>
				`Figma の画像を取得できませんでした（${status}）。しばらくしてからやり直してください`,
			failed: (status: number, reason: string | undefined) =>
				`Figma から読めませんでした（${detail(status, reason)}）`,
		},
		google: {
			sourceName:
				"Google ドキュメント・スプレッドシート・スライド・ドライブのファイル",
			notLinked:
				"Google の資料を読むには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
			notReadable: "依頼した人がこの資料を読めないか、資料が見つかりません",
			unauthorized:
				"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
			tooLarge:
				"10MB を超えるファイルは読めません。必要な部分だけを別のファイルにして渡してください",
			folder:
				"フォルダは読めません。フォルダの中のファイルのリンクを 1 つずつ渡してください",
			shortcut:
				"ショートカットは読めません。ショートカットの先のファイルを開いて、そのリンクを渡してください",
			unsupportedUrl:
				"Google ドキュメント・スプレッドシート・スライド、または Google ドライブのファイルのリンクを渡してください",
			unsupportedKind: (mimeType: string) =>
				`この種類の Google のファイル（${mimeType}）は読めません。読めるのはドキュメント・スプレッドシート・スライドと、ドライブに置かれた普通のファイルです`,
			apiDisabled:
				"Google Cloud のプロジェクトで Drive API か Sheets API が有効になっていないため読めません。管理者に有効にしてもらってください",
			failed: (status: number, reason: string | undefined) =>
				`Google から読めませんでした（${detail(status, reason)}）。しばらくしてからやり直してください`,
		},
		notion: {
			sourceName: "Notion のページ",
			notShared:
				"Notion の integration にこのページが共有されていません。ページの「接続」に agent を追加してください",
			notPageLink:
				"Notion のページのリンク（ページの「リンクをコピー」で取れるもの）を渡してください",
			cannotRead:
				"Notion の integration にコンテンツを読む権限がありません。管理者に integration の「コンテンツを読み取る」を有効にしてもらってください",
			failed: (code: string) => `Notion から読めませんでした（${code}）`,
		},
		sentry: {
			sourceName: "Sentry の issue",
			unsupportedUrl:
				"Sentry の issue のリンク（`https://<org>.sentry.io/issues/<id>/` か `https://sentry.io/organizations/<org>/issues/<id>/`）を渡してください",
			notFound: "この Sentry の issue が見つかりません",
			forbidden:
				"agent の Sentry token ではこの issue を読めません。token の organization と、issue の project のチームを確かめてください",
			checkToken: (reason: string) =>
				`${reason}。管理者に SENTRY_TOKEN を確かめてもらってください`,
			tryLater: (reason: string) =>
				`${reason}。しばらくしてからやり直してください`,
			snapshot: {
				link: "リンク",
				status: "状態",
				culprit: "発生箇所",
				count: "件数",
				userCount: "影響した人数",
				firstSeen: "最初の発生",
				lastSeen: "最後の発生",
				latestEvent: "最新の event",
				noEvent: "最新の event は Sentry に残っていませんでした。",
				dateCreated: "発生時刻",
				exceptions: "例外",
				exception: "例外",
				message: "メッセージ",
				unhandled: "捕まえられずに落ちた例外です。",
				stackTrace:
					"stack trace（後ろほど新しい呼び出し、`[app]` はアプリのコード）:",
			},
		},
	},
	en: {
		notUrl: (url: string) => `${url} is not a valid URL`,
		unsupportedHost: (host: string, sourceNames: readonly string[]) =>
			sourceNames.length === 0
				? `Materials on ${host} can't be read yet`
				: `Materials on ${host} can't be read yet. Only ${listEn(sourceNames)} can be read`,
		notConfigured: (service: string) => `${service} is not set up yet`,
		rateLimited: (service: string) =>
			`The ${service} API's rate limit was reached. Try again in a while`,
		unreachable: (service: string) =>
			`Couldn't connect to ${service}. Try again in a while`,
		noAnswer: (service: string, status: number) =>
			`The ${service} API didn't respond (${status}). Try again in a while`,
		untitled: "Untitled",
		readable: {
			truncated: (max: number) =>
				`It was long, so only its first ${max} characters were read. The rest was not read`,
			truncatedBySource:
				"The material was large, so only part of it could be read. The rest was not read",
			unsupportedType: (contentType: string) =>
				`The content of this kind of file (${contentType}) can't be read. PDFs, images, text files and Google Docs, Sheets and Slides can be read`,
			imageTooLarge:
				"The image is over 5MB, so it can't be read. Pass the link to a smaller image or frame",
			imageTooWide:
				"The image is over 8000 pixels wide or tall, so it can't be read. Pass the link to a smaller frame",
			fileNeedsRequest:
				"Attached files are taken only to add to the materials of a request being planned or waiting for answers. Pass the material to read as a link",
		},
		slack: {
			sourceName: "Slack threads",
			reasons: {
				not_in_channel:
					"The bot isn't in that channel, so it can't be read. Invite the bot to the channel and try again",
				channel_not_found:
					"That channel wasn't found, or the bot isn't in it, so it can't be read. Invite the bot to the channel and try again",
				thread_not_found: "That message wasn't found. It may have been deleted",
				message_not_found:
					"That message wasn't found. It may have been deleted",
				missing_scope:
					"The Slack app has no permission to read channels. Ask an administrator to check the bot's scopes (channels:read, groups:read, channels:history, groups:history)",
			},
			slackUsersOnly:
				"Slack threads can only be read when a Slack user asks for them",
			directMessage:
				"Direct messages can't be read. Pass the link to a thread in a channel",
			privateChannel:
				"It's a private channel the requester isn't in, so it can't be read",
			guestNotMember:
				"The requester is a guest who isn't in this channel, so it can't be read",
			failed: (method: string, error: string) =>
				`Couldn't read from Slack (${method}: ${error})`,
			notPermalink:
				'Pass the link to a Slack message (the one "Copy link" on the message gives)',
			title: (channel: string, excerpt: string) =>
				`Slack #${channel} thread${excerpt === "" ? "" : `: ${excerpt}`}`,
		},
		figma: {
			sourceName: "Figma frames",
			unsupportedUrl:
				"Pass the link to a Figma design file (figma.com/design/... or figma.com/file/...)",
			noNode: "Select a frame in Figma, copy its link and paste it",
			badToken:
				"Figma didn't accept the token. Ask an administrator to check that FIGMA_TOKEN is valid",
			forbidden:
				"The owner of FIGMA_TOKEN can't view this Figma file, so it can't be read. Share the file with them",
			fileNotFound:
				"That Figma file wasn't found, or the owner of FIGMA_TOKEN can't view it, so it can't be read. Check the link",
			nodeNotFound:
				"That frame wasn't found in the file. It may have been deleted. Select the frame in Figma again, copy its link and paste it",
			notRendered:
				"Figma couldn't render this frame as an image. Check that the frame isn't hidden or empty",
			tooLarge:
				"The frame's image is over 10MB, so it can't be read. Pick a smaller frame and pass its link",
			imageFailed: (status: number) =>
				`Couldn't get the image from Figma (${status}). Try again in a while`,
			failed: (status: number, reason: string | undefined) =>
				`Couldn't read from Figma (${detail(status, reason)})`,
		},
		google: {
			sourceName: "Google Docs, Sheets, Slides and Drive files",
			notLinked:
				'To read Google materials, first ask to "connect Google" and link your Google account',
			notReadable: "The requester can't read this material, or it wasn't found",
			unauthorized:
				'Google didn\'t accept the sign-in. Ask to "connect Google" again and link your Google account again',
			tooLarge:
				"Files over 10MB can't be read. Put only the part needed into a separate file and pass that",
			folder:
				"Folders can't be read. Pass the links to the files in the folder one by one",
			shortcut:
				"Shortcuts can't be read. Open the file the shortcut points to and pass its link",
			unsupportedUrl:
				"Pass the link to a Google Docs, Sheets or Slides file, or to a file on Google Drive",
			unsupportedKind: (mimeType: string) =>
				`This kind of Google file (${mimeType}) can't be read. Docs, Sheets, Slides and ordinary files stored on Drive can be read`,
			apiDisabled:
				"The Drive API or the Sheets API isn't enabled in the Google Cloud project, so it can't be read. Ask an administrator to enable them",
			failed: (status: number, reason: string | undefined) =>
				`Couldn't read from Google (${detail(status, reason)}). Try again in a while`,
		},
		notion: {
			sourceName: "Notion pages",
			notShared:
				"This page isn't shared with the Notion integration. Add agent under the page's Connections",
			notPageLink:
				'Pass the link to a Notion page (the one "Copy link" on the page gives)',
			cannotRead:
				'The Notion integration has no permission to read content. Ask an administrator to turn on the integration\'s "Read content" capability',
			failed: (code: string) => `Couldn't read from Notion (${code})`,
		},
		sentry: {
			sourceName: "Sentry issues",
			unsupportedUrl:
				"Pass the link to a Sentry issue (`https://<org>.sentry.io/issues/<id>/` or `https://sentry.io/organizations/<org>/issues/<id>/`)",
			notFound: "This Sentry issue wasn't found",
			forbidden:
				"agent's Sentry token can't read this issue. Check the token's organization and the team of the issue's project",
			checkToken: (reason: string) =>
				`${reason}. Ask an administrator to check SENTRY_TOKEN`,
			tryLater: (reason: string) => `${reason}. Try again in a while`,
			snapshot: {
				link: "Link",
				status: "Status",
				culprit: "Culprit",
				count: "Events",
				userCount: "Users affected",
				firstSeen: "First seen",
				lastSeen: "Last seen",
				latestEvent: "Latest event",
				noEvent: "Sentry no longer has the latest event.",
				dateCreated: "Occurred at",
				exceptions: "Exceptions",
				exception: "Exception",
				message: "Message",
				unhandled: "This exception was not caught and crashed.",
				stackTrace:
					"Stack trace (the newest call last; `[app]` marks the app's code):",
			},
		},
	},
});

/** The words of one locale; see {@link referenceWords}. */
export type ReferenceWords = ReturnType<typeof referenceWords>;
