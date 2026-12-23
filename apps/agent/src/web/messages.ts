import { dictionary } from "../i18n/locale";

/**
 * The reasons a web page cannot be read (`WebPageError`'s message), which `web_search`'s `read` relays to the thread.
 *
 * @example
 *   webPageWords(locale).notFound(404);
 */
export const webPageWords = dictionary({
	ja: {
		unreachable:
			"ページに接続できませんでした。本文を貼るか、PDF などのファイルで送ってください",
		tooManyRedirects:
			"ページの転送が続いて読めませんでした。本文を貼るか、PDF などのファイルで送ってください",
		malformedUrl: "URL の形が正しくありません",
		notHttp: "http か https の URL しか読めません",
		credentials: "認証情報の入った URL は読めません",
		privateHost: "公開されていないホストのページは読めません",
		pdfTooLarge: (limit: string) =>
			`PDF が ${limit} を超えているため読めません。必要なページだけを抜き出して、ファイルとして送ってください`,
		notPdf:
			"PDF として返されたファイルの中身が PDF ではありませんでした。ファイルとして送ってください",
		unsupportedType: (mimeType: string) => `${mimeType} のページは読めません`,
		noText:
			"ページに本文が見つかりませんでした。JavaScript で表示するページかもしれません。本文を貼るか、PDF などのファイルで送ってください",
		refused: (status: number) =>
			`このページは自動での読み取りを断っているか、ログインが要るため読めませんでした（HTTP ${status}）。本文を貼るか、PDF などのファイルで送ってください`,
		notFound: (status: number) =>
			`ページが見つかりませんでした（HTTP ${status}）`,
		failed: (status: number) =>
			`ページを読めませんでした（HTTP ${status}）。本文を貼るか、PDF などのファイルで送ってください`,
		unsupportedCharset: (charset: string) =>
			`文字コード ${charset} のページは読めません`,
	},
	en: {
		unreachable:
			"Couldn't connect to the page. Paste its text, or send it as a file such as a PDF",
		tooManyRedirects:
			"The page kept redirecting and couldn't be read. Paste its text, or send it as a file such as a PDF",
		malformedUrl: "The URL is malformed",
		notHttp: "Only http and https URLs can be read",
		credentials: "URLs that contain credentials can't be read",
		privateHost: "Pages on hosts that aren't public can't be read",
		pdfTooLarge: (limit: string) =>
			`The PDF is over ${limit}, so it couldn't be read. Send just the pages you need as a file`,
		notPdf: "The file sent as a PDF wasn't a PDF. Send it as a file",
		unsupportedType: (mimeType: string) =>
			`Pages of type ${mimeType} can't be read`,
		noText:
			"No text was found on the page. It may be a page drawn with JavaScript. Paste its text, or send it as a file such as a PDF",
		refused: (status: number) =>
			`This page refuses automated reading or needs a login, so it couldn't be read (HTTP ${status}). Paste its text, or send it as a file such as a PDF`,
		notFound: (status: number) => `The page wasn't found (HTTP ${status})`,
		failed: (status: number) =>
			`Couldn't read the page (HTTP ${status}). Paste its text, or send it as a file such as a PDF`,
		unsupportedCharset: (charset: string) =>
			`Pages in the ${charset} encoding can't be read`,
	},
});

/** The words of one locale; see {@link webPageWords}. */
export type WebPageWords = ReturnType<typeof webPageWords>;
