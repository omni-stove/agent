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

const BLOCK_ELEMENT =
	/^(?:p|div|section|article|header|h[1-6]|ul|ol|dl|dt|dd|table|tr|pre|blockquote|figure|figcaption|form|hr)$/;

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
 * Done in one forward scan rather than with `HTMLRewriter`, which only the Workers runtime has, so that the tests
 * run on Node.
 *
 * @param html The decoded document.
 */
export function htmlText(html: string): HtmlText {
	// One forward scan, every search starting where the last ended: a tag or a dropped element that never closes
	// ends the scan instead of being searched for again from each later `<`, which is quadratic on a crafted page.
	const out: string[] = [];
	let outLength = 0;
	const emit = (piece: string): void => {
		out.push(piece);
		outLength += piece.length;
	};
	let title = "";
	let titleSeen = false;
	let mainStart = -1;
	let mainEnd = -1;
	const tagName = /<(\/?)([a-z][a-z0-9]*)/iy;
	let pos = 0;
	while (pos < html.length) {
		const lt = html.indexOf("<", pos);
		if (lt === -1) {
			emit(html.slice(pos));
			break;
		}
		emit(html.slice(pos, lt));
		if (html.startsWith("<!--", lt)) {
			const end = html.indexOf("-->", lt + 4);
			if (end === -1) break;
			pos = end + 3;
			continue;
		}
		const gt = html.indexOf(">", lt + 1);
		if (gt === -1) {
			emit(html.slice(lt));
			break;
		}
		tagName.lastIndex = lt;
		const match = tagName.exec(html);
		pos = gt + 1;
		if (match === null) continue;
		const closing = match[1] === "/";
		const name = (match[2] ?? "").toLowerCase();
		if (!closing && DROPPED_ELEMENTS.includes(name)) {
			if (html[gt - 1] === "/") continue;
			const close = new RegExp(`</${name}\\b`, "gi");
			close.lastIndex = pos;
			const found = close.exec(html);
			if (found === null) break;
			if (name === "title" && !titleSeen) {
				titleSeen = true;
				title = clean(decodeEntities(html.slice(pos, found.index)));
			}
			const closeGt = html.indexOf(">", found.index);
			if (closeGt === -1) break;
			pos = closeGt + 1;
			continue;
		}
		if (name === "main") {
			emit("\n");
			if (!closing && mainStart === -1) mainStart = outLength;
			else if (closing && mainStart !== -1) mainEnd = outLength;
		} else if (name === "br" && !closing) emit("\n");
		else if (name === "li" && !closing) emit("\n- ");
		else if (name === "td" || name === "th") emit(" ");
		else if (BLOCK_ELEMENT.test(name)) emit("\n");
	}
	const joined = out.join("");
	const text =
		mainStart !== -1 && mainEnd !== -1
			? joined.slice(mainStart, mainEnd)
			: joined;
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
