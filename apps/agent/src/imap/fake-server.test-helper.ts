import { type ImapConnect, type ImapSocket, internalDate } from "./client";

/** A message the fake server keeps. */
export interface FakeMessage {
	uid: number;
	/** The message as the server keeps it, CRLF line ends. */
	raw: string | Uint8Array;
	flags: string[];
	/** Its `INTERNALDATE`, as the server writes it (`17-Dec-2026 10:00:00 +0900`). */
	internalDate: string;
}

/** A folder the fake server keeps. */
export interface FakeFolder {
	/** Its name as written on the wire (modified UTF-7). */
	path: string;
	/** Its LIST attributes, special-use flags included. */
	flags: string[];
	uidValidity: number;
	messages: FakeMessage[];
}

/** How the fake server behaves. */
export interface FakeServerOptions {
	username?: string;
	password?: string;
	/** The capabilities announced before sign-in; `AUTH=PLAIN` makes the client use AUTHENTICATE. */
	capabilities?: string[];
	/** The capabilities announced after sign-in; defaults to `capabilities`. */
	capabilitiesAfterLogin?: string[];
	folders: FakeFolder[];
	delimiter?: string;
	/** Never greets nor answers anything, as a server that hangs. */
	silent?: boolean;
	/** The size of the pieces the answers are written in, to cut lines and literals across reads. */
	chunkSize?: number;
}

/** The fake server: its `connect`, the command lines it received (literals as `{n}` only), and its folders. */
export interface FakeServer {
	connect: ImapConnect;
	commands: string[];
	folders: FakeFolder[];
	/** How many connections were opened. */
	connections: number;
}

type Token = string | Token[];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Returns an IMAP server that answers the commands of the client (`src/imap/client.ts`) with fixed responses over
 * `options.folders`: CAPABILITY, AUTHENTICATE PLAIN, LOGIN, LIST, EXAMINE, UID SEARCH (ALL, (UN)DELETED, (UN)DRAFT,
 * SINCE, FROM, TO, CC, SUBJECT, TEXT, HEADER, OR, NOT, and lists, matched on the raw text as substrings), UID FETCH,
 * APPEND and LOGOUT. It sends each literal of FETCH as a literal, and asks for each literal of the client's.
 */
export function fakeImapServer(options: FakeServerOptions): FakeServer {
	const server: FakeServer = {
		commands: [],
		folders: options.folders,
		connections: 0,
		connect: () => {
			server.connections += 1;
			return openSession(options, server);
		},
	};
	return server;
}

function openSession(
	options: FakeServerOptions,
	server: FakeServer,
): ImapSocket {
	let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	let closed = false;
	const readable = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c;
		},
	});
	const send = (data: string | Uint8Array) => {
		if (closed) {
			return;
		}
		const bytes = typeof data === "string" ? encoder.encode(data) : data;
		const size = options.chunkSize ?? bytes.length;
		for (let at = 0; at < bytes.length; at += size) {
			controller?.enqueue(bytes.slice(at, at + size));
		}
	};
	const close = () => {
		if (!closed) {
			closed = true;
			controller?.close();
		}
	};

	let capabilities = options.capabilities ?? ["IMAP4rev1"];
	let selected: FakeFolder | null = null;
	let buffer = new Uint8Array(0);
	let parts: (string | Uint8Array)[] = [];
	let literal: number | null = null;
	let saslTag: string | null = null;

	const handle = (command: (string | Uint8Array)[]) => {
		const first = typeof command[0] === "string" ? command[0] : "";
		server.commands.push(
			command.filter((part) => typeof part === "string").join(""),
		);
		if (saslTag !== null) {
			const tag = saslTag;
			saslTag = null;
			authenticate(tag, first.trim());
			return;
		}
		const tokens = tokenize(command);
		const tag = String(tokens[0]);
		const name = String(tokens[1] ?? "").toUpperCase();
		const args = tokens.slice(2);
		switch (name) {
			case "CAPABILITY":
				send(`* CAPABILITY ${capabilities.join(" ")}\r\n${tag} OK done\r\n`);
				return;
			case "AUTHENTICATE":
				if (args[1] === undefined) {
					saslTag = tag;
					send("+ \r\n");
				} else {
					authenticate(tag, String(args[1]));
				}
				return;
			case "LOGIN":
				signedIn(tag, String(args[0]), String(args[1]));
				return;
			case "LIST":
				for (const folder of server.folders) {
					send(
						`* LIST (${folder.flags.join(" ")}) "${options.delimiter ?? "/"}" "${folder.path}"\r\n`,
					);
				}
				send(`${tag} OK LIST done\r\n`);
				return;
			case "EXAMINE": {
				const folder = server.folders.find((each) => each.path === args[0]);
				if (folder === undefined) {
					send(`${tag} NO [NONEXISTENT] no such folder\r\n`);
					return;
				}
				selected = folder;
				send(
					`* ${folder.messages.length} EXISTS\r\n* OK [UIDVALIDITY ${folder.uidValidity}] ok\r\n${tag} OK [READ-ONLY] done\r\n`,
				);
				return;
			}
			case "UID":
				uidCommand(tag, String(args[0]).toUpperCase(), args.slice(1));
				return;
			case "APPEND": {
				const folder = server.folders.find((each) => each.path === args[0]);
				const flags = args[1];
				const message = args[2];
				if (folder === undefined || !Array.isArray(flags)) {
					send(`${tag} NO [TRYCREATE] no such folder\r\n`);
					return;
				}
				const uid = Math.max(0, ...folder.messages.map((each) => each.uid)) + 1;
				folder.messages.push({
					uid,
					raw: String(message),
					flags: flags.map(String),
					internalDate: "17-Dec-2026 10:00:00 +0000",
				});
				send(
					capabilities.includes("UIDPLUS")
						? `${tag} OK [APPENDUID ${folder.uidValidity} ${uid}] done\r\n`
						: `${tag} OK done\r\n`,
				);
				return;
			}
			case "LOGOUT":
				send(`* BYE bye\r\n${tag} OK done\r\n`);
				close();
				return;
			default:
				send(`${tag} BAD unknown command\r\n`);
		}
	};

	const authenticate = (tag: string, response: string) => {
		const [, user, pass] = atob(response).split("\0");
		signedIn(tag, user ?? "", pass ?? "");
	};

	const signedIn = (tag: string, user: string, pass: string) => {
		const username = options.username ?? "alice@example.com";
		const password = options.password ?? "secret";
		if (user !== username || pass !== password) {
			send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
			return;
		}
		capabilities = options.capabilitiesAfterLogin ?? capabilities;
		send(`${tag} OK signed in\r\n`);
	};

	const uidCommand = (tag: string, name: string, args: Token[]) => {
		if (selected === null) {
			send(`${tag} BAD no folder selected\r\n`);
			return;
		}
		if (name === "SEARCH") {
			let keys = args;
			if (String(keys[0]).toUpperCase() === "CHARSET") {
				keys = keys.slice(2);
			}
			const matcher = matchAll(keys);
			const uids = selected.messages.filter(matcher).map((each) => each.uid);
			send(
				`* SEARCH${uids.map((uid) => ` ${uid}`).join("")}\r\n${tag} OK done\r\n`,
			);
			return;
		}
		if (name === "FETCH") {
			const wanted = uidsOf(String(args[0]));
			const items = String(args[1] ?? "");
			const headerOnly = /BODY\.PEEK\[HEADER\]/i.test(
				Array.isArray(args[1]) ? args[1].join(" ") : items,
			);
			for (const [index, message] of selected.messages.entries()) {
				if (!wanted(message.uid)) {
					continue;
				}
				const raw = bytesOf(message.raw);
				const body = headerOnly ? raw.slice(0, headerEnd(raw)) : raw;
				send(
					`* ${index + 1} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")}) INTERNALDATE "${message.internalDate}" BODY[${headerOnly ? "HEADER" : ""}] {${body.length}}\r\n`,
				);
				send(body);
				send(")\r\n");
			}
			send(`${tag} OK done\r\n`);
			return;
		}
		send(`${tag} BAD unknown UID command\r\n`);
	};

	const writable = new WritableStream<Uint8Array>({
		write(chunk) {
			const joined = new Uint8Array(buffer.length + chunk.length);
			joined.set(buffer);
			joined.set(chunk, buffer.length);
			buffer = joined;
			for (;;) {
				if (literal !== null) {
					if (buffer.length < literal) {
						return;
					}
					parts.push(buffer.slice(0, literal));
					buffer = buffer.slice(literal);
					literal = null;
					continue;
				}
				const end = buffer.indexOf(0x0a);
				if (end < 0) {
					return;
				}
				const line = decoder.decode(buffer.slice(0, end)).replace(/\r$/, "");
				buffer = buffer.slice(end + 1);
				const announced = /\{(\d+)(\+?)\}$/.exec(line);
				parts.push(line);
				if (announced !== null) {
					literal = Number(announced[1]);
					if (announced[2] === "") {
						send("+ go ahead\r\n");
					}
					continue;
				}
				const command = parts;
				parts = [];
				handle(command);
			}
		},
	});

	if (!options.silent) {
		send("* OK fake IMAP ready\r\n");
	}
	return {
		readable,
		writable,
		opened: Promise.resolve(),
		close: async () => close(),
	};
}

function tokenize(parts: (string | Uint8Array)[]): Token[] {
	const stack: Token[][] = [[]];
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index];
		if (typeof part !== "string") {
			continue;
		}
		let at = 0;
		while (at < part.length) {
			const char = part[at];
			const top = stack[stack.length - 1];
			if (char === " ") {
				at += 1;
			} else if (char === "(") {
				const list: Token[] = [];
				top.push(list);
				stack.push(list);
				at += 1;
			} else if (char === ")") {
				stack.pop();
				at += 1;
			} else if (char === '"') {
				let value = "";
				at += 1;
				while (part[at] !== '"') {
					if (part[at] === "\\") {
						at += 1;
					}
					value += part[at];
					at += 1;
				}
				at += 1;
				top.push(value);
			} else if (char === "{" && /^\{\d+\+?\}$/.test(part.slice(at))) {
				const bytes = parts[index + 1];
				top.push(bytes instanceof Uint8Array ? decoder.decode(bytes) : "");
				at = part.length;
			} else {
				const match = /^(?:[^\s()[]|\[[^\]]*\])+/.exec(part.slice(at));
				const atom = match?.[0] ?? part[at];
				top.push(atom);
				at += atom.length;
			}
		}
	}
	return stack[0];
}

function matchAll(keys: Token[]): (message: FakeMessage) => boolean {
	const predicates: ((message: FakeMessage) => boolean)[] = [];
	let at = 0;
	while (at < keys.length) {
		const [predicate, next] = parseKey(keys, at);
		predicates.push(predicate);
		at = next;
	}
	return (message) => predicates.every((predicate) => predicate(message));
}

function parseKey(
	keys: Token[],
	at: number,
): [(message: FakeMessage) => boolean, number] {
	const key = keys[at];
	if (Array.isArray(key)) {
		return [matchAll(key), at + 1];
	}
	const name = key.toUpperCase();
	const text = (message: FakeMessage) => decoder.decode(bytesOf(message.raw));
	const flagged = (message: FakeMessage, flag: string) =>
		message.flags.some((each) => each.toLowerCase() === flag);
	const contains = (haystack: string, needle: Token) =>
		haystack.toLowerCase().includes(String(needle).toLowerCase());
	switch (name) {
		case "ALL":
			return [() => true, at + 1];
		case "DELETED":
		case "UNDELETED":
			return [
				(message) => flagged(message, "\\deleted") === (name === "DELETED"),
				at + 1,
			];
		case "DRAFT":
		case "UNDRAFT":
			return [
				(message) => flagged(message, "\\draft") === (name === "DRAFT"),
				at + 1,
			];
		case "SINCE": {
			const since = internalDate(`${keys[at + 1]} 00:00:00 +0000`) ?? 0;
			return [
				(message) => (internalDate(message.internalDate) ?? 0) >= since,
				at + 2,
			];
		}
		case "FROM":
		case "TO":
		case "CC":
		case "SUBJECT":
			return [
				(message) => contains(headerOf(text(message), name), keys[at + 1]),
				at + 2,
			];
		case "TEXT":
			return [(message) => contains(text(message), keys[at + 1]), at + 2];
		case "HEADER":
			return [
				(message) =>
					contains(headerOf(text(message), String(keys[at + 1])), keys[at + 2]),
				at + 3,
			];
		case "NOT": {
			const [inner, next] = parseKey(keys, at + 1);
			return [(message) => !inner(message), next];
		}
		case "OR": {
			const [left, middle] = parseKey(keys, at + 1);
			const [right, next] = parseKey(keys, middle);
			return [(message) => left(message) || right(message), next];
		}
		default:
			throw new Error(`the fake server cannot search ${name}`);
	}
}

function headerOf(raw: string, name: string): string {
	const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
	return head
		.split(/\r?\n/)
		.filter((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
		.map((line) => line.slice(name.length + 1).trim())
		.join("\n");
}

function uidsOf(set: string): (uid: number) => boolean {
	const ranges = set.split(",").map((range) => {
		const [start, end] = range.split(":").map(Number);
		return [start, end ?? start] as const;
	});
	return (uid) => ranges.some(([start, end]) => uid >= start && uid <= end);
}

function bytesOf(raw: string | Uint8Array): Uint8Array {
	return typeof raw === "string" ? encoder.encode(raw) : raw;
}

function headerEnd(raw: Uint8Array): number {
	const blank = [0x0d, 0x0a, 0x0d, 0x0a];
	for (let at = 0; at + blank.length <= raw.length; at += 1) {
		if (blank.every((byte, index) => raw[at + index] === byte)) {
			return at + blank.length;
		}
	}
	return raw.length;
}
