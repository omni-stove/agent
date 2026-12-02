import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ScreenshotsPost } from "../types";
import {
	MAX_PREVIEW_SHOTS,
	type PreviewBrowser,
	type PreviewBucket,
	type PreviewShotFailure,
	type PreviewShots,
	shootPreview,
} from "./shoot";
import type { PreviewTarget } from "./store";

/** What a preview tells the thread: its screenshots, or only its URL when no page was asked to be shot. */
export type PreviewPost = ScreenshotsPost | { kind: "markdown"; text: string };

const FAILURE_REASONS: Record<PreviewShotFailure, string> = {
	outside: "preview の外を指している",
	login: "ログインできなかった",
	browser: "ブラウザを起動できなかった",
	open: "開けなかった",
	store: "画像を保存できなかった",
};

/**
 * Builds the post telling the thread that `preview`'s deployment is ready.
 *
 * Without `shots` (no page was asked to be shot), it is a Markdown post of the preview's URL and the PR's link.
 * With them, it is a `screenshots` post of the same text with the images shot, followed by the pages that could
 * not be shot and why, and those past {@link MAX_PREVIEW_SHOTS}.
 *
 * @param preview The PR's number and URL, and the preview's URL.
 * @param shots What `shootPreview` did, or `null` when there was nothing to shoot.
 * @param locale The thread's language, which the post is written in.
 */
export function previewPost(
	preview: { prNumber: number; prUrl: string; environmentUrl: string },
	shots: PreviewShots | null,
	locale: Locale = DEFAULT_LOCALE,
): PreviewPost {
	const headline = `[PR #${preview.prNumber}](${preview.prUrl}) の preview ができた: ${preview.environmentUrl}`;
	if (shots === null) {
		return { kind: "markdown", text: headline };
	}
	const lines = [headline];
	if (shots.failed.length > 0) {
		lines.push(
			"",
			"撮れなかった画面:",
			...shots.failed.map(
				({ path, reason }) => `- ${code(path)}（${FAILURE_REASONS[reason]}）`,
			),
		);
	}
	if (shots.skipped.length > 0) {
		lines.push(
			"",
			`${MAX_PREVIEW_SHOTS} 枚を超えたので撮らなかった画面:`,
			...shots.skipped.map((path) => `- ${code(path)}`),
		);
	}
	return { kind: "screenshots", text: lines.join("\n"), images: shots.images };
}

/**
 * Shoots `target`'s pages and builds the post for it: what the thread posts when `PreviewStore` hands out
 * a preview. With no page to shoot, no browser is started and the post is the URL only.
 *
 * @param deps As `shootPreview` takes them.
 * @param target The preview handed out by `PreviewStore`.
 * @param prUrl The pull request's URL, linked from the post.
 * @param locale The thread's language, which the post is written in.
 * @returns The post (see {@link previewPost}). Never throws: pages that fail are listed in it.
 */
export async function capturePreview(
	deps: {
		launch: () => Promise<PreviewBrowser>;
		bucket: PreviewBucket;
		logins?: string;
	},
	target: PreviewTarget,
	prUrl: string,
	locale: Locale = DEFAULT_LOCALE,
): Promise<PreviewPost> {
	const preview = {
		prNumber: target.prNumber,
		prUrl,
		environmentUrl: target.environmentUrl,
	};
	if (target.paths.length === 0) {
		return previewPost(preview, null, locale);
	}
	return previewPost(preview, await shootPreview(deps, target), locale);
}

/** Shows `path` as inline code; it comes from a workflow's result, so it must not turn into Markdown. */
function code(path: string): string {
	return `\`${path.replace(/[`\r\n]/g, "")}\``;
}
