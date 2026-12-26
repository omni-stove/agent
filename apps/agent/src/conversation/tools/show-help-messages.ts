import { dictionary } from "../../i18n/locale";
import type {
	HelpAbility,
	HelpLineTool,
	HelpSection,
	LinkedService,
} from "./show-help";

/** A line of {@link HelpWords.extraLines}. */
export interface HelpExtraLine {
	text: string;
	/** `true` when what the line says needs the user's GitHub link, which marks it with {@link HelpWords.needsGitHub}. */
	needsGitHub?: boolean;
	/** What must be possible in the turn for the line to be listed; listed in every turn when absent. */
	needs?: HelpAbility;
}

/** The words of the help `show_help` posts, in one language. */
export interface HelpWords {
	/** The line the model posts before the help. */
	lead: string;
	/** The help's first line. */
	intro: string;
	sectionTitles: Record<HelpSection, string>;
	/** The line of each tool that has one of its own, with a sample ask where it helps. */
	lines: Record<HelpLineTool, string>;
	/**
	 * The lines a section lists besides its tools': what the model does itself, such as reading the posts' files, and
	 * what can be done in some turns only, such as reading the links of Google Docs.
	 */
	extraLines: Partial<Record<HelpSection, readonly HelpExtraLine[]>>;
	/** The mark on a line or section title whose tools all need the user's GitHub link. */
	needsGitHub: string;
	/** The mark on a line whose tools need the user's account of the service, which they have not linked. */
	needsLink: Record<LinkedService, string>;
	/** `text` with `notes` (e.g. the bound repo, {@link HelpWords.needsGitHub}) added after it. */
	withNotes: (text: string, notes: readonly string[]) => string;
	notYetTitle: string;
	notYet: string;
}

/**
 * The words of the help in each language.
 *
 * @example
 *   helpWords(locale).lines.request;
 */
export const helpWords = dictionary<HelpWords>({
	ja: {
		lead: "できることは次のとおりです",
		intro:
			"スレッドで話しかけてください（「」は頼み方の例です）。機能の細かい仕様は「リマインダーについて詳しく」のように聞いてください",
		sectionTitles: {
			dev: "開発の依頼",
			documents: "資料づくり",
			errands: "経費・予約・宿・日程・リマインダー・メール",
			settings: "設定",
		},
		lines: {
			request:
				"頼んだことを直す・やり直す。計画のやり直し、起票済みの Issue の訂正、worker のやり直し、PR の修正のどれにするかは agent が決めます。このスレッドの依頼の進み具合と資料の一覧を知らせる・依頼を取り消す・ほかの人に引き継ぐ・質問・判断待ちのリマインドを止める・延ばす・再開することも。取り消せるのは起票する前の依頼を、依頼した人だけ。planner の質問や worker の判断待ちには、ボタンでも文章でも答えられます（「この方針で計画し直して」「#43 の前提が違う」「#120 のボタンを右寄せにして」「この PR のコンフリクトを解消して」「今どうなってる？」「この依頼はやめて」「この依頼は @bob に引き継いで」「質問のリマインドを金曜まで止めて」）",
			ask_repo:
				"repo のコードに聞く。仕組みや仕様がどうなっているか、要件に対応できるかを Actions の run が読んで、根拠の行へのリンクつきでこのスレッドに答える（「退会した人のデータはどうなる？」「国内でのデータ処理が必須という要件に対応できる？」）",
			reference: "依頼の資料（リンク・ファイル）の追加・取り外し",
			list_pull_requests:
				"repo 全体の PR の状況と止まっている PR を知らせる（「開発状況は？」）",
			proposal:
				"平日の朝に届く改善提案のカードに答える。「採用」で planner が計画し、「不採用」なら理由をカードのスレッドに返信すると設計で採らなかった案として repo に 1 行足す PR を出す。会話でも採用・不採用・一覧ができる（「提案の一覧」「#58 は採用で」）",
			release_demo:
				"リリースのたびに届くデモ動画の下書きのカードに答える。「公開する」でリリースノートに埋め込める URL に置き、「作り直す」なら直したいところをカードのスレッドに返信する。会話でも作成・一覧・公開・作り直し・破棄ができる（「デモ動画の一覧」「v1.4 のデモを作って」「2 つ目のシーンを外して作り直して」）",
			notion_page:
				"スレッドの内容から Notion のページを作る・既存のページの末尾に追記する。agent が作った・追記したことと元スレッドのリンクを 1 行添える（「この結論を（Notion のページのリンク）に追記して」）",
			google_file:
				"スレッドの内容から Google のドキュメント・スプレッドシート・スライドを作る。既存のドキュメントの末尾への追記も。agent が作った・追記したことと元スレッドのリンクを 1 行添える。既存のスプレッドシートには、見出しに合わせて行を足せる（「この内容を（Google ドキュメントのリンク）に追記して」「この問い合わせを（スプレッドシートのリンク）に1行足して」）",
			web_page:
				"スレッドの内容から 1 枚の Web ページを作り、社内の人がリンクで開ける URL に置く。書き直し・一覧・取り下げも（「この比較を表のページにして」「さっきのページに料金の列を足して」「このページを取り下げて」）",
			freee:
				"レシートの画像から freee の経費申請の下書きを作る。freee のアカウントとの連携も（「freee と連携して」）",
			booking:
				"飲食店の空き枠を調べ、予約ページを埋めて承認カードを出す（確定はカードの「予約する」で）。探した店なら TableCheck の予約ページを agent が探す（「2 つ目の店を金曜19時に2人で予約して」）",
			search_restaurants:
				"ホットペッパーグルメで飲食店を探す（「新宿で個室のある焼き鳥屋」）",
			search_hotels:
				"楽天トラベルで空室のある宿を探す（予約は予約ページでご自身で）",
			calendar:
				"Google カレンダー。自分の予定を、共有カレンダーなど表示中のカレンダーもあわせて読んで答え、予定の追加・変更・削除と招待への出欠の返事はカードで確かめてから入れる。参加者の空きから会議の候補を出し、選んだ候補で Google Meet と招待付きの予定を入れ、頼めば議事録のドキュメントも作ってリンクする（「明日の予定は？」「今週のチームカレンダーの予定を教えて」「金曜15時に歯医者を入れて」「明日の定例を30分後ろにずらして」「A 社の打ち合わせは欠席で返して」「来週 @bob と1時間取りたい」「議事録も用意して」）",
			reminder:
				"決まった時刻や毎週・毎日のリマインダーの設定・一覧・取り消し。議事録の TODO を担当ごとに知らせることも、平日の朝にその日の予定と ToDo をまとめて知らせること（頼めば、前回の記録がある会議に本人だけが見られる準備メモのボタンも）も、頼んだ人にだけ毎週の週報の下書きを書いて出すことも（「明日10時に請求書を送るって言って」「毎週金曜17時に週報を促して」「TODO を担当に金曜に知らせて」「毎朝予定を準備メモ付きで教えて」「毎週、週報の下書きを出して」「リマインダー一覧」）",
			channel_post:
				"結論を別の公開チャンネルに元スレッドのリンクつきですぐ届け、返信が付いたらこのスレッドで知らせる（「この結論を #dev に共有して」「#infra の人に聞いて」）",
			survey:
				"Slack のユーザーグループ・人・チャンネルのメンバーに質問して回答を集め、締め切りに集計をこのスレッドに出す。宛先は名前で書けばよく、まず確認カードを出して［送る］を押すまで誰にも届かない。答える人は質問カードの［回答する］から答え、まだの人には締め切り前に 1 回催促する。集計だけで誰が何と答えたかを見せないこともできる（「デザインチームに金曜までに新しいロゴの A 案と B 案のどちらがいいか聞いて」「開発チームに来週の勉強会に出るか聞いて、集計だけで」「さっきの質問、佐藤さんを外して」「回答状況は？」）",
			checklist:
				"Slack に人が参加したとき・チャンネルに参加したとき・毎月などの決まった時に、担当と期限つきの手順を公開チャンネルに出して、全部終わるまで追う。手順の登録と変更は管理者の［登録する］で決まり、担当には期限の日から毎営業日知らせる。担当は手順の完了のボタンを押し、GitHub や Google の連携・チャンネルへの参加で終わる手順はひとりでに完了になる。進み具合の確認、担当の付け替え、取りやめもできる（「新しい人が入ったら #onboarding で、GitHub の登録と Google の連携を当日中、佐藤さんの PC の用意を 2 営業日以内に進めて」「毎月 1 日 9 時に月次の締めの手順を #keiri に出して」「入社の手順はどこまで進んだ？」「手順 3 を鈴木さんに替えて」）",
			approval:
				"Slack の公開チャンネルで、社内の 1 人に可否を決めてもらう。頼むと、管理者が登録した Google ドライブのフォルダと過去の承認から、似た過去の案件・当てはまる規程・金額や相手先や条件の違いを集めて確認カードを出し、［送る］を押すまで承認者には届かない。承認者は［承認］か［差し戻し］で決め、差し戻しには理由が要る。決まるまで毎営業日 1 回催促し、3 回で頼んだ人に知らせる。agent は可否の意見を言わず、材料だけを示す。材料の文書の題名・リンク・抜粋はこのチャンネルに出るので、人事や給与のことは頼めない（「佐藤さんにサーバーの発注 120 万円の承認をもらって、金曜まで」「さっきの承認、金額を 100 万円に直して」「承認はどうなった？」「承認の依頼を取り下げて」）",
			task: "Google Tasks の ToDo の一覧・追加・変更・完了・削除（「ToDo に請求書の送付を金曜期限で入れて」「残ってる ToDo は？」「請求書の ToDo を完了にして」）",
			mail: "連携したメールボックス（Gmail・Outlook・IMAP のメール）でメールを探して、返信を下書きに保存する。repo を紐付けたチャンネルでは、製品への質問なら repo を調べて返信を考え、下書きのリンクを出す（IMAP はメールソフトで開く）。送るのはご自身で、スレッドにはメールの本文を出さない。Outlook と IMAP のメールボックスの連携と解除も。Gmail は Google との連携で使う（「Outlook と連携して」「〇〇さんからのメールに、来週で大丈夫ですと返信を下書きして」「〇〇からの質問に返信を考えて」）",
			mail_watch:
				"差出人・宛先・件名・フォルダの条件に合うメールが連携したメールボックス（Gmail・Outlook・IMAP）に届いたら、このチャンネルに件名と要約を出し、repo を調べて返信の下書きまで作る。機密のメールは管理者が決めた非公開チャンネルにだけ出し、返信の要らないメールは平日の朝にまとめて出す。見張りの一覧と停止も（「support@ 宛てのメールが来たら返信を用意して」「メールの見張りの一覧」「2 番の見張りを止めて」）",
			access:
				"GitHub との連携（GitHub のユーザー名の登録）と解除（「GitHub は alice-gh です」「@bob を bob-gh で登録して」。ほかの人の登録と解除は管理者だけ）",
			channel_binding:
				"このチャンネルと repo の紐付けと解除（「このチャンネルは owner/name で」。管理者だけ）",
			user_settings:
				"自分のタイムゾーンを見る・変える。日時の解釈、リマインダー、予定に使う（「タイムゾーンをニューヨークにして」。Slack では `/config` の画面から、管理者はチャンネルのツールなども変えられる）",
			set_disabled_tools:
				"ツールを止める・使えるようにする。全体・プラットフォーム・チャンネルごとに（「このチャンネルでは画像を止めて」。変えるのは管理者だけ）",
			preview_login:
				"プレビューを撮る前のログイン情報の設定と削除。パスワードはボタンから開く画面で入力（「*.example.pages.dev のプレビューは /login で #email と #password に入れてログインして」。管理者だけ）",
			google_account:
				"Google のアカウントとの連携と解除（「Google と連携して」「Google の連携を外して」）",
			channel_note:
				"このチャンネルでの好みや決まりを覚え書きに残し、このチャンネルのどのスレッドでも守る。頼まれたときだけ残す（「このチャンネルでは要約を箇条書き 3 つにして。覚えて」「覚えていることは？」「1 番を忘れて」）",
			create_channel:
				"公開チャンネルを作る。Slack では頼んだ人を招待する（「#test-new を作って」）",
			document_folder:
				"社内承認の材料を探す Google ドライブのフォルダ（共有ドライブも）の登録・一覧・登録の取り消し。探すのは登録したフォルダとその下だけで、見つかった文書の題名・リンク・抜粋は承認を頼んだ公開チャンネルに出る（「このフォルダを承認の材料に登録して https://drive.google.com/drive/folders/…」「登録したフォルダの一覧」。登録と取り消しは管理者だけ）",
			api_token:
				"外のプログラムがこのチャンネルに調べものを頼むための API トークンの発行・一覧・取り消し。トークンは発行した人にだけ見せ、頼まれたことはチャンネルに投稿して発行した人として調べて答える（「API のトークンを作って」「API トークンの一覧」「監視 bot のトークンを取り消して」。管理者だけ）",
			chat_thread:
				"このスレッドの投稿を読んで、要約・決まったこと・TODO や議事録にまとめる。Teams の会議チャットでは会議の文字起こしを読む。Slack の投稿のリンクを貼れば、そのスレッドも読んで要約や質問に答える（「このスレッド要約して」「この会議の議事録にして」「（リンクを貼って）これ対応済み？」）",
			search_messages:
				"このワークスペース・サーバーの過去の投稿を検索して、リンクを添えて答える（「先月のリリースの話どこだっけ」）",
			channel_history:
				"Slack の公開チャンネルを期間を決めて読み、決まったこと・自分宛てで返していないもの・知っておくとよいことを、投稿のリンクを添えてまとめる。1 回に 5 チャンネル・31 日まで（「先週休んでた。#dev と #sales で決まったことと、自分宛てで返していないものを教えて」「昨日からの自分宛ての未返信だけ教えて」）",
			web_search:
				"Web で調べたり、公開ページのリンクを読んだりして、出典のリンクを添えて答える（「この記事を要約して」）",
			generate_image:
				"画像を描いてスレッドに貼る。何を描くか・何に使うかが足りなければ聞くカードを出す（「銀髪の騎士の三面図を描いて」）。よく使う画風や形は、全チャンネル共通のテンプレートに残してカードで選べ（Slack では `/imagen-template` で一覧を見て登録・編集・削除でき、カードの入力画面からも登録できる）、チャンネルごとにデフォルトも決められる（「この画風を『バナー』のテンプレートにして」「このチャンネルはバナーをデフォルトにして」）",
		},
		extraLines: {
			dev: [
				{
					text: "作りたい・直したいことを頼むと、planner が計画して Issue にします。「Issue にしといて」も planner が計画します（「通知設定の画面を作り直したい」）",
					needsGitHub: true,
					needs: "open_requests",
				},
			],
			errands: [
				{
					text: "決まった時刻や毎朝・毎時に調べものをして、条件に合うときや前と変わったときだけこのスレッドに知らせる。調べて読むだけで、予約・予定の変更・開発の依頼などはできない（「3 分後に東京の天気を調べて、雨なら知らせて」「毎朝〇〇の最新版を調べて、変わっていたら知らせて」）",
					needs: "run_prompts",
				},
			],
			documents: [
				{
					text: "投稿に付いた画像・PDF・テキストを読んで、要約や質問に答える",
				},
				{
					text: "Google ドキュメント・スプレッドシート・スライド・Figma・Sentry のリンクを読んで、要点や質問に答える（「このドキュメントの要点は？」）",
					needs: "read_links",
				},
				{
					text: "Google Meet の会議の文字起こしを読んで、要約・決まったこと・担当つきの TODO の議事録にする。Google との連携と、会議での文字起こしが要る（「さっきの定例を議事録にして」）",
					needs: "read_meeting_transcripts",
				},
				{
					text: "X（Twitter）の投稿を調べて、投稿のリンクを添えて答える（「この新製品の X での評判は？」）",
					needs: "search_x",
				},
				{
					text: "いくつもの調べものや時間のかかる調査を裏で進め、終わったらまとめを 1 回このスレッドに届ける（「A・B・C の 3 社の料金と評判を調べて比べて」）",
					needs: "background_research",
				},
			],
			settings: [
				{
					text: "agent の管理者の任命と解任（「@bob を管理者にして」。Slack・Discord の管理者だけ）",
					needsGitHub: true,
					needs: "appoint_admins",
				},
				{
					text: "誰が使えるか・誰が管理者かの設定（「ゲストも使えるようにして」「@運営 ロールを管理者にして」。Slack・Discord の管理者だけ）",
					needsGitHub: true,
					needs: "set_access_rules",
				},
				{
					text: "「@agent 退出」で、そのスレッドや VC のチャットの会話を追うのをやめる。また話しかけるときはメンションで",
				},
			],
		},
		needsGitHub: "GitHub の連携が要る",
		needsLink: {
			google: "Google の連携が要る",
			freee: "freee の連携が要る",
		},
		withNotes: (text, notes) => `${text}（${notes.join("、")}）`,
		notYetTitle: "まだできないこと",
		notYet:
			"既存の文書・ページの書き換え（末尾への追記はできる）、スプレッドシートの今ある内容の変更（行の追加はできる）、スライドの編集、計画しないで Issue だけ作ること、Issue を閉じる・PR を draft に戻すこと、過去の判断の説明",
	},
	en: {
		lead: "Here is what I can do.",
		intro:
			'Talk to me in a thread (the quoted phrases are examples of how to ask). Ask about a feature for its details, as in "Tell me more about reminders".',
		sectionTitles: {
			dev: "Development requests",
			documents: "Documents",
			errands: "Expenses, bookings, hotels, meetings, reminders and email",
			settings: "Settings",
		},
		lines: {
			request:
				'Change or redo what you asked for: the agent decides whether to replan it, correct a filed issue, rerun the worker or change the pull request. Also tell how this thread\'s request is going and list its materials, cancel it or hand it over to someone else, or pause, postpone or resume the reminders about its pending questions and decisions; only the person who made it can cancel it, and only before it is filed. Answer the planner\'s questions and the worker\'s pending decisions with the buttons or in your own words ("Replan it with this approach", "The premise of #43 is wrong", "Right-align the button in #120", "Resolve the conflicts of this PR", "Where are we now?", "Drop this request", "Hand this request over to @bob", "Pause the reminders until Friday")',
			ask_repo:
				'Ask the repo\'s code: an Actions run reads it to tell how something works or whether a requirement is met, and answers in this thread with links to the lines it rests on ("What happens to the data of a user who leaves?", "Can we meet a requirement that data is processed in Japan?")',
			reference: "Add and remove a request's materials (links and files)",
			list_pull_requests:
				'Tell the state of all pull requests in the repo and which ones are stuck ("How is development going?")',
			proposal:
				'Answer the improvement proposals posted every weekday morning: "Adopt" hands one to the planner, and after "Reject", replying with the reason in the card\'s thread opens a pull request that adds it to the repo\'s design decisions not taken. Adopting, rejecting and listing them in words works too ("List the proposals", "Adopt #58")',
			release_demo:
				'Answer the draft demo videos posted at each release: "Publish" puts one at a URL release notes can embed, and after "Remake", reply with what to change in the card\'s thread. Making, listing, publishing, remaking and discarding them in words works too ("List the demo videos", "Make the demo of v1.4", "Remake it without the second scene")',
			notion_page:
				'Create a Notion page from the thread, or add to the end of an existing page, with a line saying the agent created or added it and a link to the thread ("Add this conclusion to (a Notion page link)")',
			google_file:
				'Create a Google Doc, Sheet or Slides from the thread, or add to the end of an existing Doc, with a line saying the agent created or added it and a link to the thread; or add rows to an existing Sheet under its columns ("Add this to (a Google Docs link)", "Add this inquiry as a row in (a Google Sheets link)")',
			web_page:
				'Make a single web page from the thread at a link anyone in the company can open; rewrite, list and withdraw such pages too ("Make this comparison a page with a table", "Add a price column to that page", "Take this page down")',
			freee:
				'Draft a freee expense application from a photo of a receipt; link your freee account too ("Link my freee account")',
			booking:
				'Find open tables at a restaurant, fill in the booking page and show a card to approve (the booking is made only from the card\'s button); for a restaurant found here, the agent looks for its TableCheck page ("Book the second place for two on Friday at 19:00")',
			search_restaurants:
				'Find restaurants on Hot Pepper Gourmet ("A yakitori place with private rooms in Shinjuku")',
			search_hotels:
				"Find hotels with vacancies on Rakuten Travel (you book them yourself on the booking page)",
			calendar:
				'Google Calendar: tell your events, shared calendars you show included; add, change and delete events and answer invitations after you confirm on a card; and find meeting times from the attendees\' calendars, adding the one you pick with Google Meet and invitations, with a minutes document linked when you ask ("What\'s on my calendar tomorrow?", "What\'s on the team calendar this week?", "Add the dentist on Friday at 15:00", "Move tomorrow\'s weekly meeting 30 minutes later", "Decline the meeting with Company A", "Find an hour with @bob next week", "Prepare the minutes too")',
			reminder:
				'Set, list and cancel reminders, once or every week or day, also one per person for the to-dos of the minutes, a summary of the day\'s events and to-dos every weekday morning (on request with meeting prep buttons only you can open, for meetings with a record of the last one), or a draft of your weekly report every week, only for those who ask ("Remind me to send the invoice at 10 tomorrow", "Nudge us for the weekly report every Friday at 17:00", "Remind each owner of their to-dos on Friday", "Tell me my schedule every morning with meeting prep", "Draft my weekly report every week", "List the reminders")',
			channel_post:
				'Deliver a conclusion to another public channel at once with a link to this thread, and tell this thread when someone replies there ("Share this conclusion in #dev", "Ask the people in #infra")',
			survey:
				'Ask Slack user groups, people or a channel\'s members a question, collect their answers, and post the results to this thread at the deadline. Write whom to ask by name; a confirmation card comes first, and no one is asked until you press Send on it. People answer with the Answer button on the question card, and those who have not are reminded once before the deadline. The results can show counts only, without who answered what ("Ask the design team which logo they prefer, A or B, by Friday", "Ask the dev team whether they join next week\'s study session, counts only", "Leave Sato out of that question", "How many have answered?")',
			checklist:
				'When someone joins Slack or a channel, or on a schedule such as every month, post steps with whoever does each and when it is due in a public channel, and follow them until all are done. A checklist is registered or changed only when an admin presses Register on its card; whoever does a step is reminded every business day from its due day. They press the step\'s Done button, and a step that a GitHub or Google link or joining a channel finishes completes on its own. You can also see where each stands, hand a step to someone else, or call one off ("When someone joins, post in #onboarding: register GitHub and link Google that day, and Sato prepares their PC within 2 business days", "Post the monthly close steps in #accounting at 9:00 on the 1st", "How far is the onboarding checklist?", "Give step 3 to Suzuki")',
			approval:
				'Have one person in the company approve or send back something, in a public Slack channel. Similar past cases, the rules that apply and how the amount, counterparty or terms differ are gathered from the Google Drive folders the admins registered and from past approvals, and shown on a confirmation card; the approver is not told until you press Send on it. The approver decides with Approve or Send back, and sending back needs a reason. They are reminded once a business day until they decide, and you are told after 3 reminders. The agent gives no opinion on whether to approve and only shows the materials. The titles, links and excerpts of the documents are posted in this channel, so HR and pay matters cannot be asked ("Ask Sato to approve ordering servers for 1.2 million yen by Friday", "Change the amount of that approval to 1 million yen", "Where is my approval?", "Withdraw the approval request")',
			task: 'List, add, change, complete and delete the to-dos of your Google Tasks ("Add sending the invoice to my to-dos, due Friday", "What to-dos are left?", "Mark the invoice to-do done")',
			mail: 'Find an email in a mailbox you linked (Gmail, Outlook or IMAP mail) and save a reply to it as a draft; in a channel bound to a repo, the agent looks into the repo to work out the reply to a question about the product and posts the draft\'s link (for IMAP, open it in your mail app). You send it yourself, and the email\'s text is not posted to the thread. Link and unlink an Outlook or IMAP mailbox too, as Gmail comes with your Google account ("Connect my Outlook", "Draft a reply to the mail from Tanaka saying next week works", "Work out a reply to the question from Acme")',
			mail_watch:
				'When an email matching the senders, recipients, subject or folder you give reaches a mailbox you linked (Gmail, Outlook or IMAP), post its subject and summary in this channel and draft the reply, looking into the repo; confidential emails go only to the private channel the admins chose, and those needing no reply are listed on weekday mornings. List and stop the watches too ("When mail to support@ comes in, prepare a reply", "List the mail watches", "Stop watch 2")',
			access:
				'Link and unlink GitHub (register a GitHub username) ("My GitHub is alice-gh", "Register @bob as bob-gh"; only admins register or unregister others)',
			channel_binding:
				'Bind this channel to a repo, or unbind it ("Use owner/name for this channel"; admins only)',
			user_settings:
				'See or change your own time zone, used for dates, reminders and events ("Set my time zone to New York"; on Slack, `/config` opens a form, where admins can also change the channel\'s tools and more)',
			set_disabled_tools:
				'Turn tools off or on, everywhere, on a platform or in a channel ("Turn off images in this channel"; only admins change them)',
			preview_login:
				'Set or remove how previews are signed in to before their screenshots; passwords are typed in the form a button opens ("Sign in to previews on *.example.pages.dev at /login with #email and #password"; admins only)',
			google_account:
				'Link and unlink your Google account ("Link my Google account", "Unlink my Google account")',
			channel_note:
				'Keep notes of this channel\'s preferences and rules, followed in every thread of the channel; kept only when you ask ("In this channel, summarize in three bullets. Remember that", "What do you remember?", "Forget number 1")',
			create_channel:
				'Create a public channel; on Slack, you are invited to it ("Create #test-new")',
			document_folder:
				'Register, list and unregister the Google Drive folders (shared drives too) searched for the materials of approvals. Only the registered folders and those under them are searched, and the titles, links and excerpts of the documents found are posted in the public channel the approval was asked in ("Register this folder for approval materials: https://drive.google.com/drive/folders/…", "List the registered folders"; only admins register and unregister)',
			api_token:
				'Issue, list and revoke the API tokens with which outside programs ask the agent to look into something in this channel; a token is shown to its issuer alone, and what it asks is posted in the channel and looked into as the issuer ("Make an API token", "List the API tokens", "Revoke the monitoring bot\'s token"; admins only)',
			chat_thread:
				'Read this thread\'s posts and sum them up with what was decided and the to-dos, or write its minutes; in a Teams meeting chat, read the meeting\'s transcript. Given a link to a Slack post, read its thread too and summarize it or answer questions about it ("Summarize this thread", "Write the minutes of this meeting", "(with a link) Has this been dealt with?")',
			search_messages:
				'Search past posts in this workspace or server, and answer with links to them ("Where did we talk about the release last month?")',
			channel_history:
				'Read Slack public channels over a period and sum up what was decided, the posts to you that you have not answered, and what is good to know, with links to the posts; up to 5 channels and 31 days at a time ("I was off last week. What was decided in #dev and #sales, and what to me have I not answered?", "Just the posts to me I have not answered since yesterday")',
			web_search:
				'Search the web or read a public page, and answer with links to the sources ("Summarize this article")',
			generate_image:
				'Draw an image and post it to the thread, showing a card that asks for what is missing when what to draw or what it is for is unclear ("Draw a three-view sheet of a silver-haired knight"). Keep an art style or shape you use often as a template shared by every channel (on Slack, `/imagen-template` lists them to edit, delete or save one, and the form on the card can save one too), pick one on the card, and set a default for a channel ("Save this style as the banner template", "Make banner the default in this channel")',
		},
		extraLines: {
			dev: [
				{
					text: 'Ask for something to build or fix, and the planner plans it and files it as issues; "File this as an issue" is planned too ("I want to rebuild the notification settings screen")',
					needsGitHub: true,
					needs: "open_requests",
				},
			],
			errands: [
				{
					text: 'Look something up at a time or every morning or hour, and tell this thread only when a condition is met or something changed; it only reads, and cannot book, change events or make development requests ("In 3 minutes, check the weather in Tokyo and tell me if it rains", "Check the latest version of X every morning and tell me when it changes")',
					needs: "run_prompts",
				},
			],
			documents: [
				{
					text: "Read the images, PDFs and text attached to posts, and summarize them or answer questions about them",
				},
				{
					text: 'Read a Notion, Google Docs, Sheets or Slides, Figma or Sentry link, and answer with its gist or questions about it ("What are the key points of this doc?")',
					needs: "read_links",
				},
				{
					text: 'Read the transcript of a Google Meet meeting and write its minutes: a summary, what was decided and the to-dos with who does them; needs your Google account linked and the transcript turned on in the meeting ("Write the minutes of the weekly meeting we just had")',
					needs: "read_meeting_transcripts",
				},
				{
					text: 'Search posts on X (Twitter), and answer with links to them ("How is this new product received on X?")',
					needs: "search_x",
				},
				{
					text: 'Look into several questions or a long piece of research in the background, and post one summary to this thread when done ("Compare the prices and reputation of companies A, B and C")',
					needs: "background_research",
				},
			],
			settings: [
				{
					text: 'Appoint and dismiss admins of the agent ("Make @bob an admin"; Slack and Discord admins only)',
					needsGitHub: true,
					needs: "appoint_admins",
				},
				{
					text: 'Set who may use the agent and who is an admin ("Let guests use it", "Make the @staff role admins"; Slack and Discord admins only)',
					needsGitHub: true,
					needs: "set_access_rules",
				},
				{
					text: 'Say "@agent leave" to have me stop following a thread or a voice channel\'s chat; mention me to talk again',
				},
			],
		},
		needsGitHub: "GitHub link required",
		needsLink: {
			google: "Google link required",
			freee: "freee link required",
		},
		withNotes: (text, notes) => `${text} (${notes.join(", ")})`,
		notYetTitle: "Not available yet",
		notYet:
			"Rewriting existing documents and pages (adding to their end works), changing what is in a spreadsheet (adding rows works), editing slides, filing an issue without planning it, closing issues or turning pull requests back into drafts, and explaining past decisions",
	},
});
