import type { Locale } from "../../i18n/locale";
import type { ToolBlocksOutput } from "../../types";
import { type PageReader, WebPageError } from "../../web/page-reader";
import { ToolError } from "../errors";
import { webSearchWords } from "./lookup-messages";

const MAX_TURN_PDF_BYTES = 20 * 1024 * 1024;

/** What `web_search`'s `read` returns to the model for an HTML or text page. */
export interface WebSearchPageText {
	url: string;
	title: string | null;
	text: string;
	/** `true` when the page went on past `text`. */
	truncated: boolean;
}

/**
 * What `web_search`'s `read` returns for a PDF: the URL, then the file as a document block, which the model reads
 * itself.
 */
export interface WebSearchPagePdf extends ToolBlocksOutput {
	url: string;
}

/** What `web_search`'s `read` returns to the model. */
export type WebSearchPageOutput = WebSearchPageText | WebSearchPagePdf;

/**
 * The texts not written by the model that a turn has seen so far (its posts, the people's posts in the thread's
 * history, what its tools took from outside as their `pageSources` declare), which the URLs `web_search`'s `read`
 * reads must come from.
 *
 * Without it, instructions in a page could have the model fetch a URL it writes itself, with the thread's content
 * in the query, and so send it to anyone; a URL found in these texts carries nothing the model made up. So no text
 * the model wrote, such as the agent's earlier replies or a tool's output repeating the model's input, is added.
 *
 * @feature web_search
 */
export class PageSources {
	readonly #texts: string[] = [];
	#pdfBytes = 0;

	/** Adds a text whose URLs may be read. */
	add(text: string): void {
		this.#texts.push(text);
	}

	/**
	 * Reserves `bytes` of the turn's PDF budget, and returns whether they fit. The PDFs given to the model are
	 * resent on every round of the turn, so their sum is bounded as well as each one.
	 */
	reservePdf(bytes: number): boolean {
		if (this.#pdfBytes + bytes > MAX_TURN_PDF_BYTES) {
			return false;
		}
		this.#pdfBytes += bytes;
		return true;
	}

	/** Returns whether `url` appears in one of the texts, also with `&` escaped as Slack sends it. */
	has(url: string): boolean {
		const escaped = url.replaceAll("&", "&amp;");
		return this.#texts.some(
			(text) => text.includes(url) || text.includes(escaped),
		);
	}
}

/** What {@link readPublicPage} works with. */
export interface WebPageReadDeps {
	reader: PageReader;
	sources: PageSources;
	/** Hosts never read: the Worker's own host. */
	blockedHosts: string[];
}

/**
 * Reads the public web page at `url` with {@link PageReader} for `web_search`'s `read`, and gives its text, or the
 * PDF itself, to the model, to answer about it, summarize it, or use it in a page or file
 * (「この記事を要約して」「この PDF を要約して」).
 *
 * Only URLs found in `deps.sources` are read, and the PDFs read for one post are at most
 * {@link MAX_TURN_PDF_BYTES} together.
 *
 * @param url The URL the model sent; trimmed before use.
 * @param locale The language of the refusals.
 * @returns The page's text, or the PDF as `resultBlocks`.
 * @throws ToolError When `url` is empty or not in the sources (which the model can fix), and, as final, when the
 *   PDF would go past the turn's budget or the page cannot be read ({@link WebPageError}'s reason).
 * @feature web_search
 */
export async function readPublicPage(
	deps: WebPageReadDeps,
	url: unknown,
	locale: Locale,
): Promise<WebSearchPageOutput> {
	const words = webSearchWords(locale);
	const link = typeof url === "string" ? url.trim() : "";
	if (link === "") {
		throw new ToolError(words.emptyLink);
	}
	if (!deps.sources.has(link)) {
		throw new ToolError(words.notInSources);
	}
	try {
		const page = await deps.reader.read(link, {
			blockedHosts: deps.blockedHosts,
		});
		if ("pdf" in page) {
			if (!deps.sources.reservePdf(page.pdf.byteLength)) {
				throw new ToolError(words.pdfTooMuch, { final: true });
			}
			return {
				url: page.url,
				resultBlocks: [
					{ type: "text", text: JSON.stringify({ url: page.url }) },
					{
						type: "document",
						title: page.url,
						source: {
							type: "base64",
							media_type: "application/pdf",
							data: Buffer.from(page.pdf).toString("base64"),
						},
					},
				],
			};
		}
		return { ...page };
	} catch (error) {
		if (error instanceof WebPageError) {
			// Only a URL in the sources is read, so another URL cannot fix even a malformed one.
			throw new ToolError(error.message, { final: true });
		}
		throw error;
	}
}
