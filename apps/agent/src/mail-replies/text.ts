/**
 * The text of mail as every provider of a `Mailbox` (./types.ts) reads and writes it: a body's text out of its HTML,
 * without what it quotes of earlier mail and cut to a length the model can take, and the RFC 5322 message of a reply
 * saved as a draft.
 */

/** The most characters of one message's body {@link messageBodyText} returns; the rest is cut. */
export const MAX_MESSAGE_BODY_LENGTH = 8000;

/**
 * The most characters of all the bodies of a thread a `Mailbox` reads together ({@link withinThreadLength}); past it,
 * messages between the first and the newest are left out.
 */
export const MAX_THREAD_LENGTH = 40000;

/** The most characters of a message's body a `Mailbox`'s `find` returns; the rest is cut. */
export const MAX_FOUND_BODY_LENGTH = 2000;

/**
 * The header written in a draft saved for a reply to the message whose provider id is its value, so that the draft can
 * later be told from the drafts its person wrote (`Mailbox.findReplyDraft`).
 */
export const AGENT_REPLY_HEADER = "X-Agent-Reply-To";

// A message's body is read at most this many times the length it is cut to, so that a huge one costs a bounded time.
const MAX_SOURCE_LENGTH = MAX_MESSAGE_BODY_LENGTH * 8;

// Lines that start what a mail client appends below a reply: the message replied to, with its headers.
const ORIGINAL_MESSAGE =
	/^\s*-{2,}\s*(original message|元のメッセージ|元のメール)\s*-{2,}\s*$/i;
const QUOTED_FROM = /^\s*\**(from|差出人|送信者)\**\s*[:：]/i;
const QUOTED_SENT = /^\s*\**(sent|date|送信日時|日時|日付)\**\s*[:：]/i;

// The line a client writes above a quote: "On … wrote:", "2026年12月1日(火) 10:00 田中 <…>:".
const ATTRIBUTION_END = /[:：]\s*$/;
const ATTRIBUTION_WHO = /@|wrote|書きました/i;

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

// RFC 2047 caps an encoded word at 75 characters; 45 bytes are 60 in base64, plus `=?UTF-8?B?` and `?=`.
const ENCODED_WORD_BYTES = 45;

// RFC 5322's limit on a line, CRLF excluded.
const MAX_LINE_LENGTH = 998;

// The value of AGENT_REPLY_HEADER is a provider's id; anything that could end the header or add another is refused.
const HEADER_SAFE_ID = /^[\x21-\x7e]{1,900}$/;

/** What {@link withoutQuotes} returns. */
export interface UnquotedText {
	text: string;
	/** Whether anything was taken out. */
	removed: boolean;
}

/** What {@link messageBodyText} returns. */
export interface MessageBodyText {
	/** The text, cut to {@link MAX_MESSAGE_BODY_LENGTH} characters. */
	body: string;
	/** Whether {@link body} was cut. */
	truncated: boolean;
	/** Whether a quote of earlier mail was taken out of {@link body}. */
	quoteRemoved: boolean;
}

/** The headers of a reply to a message, for {@link replyMime}. */
export interface ReplyHeaders {
	/** The `To` header: the addresses to answer, as written in the original's `Reply-To`, `From` or `To`. */
	to: string;
	subject: string;
	/** The original's `Message-ID` (`<…>`), or `null` when it has none. */
	inReplyTo: string | null;
	/** The ids of `References` (`<…>` each), oldest first, the original's own last. */
	references: string[];
	/**
	 * The value of {@link AGENT_REPLY_HEADER}, which marks the draft as saved by the agent for the message of that
	 * provider id; absent for a draft the header is not written in.
	 */
	agentReplyTo?: string;
}

/** A header of a message, as a provider answers it. */
export interface MailHeader {
	name?: string;
	value?: string;
}

/**
 * Returns `text` with its HTML character references (`&#39;`, `&#x3042;`, `&amp;`…) decoded, for an excerpt a provider
 * HTML-escapes even for plain-text mail, and for the text of an HTML body. Unknown named references are left as they
 * are.
 */
export function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
		(entity, name: string) => {
			if (name.startsWith("#")) {
				const code =
					name[1] === "x" || name[1] === "X"
						? Number.parseInt(name.slice(2), 16)
						: Number.parseInt(name.slice(1), 10);
				return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
			}
			return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
		},
	);
}

/** Returns the text of the HTML `html`, without its markup, styles and scripts, a line per block. */
export function htmlText(html: string): string {
	return decodeEntities(
		html
			.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, "")
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
			.replace(/<[^>]*>/g, ""),
	)
		.replace(/[ \t ]+/g, " ")
		.replace(/ *\n */g, "\n")
		.replace(/\n{3,}/g, "\n\n");
}

/** Returns `text`, cut to `max` characters (code points) with `…` when it is longer, and whether it was cut. */
export function cutText(
	text: string,
	max: number,
): { text: string; truncated: boolean } {
	const chars = [...text];
	return chars.length > max
		? { text: `${chars.slice(0, max).join("")}…`, truncated: true }
		: { text, truncated: false };
}

/**
 * Returns the first of `messages` (a thread, oldest first) and as many of the newest as fit with it in `max`
 * characters of bodies; the newest is kept even when it does not fit. A thread that fits is returned whole.
 *
 * @example
 *   const kept = withinThreadLength(messages);
 *   const omitted = messages.length - kept.length;
 */
export function withinThreadLength<T extends { body: string }>(
	messages: readonly T[],
	max: number = MAX_THREAD_LENGTH,
): T[] {
	const length = (message: T) => [...message.body].length;
	const total = messages.reduce((sum, message) => sum + length(message), 0);
	if (total <= max || messages.length <= 2) {
		return [...messages];
	}
	const newest: T[] = [];
	let used = length(messages[0]);
	for (let index = messages.length - 1; index > 0; index -= 1) {
		const size = length(messages[index]);
		if (newest.length > 0 && used + size > max) {
			break;
		}
		newest.unshift(messages[index]);
		used += size;
	}
	return [messages[0], ...newest];
}

/**
 * Returns the text of one message's body for the model, as every provider reads it.
 *
 * @param source The body as written (`html` when it is HTML, markup kept), or `null` when it has none.
 * @param excerpt The provider's excerpt of the message, read when `source` is `null`; HTML-escaped.
 * @param afterOthers Whether the message follows others in its thread: then what it quotes of earlier mail is taken
 *   out (lines starting with `>`, their attribution, Outlook's quoted original, HTML `<blockquote>`s). The first message
 *   quotes nothing of the thread, so what it quotes (a forwarded mail…) is kept.
 */
export function messageBodyText(
	source: { text: string; html: boolean } | null,
	excerpt: string,
	afterOthers: boolean,
): MessageBodyText {
	let text: string;
	let quoteRemoved = false;
	let inputCut = false;
	if (source === null) {
		text = decodeEntities(excerpt);
	} else if (!afterOthers) {
		const capped = source.text.slice(0, MAX_SOURCE_LENGTH);
		inputCut = source.text.length > capped.length;
		text = source.html ? htmlText(capped) : capped;
	} else if (source.html) {
		const html = htmlWithoutQuotes(source.text);
		const plain = withoutQuotes(htmlText(html.html));
		text = plain.text;
		quoteRemoved = html.removed || plain.removed;
		inputCut = html.cut;
	} else {
		const capped = source.text.slice(0, MAX_SOURCE_LENGTH);
		const plain = withoutQuotes(capped);
		text = plain.text;
		quoteRemoved = plain.removed;
		inputCut = source.text.length > capped.length;
	}
	const body = cutText(text.trim(), MAX_MESSAGE_BODY_LENGTH);
	return {
		body: body.text,
		truncated: inputCut || body.truncated,
		quoteRemoved,
	};
}

/**
 * Returns `text` without what it quotes of earlier mail: lines starting with `>`, the line(s) introducing such a
 * quote ("On … wrote:"), and everything from an Outlook-style "-----Original Message-----" or a `From:` line
 * followed by a `Sent:` line. Trailing blank lines are dropped.
 */
export function withoutQuotes(text: string): UnquotedText {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	let end = lines.length;
	for (const [index, line] of lines.entries()) {
		const sentBelow = lines
			.slice(index + 1, index + 4)
			.some((next) => QUOTED_SENT.test(next));
		if (ORIGINAL_MESSAGE.test(line) || (QUOTED_FROM.test(line) && sentBelow)) {
			end = index;
			break;
		}
	}
	let removed = end < lines.length;
	const kept: string[] = [];
	let quoting = false;
	// Counting the trailing blank lines again for every quote start is quadratic on ">", "" alternating input, so a
	// check that found nothing is not repeated until a non-blank line follows.
	let lastText = -1;
	let checkedAt = -2;
	const dropChecked = (): void => {
		if (checkedAt === lastText) {
			return;
		}
		dropAttribution(kept);
		lastText = kept.length - 1;
		while (lastText >= 0 && kept[lastText].trim() === "") {
			lastText -= 1;
		}
		checkedAt = lastText;
	};
	for (const line of lines.slice(0, end)) {
		if (!/^\s*>/.test(line)) {
			kept.push(line);
			if (line.trim() !== "") {
				lastText = kept.length - 1;
			}
			quoting = false;
			continue;
		}
		if (!quoting) {
			dropChecked();
		}
		quoting = true;
		removed = true;
	}
	if (end < lines.length) {
		dropAttribution(kept);
	}
	while (kept.length > 0 && kept[kept.length - 1].trim() === "") {
		kept.pop();
	}
	return { text: kept.join("\n"), removed };
}

/** Removes from the end of `lines` the attribution of a quote that followed them, and the blank lines before it. */
function dropAttribution(lines: string[]): void {
	let last = lines.length - 1;
	while (last >= 0 && lines[last].trim() === "") {
		last -= 1;
	}
	if (last < 0 || !ATTRIBUTION_END.test(lines[last])) {
		return;
	}
	// A client wraps a long attribution: "On Mon, … Tanaka <tanaka@example.com>" and "wrote:" on the next line.
	const wrapped =
		last > 0 &&
		lines[last - 1].trim() !== "" &&
		/^\s*(on\s|20\d\d[年/-])/i.test(lines[last - 1]) &&
		!/^\s*(on\s|20\d\d[年/-])/i.test(lines[last]);
	const first = wrapped ? last - 1 : last;
	const attribution = lines.slice(first, last + 1).join(" ");
	// A line of the reply's own that ends with a colon ("2 点お伺いします:") names no one and writes no "wrote".
	if (!/\d/.test(attribution) || !ATTRIBUTION_WHO.test(attribution)) {
		return;
	}
	lines.length = first;
}

/** Returns the HTML `html` without its `<blockquote>`s, Gmail's attribution lines, and Outlook's quoted original. */
function htmlWithoutQuotes(html: string): {
	html: string;
	removed: boolean;
	cut: boolean;
} {
	// Each pass removes one nesting level, so the cost grows with depth times length; the input is bounded to keep it finite.
	let current = html.slice(0, MAX_SOURCE_LENGTH);
	const outlook = current.search(
		/<div\b[^>]*\bid="?(divRplyFwdMsg|appendonsend)\b/i,
	);
	if (outlook >= 0) {
		current = current.slice(0, outlook);
	}
	for (;;) {
		// The innermost first, so that a quote inside a quote does not end the outer one early.
		const next = current.replace(
			/<blockquote\b[^>]*>(?:(?!<blockquote\b)[\s\S])*?<\/blockquote\s*>/gi,
			"",
		);
		if (next === current) {
			break;
		}
		current = next;
	}
	// The cut above can leave a quote without its closing tag; everything after its opening is quoted text.
	const unclosed = current.search(/<blockquote\b/i);
	if (unclosed >= 0) {
		current = current.slice(0, unclosed);
	}
	current = current.replace(
		/<div\b[^>]*\bclass="[^"]*\bgmail_attr\b[^"]*"[^>]*>[\s\S]*?<\/div\s*>/gi,
		"",
	);
	return {
		html: current,
		removed: current !== html.slice(0, MAX_SOURCE_LENGTH),
		// Past a quote marker everything dropped was quoted text, so nothing of the reply was lost.
		cut: html.length > MAX_SOURCE_LENGTH && outlook < 0 && unclosed < 0,
	};
}

/**
 * Returns the headers of a reply to the message whose headers are `headers`, sent from `ownAddress`: to its
 * `Reply-To`, else its `From`, or its `To` when `From` is `ownAddress`; `Re: ` and its subject unless it already
 * starts with one; and its `Message-ID` as `In-Reply-To` and at the end of its `References`.
 */
export function replyHeaders(
	headers: readonly MailHeader[],
	ownAddress: string,
): ReplyHeaders {
	const header = (name: string) =>
		oneLine(
			headers.find((entry) => entry.name?.toLowerCase() === name.toLowerCase())
				?.value ?? "",
		);
	const from = header("From");
	const fromSelf =
		ownAddress !== "" &&
		splitAddresses(from).some(
			(address) => bareAddress(address) === ownAddress.toLowerCase(),
		);
	const to = header("Reply-To") || (fromSelf ? header("To") : "") || from;
	const subject = header("Subject");
	const messageId = messageIds(header("Message-ID")).at(-1) ?? null;
	const references = messageIds(header("References"));
	if (messageId !== null && references.at(-1) !== messageId) {
		references.push(messageId);
	}
	return {
		to,
		subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`.trimEnd(),
		inReplyTo: messageId,
		references,
	};
}

/**
 * Returns the RFC 5322 message of a reply with `headers` and the plain-text `body`, for a provider that saves a draft
 * from its raw message: UTF-8, the body in base64, non-ASCII header text in RFC 2047 encoded words, CRLF line ends.
 * `From` is left out, for the provider to fill in, or for the caller to put before it.
 */
export function replyMime(headers: ReplyHeaders, body: string): string {
	const lines = [
		`To: ${encodeAddressList(headers.to)}`,
		`Subject: ${encodeText(headers.subject)}`,
	];
	if (headers.inReplyTo !== null) {
		lines.push(`In-Reply-To: ${headers.inReplyTo}`);
	}
	if (headers.references.length > 0) {
		lines.push(foldIds("References", headers.references));
	}
	if (
		headers.agentReplyTo !== undefined &&
		HEADER_SAFE_ID.test(headers.agentReplyTo)
	) {
		lines.push(`${AGENT_REPLY_HEADER}: ${headers.agentReplyTo}`);
	}
	lines.push(
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: base64",
		"",
		wrap(
			encodeBase64(new TextEncoder().encode(body.replace(/\r?\n/g, "\r\n"))),
		),
	);
	return lines.join("\r\n");
}

/** Splits an address list at its commas, but not at those inside a quoted name or an angle-bracketed address. */
export function splitAddresses(list: string): string[] {
	const addresses: string[] = [];
	let current = "";
	let quoted = false;
	let angled = false;
	for (let index = 0; index < list.length; index += 1) {
		const char = list[index];
		if (char === "\\" && quoted) {
			current += char + (list[index + 1] ?? "");
			index += 1;
			continue;
		}
		if (char === '"') {
			quoted = !quoted;
		} else if (!quoted && char === "<") {
			angled = true;
		} else if (!quoted && char === ">") {
			angled = false;
		} else if (char === "," && !quoted && !angled) {
			addresses.push(current.trim());
			current = "";
			continue;
		}
		current += char;
	}
	addresses.push(current.trim());
	return addresses.filter((address) => address !== "");
}

/** Returns the address of one entry of an address list (`Tanaka <tanaka@example.com>`), in lowercase. */
export function bareAddress(address: string): string {
	return (/<([^<>]+)>/.exec(address)?.[1] ?? address).trim().toLowerCase();
}

// A header value read back from a provider is put into a header of the reply; a line break in it would add headers.
function oneLine(value: string): string {
	return value.replace(/[\r\n]+[ \t]*/g, " ").trim();
}

function messageIds(value: string): string[] {
	return value.match(/<[^<>\s]+>/g) ?? [];
}

// A provider may answer a header's encoded words decoded, and a header cannot carry the raw non-ASCII name back.
function encodeAddressList(list: string): string {
	return splitAddresses(list)
		.map((address) => {
			if (isAscii(address)) {
				return address;
			}
			const named = /^(.*?)\s*<([^<>]+)>$/.exec(address);
			if (named === null) {
				return address;
			}
			const name = named[1]
				.trim()
				.replace(/^"(.*)"$/, "$1")
				.replace(/\\(.)/g, "$1");
			return `${encodeWords(name)} <${named[2].trim()}>`;
		})
		.join(", ");
}

function encodeText(text: string): string {
	return isAscii(text) && text.length <= MAX_LINE_LENGTH - "Subject: ".length
		? text
		: encodeWords(text);
}

/** Encodes `text` as RFC 2047 `B` words of UTF-8, splitting between characters, one folded line each. */
function encodeWords(text: string): string {
	const encoder = new TextEncoder();
	const words: string[] = [];
	let chunk: number[] = [];
	for (const char of text) {
		const bytes = encoder.encode(char);
		if (chunk.length + bytes.length > ENCODED_WORD_BYTES) {
			words.push(`=?UTF-8?B?${encodeBase64(new Uint8Array(chunk))}?=`);
			chunk = [];
		}
		chunk.push(...bytes);
	}
	if (chunk.length > 0 || words.length === 0) {
		words.push(`=?UTF-8?B?${encodeBase64(new Uint8Array(chunk))}?=`);
	}
	return words.join("\r\n ");
}

function foldIds(name: string, ids: readonly string[]): string {
	const line = `${name}: ${ids.join(" ")}`;
	return line.length <= MAX_LINE_LENGTH
		? line
		: `${name}: ${ids.join("\r\n ")}`;
}

function isAscii(text: string): boolean {
	return /^[\x20-\x7e]*$/.test(text);
}

function wrap(base64: string): string {
	return base64.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}
