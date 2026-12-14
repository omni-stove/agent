import { dictionary } from "../i18n/locale";
import type { PreviewShotFailure, PreviewSignInSkip } from "./shoot";

const JA_FAILURES: Record<PreviewShotFailure, string> = {
	outside: "preview の外を指している",
	login: "ログインできなかった",
	browser: "ブラウザを起動できなかった",
	open: "開けなかった",
	store: "画像を保存できなかった",
};

const EN_FAILURES: Record<PreviewShotFailure, string> = {
	outside: "it points outside the preview",
	login: "could not log in",
	browser: "could not start the browser",
	open: "could not open it",
	store: "could not save the image",
};

const JA_SIGN_IN_SKIPS: Record<PreviewSignInSkip, string> = {
	no_host:
		"ログインしてよいホストが登録されていない。管理者がホストを含めてログイン情報を設定し直すとログインする",
	not_https: "preview の URL が https でない",
	other_host: "preview のホストが、ログインしてよいと登録したホストと違う",
};

const EN_SIGN_IN_SKIPS: Record<PreviewSignInSkip, string> = {
	no_host:
		"no host to sign in to is registered; previews are signed in to once an admin sets the sign-in again with its host",
	not_https: "the preview's URL is not https",
	other_host:
		"the preview's host is not the one registered for signing in",
};

/**
 * The words of the post telling a thread that a pull request's preview is ready (`previewPost`). The pull request
 * is passed in as a Markdown link and a page as inline code.
 *
 * @example
 *   previewWords(locale).ready("[PR #12](https://github.com/acme/app/pull/12)", "https://preview.example");
 */
export const previewWords = dictionary({
	ja: {
		ready: (pull: string, url: string) => `${pull} の preview ができた: ${url}`,
		failedHeading: "撮れなかった画面:",
		skippedHeading: (max: number) => `${max} 枚を超えたので撮らなかった画面:`,
		failedPage: (path: string, reason: PreviewShotFailure) =>
			`- ${path}（${JA_FAILURES[reason]}）`,
		signedOut: (reason: PreviewSignInSkip) =>
			`ログインせずに撮った: ${JA_SIGN_IN_SKIPS[reason]}`,
	},
	en: {
		ready: (pull: string, url: string) =>
			`The preview of ${pull} is ready: ${url}`,
		failedHeading: "Pages that could not be captured:",
		skippedHeading: (max: number) =>
			`Pages not captured because there were more than ${max}:`,
		failedPage: (path: string, reason: PreviewShotFailure) =>
			`- ${path} (${EN_FAILURES[reason]})`,
		signedOut: (reason: PreviewSignInSkip) =>
			`Captured without signing in: ${EN_SIGN_IN_SKIPS[reason]}.`,
	},
});
