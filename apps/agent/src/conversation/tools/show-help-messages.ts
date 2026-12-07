import { dictionary } from "../../i18n/locale";
import type { HelpLineTool, HelpSection } from "./show-help";

/** The words of the help `show_help` posts, in one language. */
export interface HelpWords {
	/** The line the model posts before the help. */
	lead: string;
	/** The help's first line. */
	intro: string;
	sectionTitles: Record<HelpSection, string>;
	/** The line of each tool that has one of its own, with a sample ask where it helps. */
	lines: Record<HelpLineTool, string>;
	/** The lines a section lists besides its tools': what the model does itself, such as reading the posts' files. */
	extraLines: Partial<Record<HelpSection, readonly string[]>>;
	/** The mark on a line or section title whose tools all need the user's GitHub link. */
	needsGitHub: string;
	/** `text` with `notes` (e.g. the bound repo, {@link HelpWords.needsGitHub}) added after it. */
	withNotes: (text: string, notes: readonly string[]) => string;
	notYetTitle: string;
	notYet: string;
}

/**
 * The words of the help in each language.
 *
 * @example
 *   helpWords(locale).lines.propose_plan;
 */
export const helpWords = dictionary<HelpWords>({
	ja: {
		lead: "できることは次のとおりです",
		intro: "スレッドで話しかけてください（「」は頼み方の例です）",
		sectionTitles: {
			dev: "開発の依頼",
			documents: "資料づくり",
			errands: "経費・予約・宿",
			settings: "設定",
		},
		lines: {
			propose_plan:
				"作りたい・直したいことを頼むと、planner が計画して Issue にします（「通知設定の画面を作り直したい」）",
			answer_question:
				"planner の質問や worker の判断待ちには、ボタンでも文章でも答えられます",
			replan:
				"依頼の計画のやり直し・取り消し・依頼者の交代（「この方針で計画し直して」）",
			fetch_reference: "依頼の資料（リンク・ファイル）の追加・一覧・取り外し",
			read_tree: "依頼の進み具合を知らせる（「今どうなってる？」）",
			list_pull_requests:
				"repo 全体の PR の状況と止まっている PR を知らせる（「開発状況は？」）",
			fix_pull_request:
				"open な PR を指示どおりに直す（「#120 のボタンを右寄せにして」「この PR のコンフリクトを解消して」）",
			amend_issue: "起票済みの Issue の誤りを直す（「#43 の前提が違う」）",
			retry: "Issue の worker をやり直す",
			pause_reminders:
				"質問・判断待ちのリマインドを止める・延ばす（「金曜まで止めて」）",
			create_notion_page: "スレッドの内容から Notion のページを作る",
			create_google_doc:
				"スレッドの内容から Google のドキュメント・スプレッドシート・スライドを作る",
			create_freee_expense: "レシートの画像から freee の経費申請の下書きを作る",
			search_booking_slots:
				"飲食店の空き枠を調べ、予約ページを埋めて承認カードを出す（確定はカードの「予約する」で）",
			search_restaurants:
				"ホットペッパーグルメで飲食店を探す（「新宿で個室のある焼き鳥屋」）",
			search_hotels:
				"楽天トラベルで空室のある宿を探す（予約は予約ページでご自身で）",
			register_user:
				"GitHub との連携（GitHub のユーザー名の登録）と解除（「GitHub は alice-gh です」「@bob を bob-gh で登録して」。ほかの人の登録と解除は管理者だけ）",
			grant_admin:
				"agent の管理者の任命と解任（「@bob を管理者にして」。Slack・Discord の管理者だけ）",
			link_channel:
				"このチャンネルと repo の紐付けと解除（「このチャンネルは owner/name で」。管理者だけ）",
			set_disabled_tools:
				"ツールを止める・使えるようにする。全体・プラットフォーム・チャンネルごとに（「このチャンネルでは画像を止めて」「設定を見せて」。変えるのは管理者だけ）",
			set_access:
				"誰が使えるか・誰が管理者かの設定（「ゲストも使えるようにして」「@運営 ロールを管理者にして」。Slack・Discord の管理者だけ）",
			set_preview_login:
				"プレビューを撮る前のログイン情報の設定と削除。パスワードはボタンから開く画面で入力（「プレビューは /login で #email と #password に入れてログインして」。管理者だけ）",
			connect_google: "Google のアカウントとの連携（「Google と連携して」）",
			connect_freee: "freee のアカウントとの連携（「freee と連携して」）",
			read_slack_thread:
				"Slack の投稿のリンクを読んで、要約や質問に答える（「これ対応済み？」）",
			search_messages:
				"このワークスペース・サーバーの過去の投稿を検索して、リンクを添えて答える（「先月のリリースの話どこだっけ」）",
			web_search:
				"Web で調べたり、公開ページのリンクを読んだりして、出典のリンクを添えて答える（「この記事を要約して」）",
			generate_image:
				"画像を描いてスレッドに貼る。何を描くか・何に使うかが足りなければ聞くカードを出す（「銀髪の騎士の三面図を描いて」）",
		},
		extraLines: {
			documents: [
				"投稿に付いた画像・PDF・テキストを読んで、要約や質問に答える",
			],
		},
		needsGitHub: "GitHub の連携が要る",
		withNotes: (text, notes) => `${text}（${notes.join("、")}）`,
		notYetTitle: "まだできないこと",
		notYet:
			"既存の文書・ページの編集、Issue を閉じる・PR を draft に戻すこと、過去の判断の説明",
	},
	en: {
		lead: "Here is what I can do.",
		intro:
			"Talk to me in a thread (the quoted phrases are examples of how to ask).",
		sectionTitles: {
			dev: "Development requests",
			documents: "Documents",
			errands: "Expenses, bookings and hotels",
			settings: "Settings",
		},
		lines: {
			propose_plan:
				'Ask for something to build or fix, and the planner plans it and files it as issues ("I want to rebuild the notification settings screen")',
			answer_question:
				"Answer the planner's questions and the worker's pending decisions with the buttons or in your own words",
			replan:
				'Replan or cancel a request, or hand it over to someone else ("Replan it with this approach")',
			fetch_reference:
				"Add, list and remove a request's materials (links and files)",
			read_tree: 'Tell how a request is going ("Where are we now?")',
			list_pull_requests:
				'Tell the state of all pull requests in the repo and which ones are stuck ("How is development going?")',
			fix_pull_request:
				'Change an open pull request as you ask ("Right-align the button in #120", "Resolve the conflicts of this PR")',
			amend_issue:
				'Fix a mistake in a filed issue ("The premise of #43 is wrong")',
			retry: "Rerun the worker on an issue",
			pause_reminders:
				'Pause or postpone the reminders about pending questions and decisions ("Pause them until Friday")',
			create_notion_page: "Create a Notion page from the thread",
			create_google_doc: "Create a Google Doc, Sheet or Slides from the thread",
			create_freee_expense:
				"Draft a freee expense application from a photo of a receipt",
			search_booking_slots:
				"Find open tables at a restaurant, fill in the booking page and show a card to approve (the booking is made only from the card's button)",
			search_restaurants:
				'Find restaurants on Hot Pepper Gourmet ("A yakitori place with private rooms in Shinjuku")',
			search_hotels:
				"Find hotels with vacancies on Rakuten Travel (you book them yourself on the booking page)",
			register_user:
				'Link and unlink GitHub (register a GitHub username) ("My GitHub is alice-gh", "Register @bob as bob-gh"; only admins register or unregister others)',
			grant_admin:
				'Appoint and dismiss admins of the agent ("Make @bob an admin"; Slack and Discord admins only)',
			link_channel:
				'Bind this channel to a repo, or unbind it ("Use owner/name for this channel"; admins only)',
			set_disabled_tools:
				'Turn tools off or on, everywhere, on a platform or in a channel ("Turn off images in this channel", "Show the settings"; only admins change them)',
			set_access:
				'Set who may use the agent and who is an admin ("Let guests use it", "Make the @staff role admins"; Slack and Discord admins only)',
			set_preview_login:
				'Set or remove how previews are signed in to before their screenshots; passwords are typed in the form a button opens ("Sign in to previews at /login with #email and #password"; admins only)',
			connect_google: 'Link your Google account ("Link my Google account")',
			connect_freee: 'Link your freee account ("Link my freee account")',
			read_slack_thread:
				'Read a link to a Slack post and summarize it or answer questions about it ("Has this been dealt with?")',
			search_messages:
				'Search past posts in this workspace or server, and answer with links to them ("Where did we talk about the release last month?")',
			web_search:
				'Search the web or read a public page, and answer with links to the sources ("Summarize this article")',
			generate_image:
				'Draw an image and post it to the thread, showing a card that asks for what is missing when what to draw or what it is for is unclear ("Draw a three-view sheet of a silver-haired knight")',
		},
		extraLines: {
			documents: [
				"Read the images, PDFs and text attached to posts, and summarize them or answer questions about them",
			],
		},
		needsGitHub: "GitHub link required",
		withNotes: (text, notes) => `${text} (${notes.join(", ")})`,
		notYetTitle: "Not available yet",
		notYet:
			"Editing existing documents and pages, closing issues or turning pull requests back into drafts, and explaining past decisions",
	},
});
