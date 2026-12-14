import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";
import type { ReleaseDemoStatus } from "./store";

/**
 * The words of the demo cards, of what their buttons tell, and of what the webhook posts in a card's thread, by the
 * channel's language.
 *
 * @example
 *   releaseDemoWords(locale).publishButton;
 */
export const releaseDemoWords = dictionary({
	ja: {
		title: (product: string, version: string) =>
			`${[product, version].filter((part) => part !== "").join(" ")} のデモ動画（下書き）`,
		videoLink: "動画を見る",
		gifLink: "GIF",
		posterAlt: "デモ動画の最初の画面",
		scenesHeading: "シーン",
		fallbackScene: "撮影に失敗したので文字のカードで見せています",
		prsHeading: "載せた PR",
		morePrs: (count: number) => `ほか ${count} 件`,
		range: (base: string, head: string) => `範囲: ${base}..${head}`,
		runLink: "作った run",
		publishButton: "公開する",
		remakeButton: "作り直す",
		discardButton: "出さない",
		pending:
			"公開すると、リリースノートに埋め込める URL に置きます。直したいところがあれば「作り直す」を押してください",
		statuses: {
			publishing: (by: string) => `${by} が公開を頼みました。公開しています`,
			published: (by: string) => `${by} が公開しました`,
			remaking: (by: string) =>
				`${by} が作り直しを頼みました。直したいところをこのカードのスレッドに返信してください`,
			regenerating: (by: string) => `${by} の指示で作り直しています`,
			discarding: (by: string) => `${by} が出さないことにしました`,
			discarded: (by: string) => `${by} が出さないことにしました`,
		} satisfies Record<
			Exclude<ReleaseDemoStatus, "drafted">,
			(by: string) => string
		>,
		askInstructions: (who: string) =>
			`${who} 直したいところをこのスレッドに返信してください（例:「2 つ目のシーンを外して」「字幕をもっと短く」）`,
		notFound: "この下書きは見つかりませんでした",
		closed: {
			publishing: "この下書きはすでに公開を頼まれています",
			published: "この下書きはすでに公開されています",
			remaking: "この下書きはすでに作り直しを頼まれ、指示を待っています",
			regenerating: "この下書きはすでに作り直しています",
			discarding: "この下書きはすでに出さないことになっています",
			discarded: "この下書きはすでに消してあります",
		} satisfies Record<Exclude<ReleaseDemoStatus, "drafted">, string>,
		noWorkflow: (repo: RepoName) =>
			`${repo} に release-demo.yml がありません。omni-stove/.github の install.sh --release-demo で入れてください`,
		dispatchFailed: (reason: string) =>
			`release-demo.yml を起動できませんでした（${reason}）。もう一度試してください`,
		published: (video: string) =>
			`公開しました。リリースノートにはこの URL を埋め込めます: ${video}`,
		publishFailed: (error: string, runUrl: string) =>
			`公開に失敗しました（${error}）。下書きに戻したので、もう一度「公開する」を押せます。run: ${runUrl}`,
		discardFailed: (error: string, runUrl: string) =>
			`下書きを消せませんでした（${error}）。下書きに戻したので、もう一度「出さない」を押せます。run: ${runUrl}`,
		remade: "作り直した下書きです。前の下書きは消します",
		remakeNoChanges: (runUrl: string) =>
			`作り直してみましたが、見せる変更がなくなりました。前の下書きはそのまま残しています。run: ${runUrl}`,
		remakeFailed: (error: string, runUrl: string) =>
			`作り直しに失敗しました（${error}）。前の下書きに戻したので、そのまま公開するか、もう一度作り直せます。run: ${runUrl}`,
	},
	en: {
		title: (product, version) =>
			`Demo video of ${[product, version].filter((part) => part !== "").join(" ")} (draft)`,
		videoLink: "Watch the video",
		gifLink: "GIF",
		posterAlt: "The first frame of the demo video",
		scenesHeading: "Scenes",
		fallbackScene: "shown as a text card, as shooting it failed",
		prsHeading: "Pull requests shown",
		morePrs: (count) => `and ${count} more`,
		range: (base, head) => `Range: ${base}..${head}`,
		runLink: "The run that made it",
		publishButton: "Publish",
		remakeButton: "Remake",
		discardButton: "Don't publish",
		pending:
			"Publishing puts it at a URL release notes can embed. To change something, press Remake.",
		statuses: {
			publishing: (by) => `${by} asked to publish it. Publishing.`,
			published: (by) => `${by} published it.`,
			remaking: (by) =>
				`${by} asked to remake it. Reply with what to change in this card's thread.`,
			regenerating: (by) => `Remaking it as ${by} asked.`,
			discarding: (by) => `${by} decided not to publish it.`,
			discarded: (by) => `${by} decided not to publish it.`,
		},
		askInstructions: (who) =>
			`${who} Reply in this thread with what to change (e.g. "drop the second scene", "shorter captions").`,
		notFound: "This draft could not be found.",
		closed: {
			publishing: "Publishing this draft has already been asked for.",
			published: "This draft has already been published.",
			remaking:
				"Remaking this draft has already been asked for and is waiting for what to change.",
			regenerating: "This draft is already being remade.",
			discarding: "This draft has already been set not to be published.",
			discarded: "This draft has already been deleted.",
		},
		noWorkflow: (repo) =>
			`${repo} has no release-demo.yml. Add it with install.sh --release-demo of omni-stove/.github.`,
		dispatchFailed: (reason) =>
			`Could not start release-demo.yml (${reason}). Try again.`,
		published: (video) =>
			`Published. Release notes can embed this URL: ${video}`,
		publishFailed: (error, runUrl) =>
			`Publishing failed (${error}). It is a draft again, so Publish can be pressed again. Run: ${runUrl}`,
		discardFailed: (error, runUrl) =>
			`Deleting the draft failed (${error}). It is a draft again, so Don't publish can be pressed again. Run: ${runUrl}`,
		remade: "The remade draft. The previous one will be deleted.",
		remakeNoChanges: (runUrl) =>
			`Remaking it left nothing to show. The previous draft is kept as it was. Run: ${runUrl}`,
		remakeFailed: (error, runUrl) =>
			`Remaking it failed (${error}). The previous draft is back, so it can be published as is or remade again. Run: ${runUrl}`,
	},
});
