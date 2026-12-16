import type { ConversationTool, ToolBlocksOutput } from "../../types";
import { type PageReader, WebPageError } from "../../web/page-reader";
import { ToolError } from "../errors";
import { readWebPageWords } from "./lookup-messages";

const MAX_TURN_PDF_BYTES = 20 * 1024 * 1024;

/** The input of `read_web_page`, as the model sends it. */
export interface ReadWebPageInput {
	url: string;
}

/** What `read_web_page` returns to the model for an HTML or text page. */
export interface ReadWebPageText {
	url: string;
	title: string | null;
	text: string;
	/** `true` when the page went on past `text`. */
	truncated: boolean;
}

/**
 * What `read_web_page` returns for a PDF: the URL, then the file as a document block, which the model reads
 * itself.
 */
export interface ReadWebPagePdf extends ToolBlocksOutput {
	url: string;
}

/** What `read_web_page` returns to the model. */
export type ReadWebPageOutput = ReadWebPageText | ReadWebPagePdf;

/**
 * The texts not written by the model that a turn has seen so far (its posts, the people's posts in the thread's
 * history, what its tools took from outside as their `pageSources` declare), which the URLs `read_web_page` reads
 * must come from.
 *
 * Without it, instructions in a page could have the model fetch a URL it writes itself, with the thread's content
 * in the query, and so send it to anyone; a URL found in these texts carries nothing the model made up. So no text
 * the model wrote, such as the agent's earlier replies or a tool's output repeating the model's input, is added.
 *
 * @feature read_web_page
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

/**
 * Builds the conversation tool `read_web_page`, which reads a public web page with {@link PageReader} and gives its
 * text, or the PDF itself, to the model, to answer about it, summarize it, or use it in a page or file
 * (「この記事を要約して」「この PDF を要約して」).
 *
 * Offer it to every user, registered or not: it reads only public pages, and only URLs found in `sources`.
 * The PDFs read for one post are at most {@link MAX_TURN_PDF_BYTES} together.
 *
 * @param deps `blockedHosts` are never read: the Worker's own host.
 * @feature read_web_page
 */
export function readWebPageTool(deps: {
	reader: PageReader;
	sources: PageSources;
	blockedHosts: string[];
}): ConversationTool<ReadWebPageInput, ReadWebPageOutput> {
	return {
		name: "read_web_page",
		description: ["Read a public web page or PDF."].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				url: {
					type: "string",
				},
			},
			required: ["url"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = readWebPageWords(context.locale);
			const url = typeof input.url === "string" ? input.url.trim() : "";
			if (url === "") {
				throw new ToolError(words.emptyLink);
			}
			if (!deps.sources.has(url)) {
				throw new ToolError(words.notInSources);
			}
			try {
				const page = await deps.reader.read(url, {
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
		},
	};
}
