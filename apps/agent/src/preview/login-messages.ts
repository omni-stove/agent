import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";

/**
 * The words of the repos' preview sign-ins in each language: the reasons a change is refused, the card and modal in
 * which the values are typed, and the lines `preview_login` posts.
 *
 * @example
 *   previewLoginWords(locale).saved(repo);
 */
export const previewLoginWords = dictionary({
	ja: {
		noKey:
			"PREVIEW_LOGIN_KEY が設定されていないため、プレビューのログイン情報を保存できません。デプロイしている人に設定を頼んでください",
		invalidRepo: (repo: string) =>
			`${JSON.stringify(repo)} は repo として読めませんでした。owner/name の形で指定してください`,
		noRepo:
			"どの repo のログイン情報か分かりませんでした。このチャンネルは repo に紐付いていないので、owner/name で指定してください",
		invalidLoginPath: (path: string) =>
			`${JSON.stringify(path)} はログインページのパスとして使えません。プレビューの中の /login のような / で始まるパスで指定してください`,
		noFields: (max: number) =>
			`入力欄の CSS セレクターを1つから${max}つまで指定してください`,
		blankSelector: "空の CSS セレクターは使えません",
		duplicateSelectors: "同じ CSS セレクターが2回指定されています",
		noSubmit: "送信ボタンの CSS セレクターを指定してください",
		invalidHost: (host: string) =>
			`${JSON.stringify(host)} はログインしてよいホストとして使えません。pr-1.example.com のようなホストか、*.example.pages.dev のように *. で始まる形で指定してください（https:// やパスは付けない）`,
		draftGone:
			"このログイン情報の入力は期限が切れたか、もう保存されています。もう一度頼んでください",
		missingValues: "すべての入力欄に値を入れてください",
		nothingToRemove: (repo: RepoName) =>
			`${repo} にはプレビューのログイン情報がありません`,
		noModal:
			"このプラットフォームでは値を入力する画面を開けません。Slack か Discord で頼んでください",
		modalFailed: (code: string) =>
			`値を入力する画面を開けませんでした（${code}）`,
		cardTitle: (repo: RepoName) => `${repo} のプレビューのログイン情報`,
		cardBody: (input: {
			loginPath: string;
			selectors: readonly string[];
			submit: string;
			host: string;
		}) =>
			[
				`ログインしてよいホスト: \`${input.host}\``,
				`ログインページ: \`${input.loginPath}\``,
				`入力欄: ${input.selectors.map((selector) => `\`${selector}\``).join("、")}`,
				`送信ボタン: \`${input.submit}\``,
				"値はボタンから開く画面で入力してください。スレッドには残りません（管理者だけ）",
			].join("\n"),
		fillIn: "値を入力する",
		modalTitle: "ログイン情報",
		modalSubmit: "保存する",
		prepared: (repo: RepoName) =>
			`${repo} のログイン情報の入力欄を用意しました。カードのボタンから値を入力してください`,
		saved: (repo: RepoName) =>
			`${repo} のプレビューのログイン情報を保存しました。次のプレビューから、登録したホストならログインしてから撮ります`,
		removed: (repo: RepoName) =>
			`${repo} のプレビューのログイン情報を消しました。次のプレビューからログインせずに撮ります`,
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
	},
	en: {
		noKey:
			"PREVIEW_LOGIN_KEY is not set, so preview sign-ins cannot be saved. Ask whoever deploys the agent to set it.",
		invalidRepo: (repo) =>
			`${JSON.stringify(repo)} could not be read as a repo. Please give it as owner/name.`,
		noRepo:
			"I could not tell which repo the sign-in is for. This channel is not bound to a repo, so please give it as owner/name.",
		invalidLoginPath: (path) =>
			`${JSON.stringify(path)} cannot be the sign-in page's path. Give a path on the preview starting with /, such as /login.`,
		noFields: (max) =>
			`Give from one to ${max} CSS selectors of the fields to fill in.`,
		blankSelector: "A CSS selector cannot be empty.",
		duplicateSelectors: "The same CSS selector was given twice.",
		noSubmit: "Give the CSS selector of the submit button.",
		invalidHost: (host) =>
			`${JSON.stringify(host)} cannot be the host to sign in to. Give a host such as pr-1.example.com, or one starting with *. such as *.example.pages.dev (without https:// or a path).`,
		draftGone:
			"This sign-in has expired or has already been saved. Please ask again.",
		missingValues: "Please fill in every field.",
		nothingToRemove: (repo) => `${repo} has no preview sign-in.`,
		noModal:
			"The form to type the values in cannot be opened on this platform. Please ask on Slack or Discord.",
		modalFailed: (code) =>
			`The form to type the values in could not be opened (${code}).`,
		cardTitle: (repo) => `Preview sign-in of ${repo}`,
		cardBody: (input) =>
			[
				`Host to sign in to: \`${input.host}\``,
				`Sign-in page: \`${input.loginPath}\``,
				`Fields: ${input.selectors.map((selector) => `\`${selector}\``).join(", ")}`,
				`Submit button: \`${input.submit}\``,
				"Type the values in the form the button opens. They are not kept in the thread (admins only).",
			].join("\n"),
		fillIn: "Type the values",
		modalTitle: "Sign-in",
		modalSubmit: "Save",
		prepared: (repo) =>
			`Prepared the sign-in of ${repo}. Type its values from the card's button.`,
		saved: (repo) =>
			`Saved the preview sign-in of ${repo}. Its next previews on the host given are shot signed in.`,
		removed: (repo) =>
			`Removed the preview sign-in of ${repo}. Its next previews are shot signed out.`,
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
	},
});
