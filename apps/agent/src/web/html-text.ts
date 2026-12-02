/** The text of an HTML page, as {@link htmlText} extracts it. */
export interface HtmlText {
	/** The `<title>`, or `null` when the page has none. */
	title: string | null;
	/** The body's text, one block per line. */
	text: string;
}

// Their content is never text a reader sees, or is the site's menus and footers around every page.
const DROPPED_ELEMENTS = [
	"title",
	"script",
	"style",
	"noscript",
	"template",
	"svg",
	"iframe",
	"select",
	"nav",
	"footer",
	"aside",
];

const BLOCK_ELEMENTS =
	"p|div|section|article|main|header|h[1-6]|ul|ol|dl|dt|dd|table|tr|pre|blockquote|figure|figcaption|form|hr";

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	copy: "©",
	reg: "®",
	hellip: "…",
	mdash: "—",
	ndash: "–",
	yen: "¥",
};

/**
 * Extracts the title and the readable text of an HTML document: drops scripts, styles, menus and footers, puts
 * each block element and list item on its own line without blank lines, strips the remaining tags and decodes the
 * entities. The `<main>` element's text is taken when the page has one, the `<body>`'s otherwise.
 *
 * A regex pass rather than `HTMLRewriter`, which only the Workers runtime has, so that the tests run on Node.
 *
 * @param html The decoded document.
 */
export function htmlText(html: string): HtmlText {
	const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	const title =
		titleMatch?.[1] === undefined ? "" : clean(decodeEntities(titleMatch[1]));
	let body = html.replace(/<!--[\s\S]*?-->/g, "");
	body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(body)?.[1] ?? body).replace(
		/<head[^>]*>[\s\S]*?<\/head>/i,
		"",
	);
	for (const element of DROPPED_ELEMENTS) {
		body = body.replace(
			new RegExp(`<${element}\\b[^>]*>[\\s\\S]*?</${element}>`, "gi"),
			"",
		);
	}
	body = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(body)?.[1] ?? body;
	const text = body
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<li\b[^>]*>/gi, "\n- ")
		.replace(/<\/?(?:td|th)\b[^>]*>/gi, " ")
		.replace(new RegExp(`</?(?:${BLOCK_ELEMENTS})\\b[^>]*>`, "gi"), "\n")
		.replace(/<[^>]*>/g, "");
	return {
		title: title === "" ? null : title,
		text: decodeEntities(text)
			.split("\n")
			.map(clean)
			.filter((line) => line !== "")
			.join("\n"),
	};
}

function clean(line: string): string {
	return line.replace(/[ \t\r\f\v ]+/g, " ").trim();
}

function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
		(entity, name: string) => {
			if (name.startsWith("#")) {
				const code =
					name[1] === "x" || name[1] === "X"
						? Number.parseInt(name.slice(2), 16)
						: Number.parseInt(name.slice(1), 10);
				return code > 0 && code <= 0x10ffff
					? String.fromCodePoint(code)
					: entity;
			}
			return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
		},
	);
}
