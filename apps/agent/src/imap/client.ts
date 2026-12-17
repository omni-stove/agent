/**
 * An IMAP4rev1 (RFC 3501) client over one TLS connection, as far as the mail replies read and write a mailbox:
 * CAPABILITY, sign-in (AUTHENTICATE PLAIN, else LOGIN), LIST, EXAMINE, UID SEARCH, UID FETCH and APPEND. Literals are
 * read and written, and folder names are decoded from and encoded to modified UTF-7.
 *
 * Each use opens one connection ({@link withImapSession}), signs in, does its work and logs out, under one deadline.
 * Failures are {@link ImapError}s, whose messages name no mail, so that they can be logged.
 */

import { systemFolderOf } from "../mail-replies/criteria";

/** The socket {@link ImapConnect} returns: the part of `cloudflare:sockets`' `Socket` the client uses. */
export interface ImapSocket {
	readonly readable: ReadableStream<Uint8Array>;
	readonly writable: WritableStream<Uint8Array>;
	/** Resolves once the connection (and its TLS handshake) is made, rejects when it cannot be. */
	readonly opened: Promise<unknown>;
	close(): Promise<void>;
}

/** Opens a TLS connection, as `connect` of `cloudflare:sockets` does; tests pass a fake server. */
export type ImapConnect = (
	address: { hostname: string; port: number },
	options: { secureTransport: "on"; allowHalfOpen: boolean },
) => ImapSocket;

/** Where and as whom a session signs in. */
export interface ImapLogin {
	host: string;
	port: number;
	username: string;
	password: string;
}

/**
 * Why an IMAP session failed.
 *
 * - `unauthorized`: the server refused the user name or password.
 * - `unreachable`: the server could not be connected to, closed the connection, or did not answer in time.
 * - `failed`: the server answered a command `NO` or `BAD`, or something that cannot be read.
 */
export type ImapFailure = "unauthorized" | "unreachable" | "failed";

/** Raised by the client; `kind` says why. Its message names the command, never the mail or the password. */
export class ImapError extends Error {
	readonly kind: ImapFailure;
	/** Whether the session ran out of its time; then `kind` is `unreachable`. */
	readonly timedOut: boolean;

	constructor(
		kind: ImapFailure,
		message: string,
		options?: ErrorOptions & { timedOut?: boolean },
	) {
		super(message, options);
		this.name = "ImapError";
		this.kind = kind;
		this.timedOut = options?.timedOut ?? false;
	}
}

/** How long one session may take, connection to logout, when no `timeoutMs` is given. */
export const DEFAULT_IMAP_TIMEOUT_MS = 30_000;

/** The largest response (a line and its literals) read, so that a huge message cannot exhaust the Worker's memory. */
export const MAX_IMAP_RESPONSE_BYTES = 32 * 1024 * 1024;

// A response line without its literals; a SEARCH of a large folder is the longest the client asks for.
const MAX_LINE_BYTES = 4 * 1024 * 1024;

// An astring longer than this is written as a literal, which has no escaping to get wrong.
const MAX_QUOTED_LENGTH = 1000;

// LOGOUT is a courtesy; a server slow to answer it does not hold the result back for long.
const LOGOUT_WAIT_MS = 2000;

/** A value of a response: an atom or a quoted string, a literal's bytes, `NIL` (`null`), or a parenthesized list. */
export type ImapValue = string | Uint8Array | null | ImapValue[];

/** One response of the server, its literals read. */
export interface ImapResponse {
	/** `*` for untagged data, `+` for a continuation request, else the tag of the command it ends. */
	tag: string;
	/** For a status response; `null` for data. */
	status: "OK" | "NO" | "BAD" | "BYE" | "PREAUTH" | null;
	/** The response code of a status response, without its brackets (`UIDVALIDITY 3857529045`); `null` for none. */
	code: string | null;
	/** The human-readable text of a status response or a continuation request. */
	text: string;
	/** The number before the name of `* 3 EXISTS` or `* 3 FETCH (…)`; `null` for none. */
	number: number | null;
	/** The name of an untagged response, in uppercase (`CAPABILITY`, `LIST`, `SEARCH`, `FETCH`, `OK`…). */
	name: string;
	/** The values after the name of an untagged data response. */
	values: ImapValue[];
}

/** An argument of a command: raw text written as it is, a literal, or the line answering a continuation request. */
export type ImapArg = string | { literal: Uint8Array } | { line: string };

/** The role of a folder, by its special-use flag (RFC 6154) or, failing that, by its usual names. */
export type ImapFolderRole = "drafts" | "sent" | "junk" | "trash";

/** A folder listed by {@link ImapSession.list}. */
export interface ImapFolder {
	/** Its name as the server writes it (modified UTF-7), which commands take. */
	path: string;
	/** Its name as the person sees it, decoded from modified UTF-7. */
	name: string;
	/** The separator of its levels, `null` for a flat server. */
	delimiter: string | null;
	/** Its attributes, as written (`\HasNoChildren`, `\Drafts`…). */
	flags: string[];
}

/** What {@link ImapSession.examine} found of a folder. */
export interface ImapFolderStatus {
	uidValidity: number;
	exists: number;
}

/**
 * A search key of {@link ImapSession.search}. A text is matched as a substring, as IMAP does; `since` is a time in Unix
 * epoch milliseconds, of which only its UTC date is searched; `or` matches any of its keys, `and` all.
 */
export type ImapSearchKey =
	| { kind: "header"; field: string; value: string }
	| { kind: "from" | "to" | "cc" | "subject" | "text"; value: string }
	| { kind: "since"; at: number }
	| { kind: "deleted" | "draft"; set: boolean }
	| { kind: "or" | "and"; keys: ImapSearchKey[] };

/** A message read by {@link ImapSession.fetch}. */
export interface ImapFetchedMessage {
	uid: number;
	flags: string[];
	/** When the server received it (`INTERNALDATE`), in Unix epoch milliseconds. */
	receivedAt: number;
	/** The whole message, or its header alone, as the server keeps it. */
	raw: Uint8Array;
}

/** Where {@link ImapSession.append} put a message (UIDPLUS's `APPENDUID`); `null` from a server without it. */
export type ImapAppended = { uidValidity: number; uid: number } | null;

/**
 * Connects to `login.host` over TLS, signs in, runs `work` with the session, and logs out; the connection is closed
 * whatever happens. The whole of it has `timeoutMs`, after which the connection is closed and an `unreachable`
 * {@link ImapError} with `timedOut` is thrown.
 *
 * @param options `timeoutMs` defaults to {@link DEFAULT_IMAP_TIMEOUT_MS}.
 * @throws {ImapError} When the server cannot be reached, refuses the sign-in, or fails a command.
 */
export async function withImapSession<T>(
	connect: ImapConnect,
	login: ImapLogin,
	work: (session: ImapSession) => Promise<T>,
	options: { timeoutMs?: number } = {},
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_IMAP_TIMEOUT_MS;
	let socket: ImapSocket;
	try {
		socket = connect(
			{ hostname: login.host, port: login.port },
			{ secureTransport: "on", allowHalfOpen: false },
		);
	} catch (error) {
		throw new ImapError("unreachable", "the IMAP server cannot be connected", {
			cause: error,
		});
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(
				new ImapError(
					"unreachable",
					`the IMAP server did not answer within ${timeoutMs} ms`,
					{ timedOut: true },
				),
			);
		}, timeoutMs);
	});
	// Rejected while nothing waits on it, between two reads.
	deadline.catch(() => {});
	const connection = new Connection(socket, deadline);
	try {
		try {
			await Promise.race([socket.opened, deadline]);
		} catch (error) {
			if (error instanceof ImapError) {
				throw error;
			}
			throw new ImapError(
				"unreachable",
				"the IMAP server cannot be connected",
				{
					cause: error,
				},
			);
		}
		const session = await ImapSession.open(connection, login);
		const result = await work(session);
		await session.logout();
		return result;
	} finally {
		clearTimeout(timer);
		await connection.close();
	}
}

/** A signed-in session of {@link withImapSession}. */
export class ImapSession {
	readonly #connection: Connection;
	#capabilities: Set<string>;
	#folders: ImapFolder[] | null = null;

	private constructor(connection: Connection, capabilities: Set<string>) {
		this.#connection = connection;
		this.#capabilities = capabilities;
	}

	/** Reads the greeting, signs in, and returns the session with the capabilities after sign-in. */
	static async open(
		connection: Connection,
		login: ImapLogin,
	): Promise<ImapSession> {
		const greeting = await connection.read();
		if (greeting.tag !== "*" || greeting.status === "BYE") {
			throw new ImapError("unreachable", "the IMAP server refused the session");
		}
		if (greeting.status !== "OK" && greeting.status !== "PREAUTH") {
			throw new ImapError("failed", "the IMAP server sent no greeting");
		}
		const session = new ImapSession(
			connection,
			capabilitiesOf(greeting.code) ?? new Set(),
		);
		if (capabilitiesOf(greeting.code) === null) {
			await session.#refreshCapabilities();
		}
		if (greeting.status !== "PREAUTH") {
			await session.#signIn(login);
		}
		return session;
	}

	/** The capabilities the server announced after sign-in, in uppercase. */
	get capabilities(): ReadonlySet<string> {
		return this.#capabilities;
	}

	/** Lists every folder (`LIST "" "*"`), once per session. */
	async list(): Promise<ImapFolder[]> {
		if (this.#folders !== null) {
			return this.#folders;
		}
		const { untagged } = await this.#run("LIST", ["LIST", '""', '"*"']);
		const folders: ImapFolder[] = [];
		for (const response of untagged) {
			if (response.name !== "LIST") {
				continue;
			}
			const [flags, delimiter, path] = response.values;
			const raw = valueText(path);
			if (raw === null) {
				continue;
			}
			folders.push({
				path: raw,
				name: decodeFolderName(raw),
				delimiter: valueText(delimiter),
				flags: Array.isArray(flags)
					? flags.map(valueText).filter((flag) => flag !== null)
					: [],
			});
		}
		this.#folders = folders;
		return folders;
	}

	/**
	 * Returns the folder of `role`: the selectable one with its special-use flag (`\Drafts`, `\Sent`, `\Junk`, `\Trash`),
	 * else the first whose name is a usual name of it (`Drafts`, `INBOX.Sent`, `[Gmail]/Spam`, `迷惑メール`…); `null`
	 * when there is none.
	 */
	async folderOf(role: ImapFolderRole): Promise<ImapFolder | null> {
		const folders = (await this.list()).filter(selectable);
		const flag = `\\${role}`;
		const flagged = folders.find((folder) =>
			folder.flags.some((each) => each.toLowerCase() === flag),
		);
		if (flagged !== undefined) {
			return flagged;
		}
		const wanted = role === "junk" ? "spam" : role;
		return (
			folders.find(
				(folder) =>
					systemFolderOf(leafName(folder)) === wanted ||
					systemFolderOf(folder.name) === wanted,
			) ?? null
		);
	}

	/** Opens `path` read-only (`EXAMINE`) and returns its `UIDVALIDITY` and message count. */
	async examine(path: string): Promise<ImapFolderStatus> {
		const { untagged } = await this.#run("EXAMINE", ["EXAMINE", astring(path)]);
		let uidValidity: number | null = null;
		let exists = 0;
		for (const response of untagged) {
			const validity = /^UIDVALIDITY (\d+)/i.exec(response.code ?? "");
			if (validity !== null) {
				uidValidity = Number(validity[1]);
			}
			if (response.name === "EXISTS" && response.number !== null) {
				exists = response.number;
			}
		}
		if (uidValidity === null) {
			throw new ImapError("failed", "EXAMINE answered no UIDVALIDITY");
		}
		return { uidValidity, exists };
	}

	/**
	 * Returns the UIDs, ascending, of the messages of the open folder matching all of `keys` (`UID SEARCH`); with no
	 * key, all of them. Non-ASCII text is searched as UTF-8 (`CHARSET UTF-8`).
	 */
	async search(keys: readonly ImapSearchKey[]): Promise<number[]> {
		const args = keys.flatMap(searchArgs);
		if (args.length === 0) {
			args.push("ALL");
		}
		const utf8 = keys.some(hasNonAscii);
		const { untagged } = await this.#run("UID SEARCH", [
			"UID SEARCH",
			...(utf8 ? ["CHARSET UTF-8"] : []),
			...args,
		]);
		const uids = new Set<number>();
		for (const response of untagged) {
			if (response.name !== "SEARCH") {
				continue;
			}
			for (const value of response.values) {
				const uid = Number(valueText(value));
				if (Number.isInteger(uid) && uid > 0) {
					uids.add(uid);
				}
			}
		}
		return [...uids].sort((a, b) => a - b);
	}

	/**
	 * Reads the messages `uids` of the open folder (`UID FETCH` of `BODY.PEEK[]`, or `BODY.PEEK[HEADER]` with `header`,
	 * which leaves them unread), in the server's order; a UID that is gone is left out.
	 */
	async fetch(
		uids: readonly number[],
		options: { header?: boolean } = {},
	): Promise<ImapFetchedMessage[]> {
		if (uids.length === 0) {
			return [];
		}
		const section = options.header ? "HEADER" : "";
		const { untagged } = await this.#run("UID FETCH", [
			"UID FETCH",
			uidSet(uids),
			`(UID FLAGS INTERNALDATE BODY.PEEK[${section}])`,
		]);
		// A server may split one message's items across several FETCH responses.
		const items = new Map<number, Map<string, ImapValue>>();
		for (const response of untagged) {
			if (response.name !== "FETCH" || response.number === null) {
				continue;
			}
			const list = response.values[0];
			if (!Array.isArray(list)) {
				continue;
			}
			const merged = items.get(response.number) ?? new Map();
			for (let index = 0; index + 1 < list.length; index += 2) {
				const key = valueText(list[index]);
				if (key !== null) {
					merged.set(key.toUpperCase().replace(/<\d+>$/, ""), list[index + 1]);
				}
			}
			items.set(response.number, merged);
		}
		const wanted = new Set(uids);
		const messages: ImapFetchedMessage[] = [];
		for (const item of items.values()) {
			const uid = Number(valueText(item.get("UID") ?? null));
			const body = item.get(`BODY[${section}]`);
			if (!wanted.has(uid) || body === undefined) {
				continue;
			}
			const date = valueText(item.get("INTERNALDATE") ?? null);
			const receivedAt = date === null ? null : internalDate(date);
			if (receivedAt === null) {
				throw new ImapError(
					"failed",
					"FETCH answered no readable INTERNALDATE",
				);
			}
			const flags = item.get("FLAGS");
			messages.push({
				uid,
				flags: Array.isArray(flags)
					? flags.map(valueText).filter((flag) => flag !== null)
					: [],
				receivedAt,
				raw:
					body instanceof Uint8Array
						? body
						: new TextEncoder().encode(typeof body === "string" ? body : ""),
			});
		}
		return messages;
	}

	/** Puts `message` in the folder `path` with `flags` (`APPEND`), and returns where the server put it. */
	async append(
		path: string,
		message: Uint8Array,
		flags: readonly string[],
	): Promise<ImapAppended> {
		const { tagged } = await this.#run("APPEND", [
			"APPEND",
			astring(path),
			`(${flags.join(" ")})`,
			{ literal: message },
		]);
		const appended = /^APPENDUID (\d+) (\d+)$/i.exec(tagged.code ?? "");
		return appended === null
			? null
			: { uidValidity: Number(appended[1]), uid: Number(appended[2]) };
	}

	/** Says goodbye (`LOGOUT`), briefly waiting for the server; the connection is closed by {@link withImapSession}. */
	async logout(): Promise<void> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				this.#connection.command(["LOGOUT"]),
				new Promise((resolve) => {
					timer = setTimeout(resolve, LOGOUT_WAIT_MS);
				}),
			]);
		} catch {
			// The work is done; a server that hangs up on LOGOUT has lost nothing.
		} finally {
			clearTimeout(timer);
		}
	}

	async #refreshCapabilities(): Promise<void> {
		const { untagged } = await this.#run("CAPABILITY", ["CAPABILITY"]);
		const found = untagged.find((response) => response.name === "CAPABILITY");
		this.#capabilities = new Set(
			(found?.values ?? [])
				.map(valueText)
				.filter((value) => value !== null)
				.map((value) => value.toUpperCase()),
		);
	}

	async #signIn(login: ImapLogin): Promise<void> {
		const plain = this.#capabilities.has("AUTH=PLAIN");
		if (!plain && this.#capabilities.has("LOGINDISABLED")) {
			throw new ImapError(
				"failed",
				"the IMAP server allows neither AUTHENTICATE PLAIN nor LOGIN",
			);
		}
		let result: CommandResult;
		if (plain) {
			const response = base64(
				new TextEncoder().encode(`\0${login.username}\0${login.password}`),
			);
			result = await this.#connection.command(
				this.#capabilities.has("SASL-IR")
					? ["AUTHENTICATE PLAIN", response]
					: ["AUTHENTICATE PLAIN", { line: response }],
			);
		} else {
			result = await this.#connection.command([
				"LOGIN",
				astring(login.username),
				astring(login.password),
			]);
		}
		const command = plain ? "AUTHENTICATE PLAIN" : "LOGIN";
		if (result.tagged.status === "NO") {
			throw /^UNAVAILABLE\b/i.test(result.tagged.code ?? "")
				? new ImapError("unreachable", `${command} answered UNAVAILABLE`)
				: new ImapError("unauthorized", `${command} was refused`);
		}
		if (result.tagged.status !== "OK") {
			throw new ImapError("failed", `${command} answered BAD`);
		}
		// Servers announce more (SPECIAL-USE, UIDPLUS) once signed in.
		const after = capabilitiesOf(result.tagged.code);
		if (after !== null) {
			this.#capabilities = after;
		} else {
			await this.#refreshCapabilities();
		}
	}

	/** Runs a command and returns its responses, throwing a `failed` {@link ImapError} unless it ended `OK`. */
	async #run(name: string, args: ImapArg[]): Promise<CommandResult> {
		const result = await this.#connection.command(args);
		if (result.tagged.status !== "OK") {
			const code = result.tagged.code?.split(" ")[0];
			throw new ImapError(
				"failed",
				`${name} answered ${result.tagged.status}${code ? ` [${code}]` : ""}`,
			);
		}
		return result;
	}
}

interface CommandResult {
	tagged: ImapResponse;
	untagged: ImapResponse[];
}

/** One connection's reads and writes: responses with their literals, and commands with theirs. */
class Connection {
	readonly #socket: ImapSocket;
	readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
	readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
	readonly #deadline: Promise<never>;
	#pending: Uint8Array = new Uint8Array(0);
	#tags = 0;

	constructor(socket: ImapSocket, deadline: Promise<never>) {
		this.#socket = socket;
		this.#reader = socket.readable.getReader();
		this.#writer = socket.writable.getWriter();
		this.#deadline = deadline;
	}

	/**
	 * Sends a command of `args` joined by spaces under a new tag, and returns its tagged response and the untagged ones
	 * before it. A literal is announced (`{n}`) and sent once the server asks for it; a `line` is sent as the answer to
	 * the server's continuation request. A command the server ends before a continuation returns that end.
	 */
	async command(args: readonly ImapArg[]): Promise<CommandResult> {
		this.#tags += 1;
		const tag = `A${this.#tags}`;
		const untagged: ImapResponse[] = [];
		let text = tag;
		let ended = false;
		// IMAP allows no space inside the parentheses of a list, and needs one after a literal before the next argument.
		const separated = (next: string) =>
			text.endsWith("(") || next.startsWith(")") ? next : ` ${next}`;
		for (const arg of args) {
			if (typeof arg === "string") {
				text += separated(arg);
				continue;
			}
			if ("literal" in arg) {
				await this.#write(`${text}${separated(`{${arg.literal.length}}`)}\r\n`);
			} else {
				await this.#write(`${text}\r\n`);
			}
			const went = await this.#continuation(tag, untagged);
			if (went !== null) {
				return { tagged: went, untagged };
			}
			if ("literal" in arg) {
				await this.#writeBytes(arg.literal);
				text = "";
			} else {
				await this.#write(`${arg.line}\r\n`);
				ended = true;
			}
		}
		if (!ended) {
			await this.#write(`${text}\r\n`);
		}
		for (;;) {
			const response = await this.read();
			if (response.tag === tag) {
				return { tagged: response, untagged };
			}
			if (response.tag === "*") {
				untagged.push(response);
			}
		}
	}

	/** Reads one response, its literals included. */
	async read(): Promise<ImapResponse> {
		const parts: (string | Uint8Array)[] = [];
		let total = 0;
		for (;;) {
			const line = await this.#readLine();
			total += line.length;
			const literal = /\{(\d+)\+?\}$/.exec(line);
			parts.push(line);
			if (literal === null) {
				break;
			}
			const size = Number(literal[1]);
			total += size;
			if (total > MAX_IMAP_RESPONSE_BYTES) {
				throw new ImapError(
					"failed",
					`the IMAP server answered more than ${MAX_IMAP_RESPONSE_BYTES} bytes at once`,
				);
			}
			parts.push(await this.#readBytes(size));
		}
		return parseResponse(parts);
	}

	/** Closes the connection, ignoring a connection already gone. */
	async close(): Promise<void> {
		await this.#reader.cancel().catch(() => {});
		await this.#socket.close().catch(() => {});
	}

	/**
	 * Reads until the server asks for the rest of the command (`+`), returning `null`, or ends it (`tag`), returning
	 * that end; untagged responses on the way are kept in `untagged`.
	 */
	async #continuation(
		tag: string,
		untagged: ImapResponse[],
	): Promise<ImapResponse | null> {
		for (;;) {
			const response = await this.read();
			if (response.tag === "+") {
				return null;
			}
			if (response.tag === tag) {
				return response;
			}
			if (response.tag === "*") {
				untagged.push(response);
			}
		}
	}

	async #write(text: string): Promise<void> {
		await this.#writeBytes(new TextEncoder().encode(text));
	}

	async #writeBytes(bytes: Uint8Array): Promise<void> {
		try {
			await Promise.race([this.#writer.write(bytes), this.#deadline]);
		} catch (error) {
			if (error instanceof ImapError) {
				throw error;
			}
			throw new ImapError("unreachable", "the IMAP connection was lost", {
				cause: error,
			});
		}
	}

	async #chunk(): Promise<Uint8Array> {
		let result: ReadableStreamReadResult<Uint8Array>;
		try {
			result = await Promise.race([this.#reader.read(), this.#deadline]);
		} catch (error) {
			if (error instanceof ImapError) {
				throw error;
			}
			throw new ImapError("unreachable", "the IMAP connection was lost", {
				cause: error,
			});
		}
		if (result.done) {
			throw new ImapError(
				"unreachable",
				"the IMAP server closed the connection",
			);
		}
		const value: unknown = result.value;
		return value instanceof Uint8Array
			? value
			: new Uint8Array(value as ArrayBuffer);
	}

	async #readLine(): Promise<string> {
		const pieces: Uint8Array[] = [];
		let length = 0;
		for (;;) {
			const end = this.#pending.indexOf(0x0a);
			if (end >= 0) {
				pieces.push(this.#pending.subarray(0, end));
				length += end;
				this.#pending = this.#pending.subarray(end + 1);
				break;
			}
			pieces.push(this.#pending);
			length += this.#pending.length;
			if (length > MAX_LINE_BYTES) {
				throw new ImapError(
					"failed",
					`the IMAP server answered a line longer than ${MAX_LINE_BYTES} bytes`,
				);
			}
			this.#pending = await this.#chunk();
		}
		let line = concat(pieces, length);
		if (line.at(-1) === 0x0d) {
			line = line.subarray(0, -1);
		}
		return new TextDecoder().decode(line);
	}

	async #readBytes(size: number): Promise<Uint8Array> {
		const bytes = new Uint8Array(size);
		let filled = Math.min(size, this.#pending.length);
		bytes.set(this.#pending.subarray(0, filled));
		this.#pending = this.#pending.subarray(filled);
		while (filled < size) {
			const chunk = await this.#chunk();
			const taken = Math.min(size - filled, chunk.length);
			bytes.set(chunk.subarray(0, taken), filled);
			filled += taken;
			this.#pending = chunk.subarray(taken);
		}
		return bytes;
	}
}

/**
 * Returns the IMAP form of `value` as an astring: a quoted string when it is short printable ASCII, else a literal of
 * its UTF-8.
 */
export function astring(value: string): ImapArg {
	if (value.length <= MAX_QUOTED_LENGTH && /^[\x20-\x7e]*$/.test(value)) {
		return `"${value.replace(/[\\"]/g, "\\$&")}"`;
	}
	return { literal: new TextEncoder().encode(value) };
}

/**
 * Decodes the modified UTF-7 of an IMAP folder name (RFC 3501 §5.1.3): `&-` is `&`, and `&…-` is base64 (with `,`
 * for `/`) of UTF-16. A malformed run is left as it is.
 */
export function decodeFolderName(name: string): string {
	return name.replace(/&([^-]*)-/g, (run, encoded: string) => {
		if (encoded === "") {
			return "&";
		}
		try {
			const padded = Math.ceil(encoded.length / 4) * 4;
			const binary = atob(encoded.replaceAll(",", "/").padEnd(padded, "="));
			let text = "";
			for (let index = 0; index + 1 < binary.length; index += 2) {
				text += String.fromCharCode(
					(binary.charCodeAt(index) << 8) | binary.charCodeAt(index + 1),
				);
			}
			return text;
		} catch {
			return run;
		}
	});
}

/** Encodes a folder name in modified UTF-7, the inverse of {@link decodeFolderName}. */
export function encodeFolderName(name: string): string {
	let encoded = "";
	let run = "";
	const flush = () => {
		if (run === "") {
			return;
		}
		let binary = "";
		for (let index = 0; index < run.length; index += 1) {
			const unit = run.charCodeAt(index);
			binary += String.fromCharCode(unit >> 8, unit & 0xff);
		}
		encoded += `&${btoa(binary).replace(/=+$/, "").replaceAll("/", ",")}-`;
		run = "";
	};
	for (const char of name) {
		const code = char.charCodeAt(0);
		if (char.length === 1 && code >= 0x20 && code <= 0x7e) {
			flush();
			encoded += char === "&" ? "&-" : char;
		} else {
			run += char;
		}
	}
	flush();
	return encoded;
}

/** Returns the IMAP date (`1-Feb-1994`) of the UTC day of `at` (Unix epoch ms), as SEARCH takes it. */
export function imapDate(at: number): string {
	const date = new Date(at);
	return `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

/** Returns the time of an `INTERNALDATE` (`17-Jul-1996 02:44:25 -0700`) in Unix epoch milliseconds, `null` if unreadable. */
export function internalDate(value: string): number | null {
	const match =
		/^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(
			value,
		);
	if (match === null) {
		return null;
	}
	const month = MONTHS.findIndex(
		(name) => name.toLowerCase() === match[2].toLowerCase(),
	);
	if (month < 0) {
		return null;
	}
	const utc = Date.UTC(
		Number(match[3]),
		month,
		Number(match[1]),
		Number(match[4]),
		Number(match[5]),
		Number(match[6]),
	);
	const offset =
		(Number(match[8]) * 60 + Number(match[9])) * (match[7] === "-" ? -1 : 1);
	return utc - offset * 60_000;
}

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** Returns the text of an atom, a quoted string or a literal; `null` for NIL or a list. */
export function valueText(value: ImapValue | undefined): string | null {
	if (typeof value === "string") {
		return value;
	}
	if (value instanceof Uint8Array) {
		return new TextDecoder().decode(value);
	}
	return null;
}

function selectable(folder: ImapFolder): boolean {
	return !folder.flags.some((flag) =>
		["\\noselect", "\\nonexistent"].includes(flag.toLowerCase()),
	);
}

/** Returns the last level of the folder's name (`Sent Items` of `INBOX.Sent Items`). */
export function leafName(folder: ImapFolder): string {
	return folder.delimiter === null || folder.delimiter === ""
		? folder.name
		: (folder.name.split(folder.delimiter).at(-1) ?? folder.name);
}

function capabilitiesOf(code: string | null): Set<string> | null {
	const match = /^CAPABILITY (.*)$/i.exec(code ?? "");
	if (match === null) {
		return null;
	}
	const names = match[1].trim().split(/\s+/);
	return new Set(names.map((each) => each.toUpperCase()));
}

function searchArgs(key: ImapSearchKey): ImapArg[] {
	switch (key.kind) {
		case "header":
			return [`HEADER ${key.field}`, astring(key.value)];
		case "from":
		case "to":
		case "cc":
		case "subject":
		case "text":
			return [key.kind.toUpperCase(), astring(key.value)];
		case "since":
			return [`SINCE ${imapDate(key.at)}`];
		case "deleted":
			return [key.set ? "DELETED" : "UNDELETED"];
		case "draft":
			return [key.set ? "DRAFT" : "UNDRAFT"];
		case "and": {
			if (key.keys.length === 0) {
				return ["ALL"];
			}
			const inner = key.keys.flatMap(searchArgs);
			return key.keys.length === 1 ? inner : ["(", ...inner, ")"];
		}
		case "or": {
			if (key.keys.length === 0) {
				throw new RangeError("an OR of no search keys matches nothing");
			}
			const [first, ...rest] = key.keys;
			if (rest.length === 0) {
				return searchArgs(first);
			}
			return [
				"OR",
				...group(searchArgs(first)),
				...group(searchArgs({ kind: "or", keys: rest })),
			];
		}
	}
}

/** Wraps the arguments of one search key in parentheses, so that `OR` takes it whole. */
function group(args: ImapArg[]): ImapArg[] {
	if (args.length <= 1) {
		return args;
	}
	return ["(", ...args, ")"];
}

function hasNonAscii(key: ImapSearchKey): boolean {
	switch (key.kind) {
		case "header":
		case "from":
		case "to":
		case "cc":
		case "subject":
		case "text":
			return !/^[\x20-\x7e]*$/.test(key.value);
		case "and":
		case "or":
			return key.keys.some(hasNonAscii);
		default:
			return false;
	}
}

/** Returns the UID set of `uids` (`1:3,7`), runs of consecutive UIDs joined. */
export function uidSet(uids: readonly number[]): string {
	const sorted = [...new Set(uids)].sort((a, b) => a - b);
	const runs: string[] = [];
	let start = sorted[0];
	let previous = start;
	for (const uid of [...sorted.slice(1), Number.NaN]) {
		if (uid === previous + 1) {
			previous = uid;
			continue;
		}
		runs.push(start === previous ? `${start}` : `${start}:${previous}`);
		start = uid;
		previous = uid;
	}
	return runs.join(",");
}

type StatusName = NonNullable<ImapResponse["status"]>;

/** The error of a response that cannot be read; `what` names what was found (`an unclosed list`). */
function unreadable(what: string): ImapError {
	return new ImapError("failed", `the IMAP server answered ${what}`);
}

function parseResponse(parts: (string | Uint8Array)[]): ImapResponse {
	const first = typeof parts[0] === "string" ? parts[0] : "";
	if (first.startsWith("+")) {
		return {
			tag: "+",
			status: null,
			code: null,
			text: first.slice(1).trim(),
			number: null,
			name: "",
			values: [],
		};
	}
	const space = first.indexOf(" ");
	const tag = space < 0 ? first : first.slice(0, space);
	const rest = space < 0 ? "" : first.slice(space + 1);
	const status =
		/^(OK|NO|BAD|BYE|PREAUTH)(?:\s+\[([^\]]*)\])?(?:\s+(.*))?$/i.exec(rest);
	if (status !== null && parts.length === 1) {
		const name = status[1].toUpperCase() as StatusName;
		return {
			tag,
			status: name,
			code: status[2] ?? null,
			text: status[3] ?? "",
			number: null,
			name,
			values: [],
		};
	}
	if (tag !== "*") {
		throw unreadable("an unreadable line");
	}
	const values = new Tokenizer([rest, ...parts.slice(1)]).all();
	let number: number | null = null;
	if (typeof values[0] === "string" && /^\d+$/.test(values[0])) {
		number = Number(values.shift());
	}
	const name = valueText(values.shift())?.toUpperCase() ?? "";
	return {
		tag,
		status: null,
		code: null,
		text: "",
		number,
		name,
		values,
	};
}

/** Reads the values of a response's line and literals. */
class Tokenizer {
	readonly #parts: (string | Uint8Array)[];
	#part = 0;
	#at = 0;

	constructor(parts: (string | Uint8Array)[]) {
		this.#parts = parts;
	}

	all(): ImapValue[] {
		const values: ImapValue[] = [];
		for (;;) {
			this.#skipSpaces();
			if (this.#peek() === null) {
				return values;
			}
			if (this.#peek() === ")") {
				throw unreadable("an unbalanced list");
			}
			values.push(this.#value());
		}
	}

	#text(): string {
		const part = this.#parts[this.#part];
		return typeof part === "string" ? part : "";
	}

	#peek(): string | null {
		const text = this.#text();
		return this.#at < text.length ? text[this.#at] : null;
	}

	#skipSpaces(): void {
		while (this.#peek() === " ") {
			this.#at += 1;
		}
	}

	#value(): ImapValue {
		const char = this.#peek();
		if (char === "(") {
			this.#at += 1;
			const list: ImapValue[] = [];
			for (;;) {
				this.#skipSpaces();
				const next = this.#peek();
				if (next === null) {
					throw unreadable("an unclosed list");
				}
				if (next === ")") {
					this.#at += 1;
					return list;
				}
				list.push(this.#value());
			}
		}
		if (char === '"') {
			return this.#quoted();
		}
		if (char === "{") {
			return this.#literal();
		}
		const atom = this.#atom();
		return atom.toUpperCase() === "NIL" ? null : atom;
	}

	#quoted(): string {
		const text = this.#text();
		let value = "";
		let index = this.#at + 1;
		while (index < text.length) {
			const char = text[index];
			if (char === "\\" && index + 1 < text.length) {
				value += text[index + 1];
				index += 2;
				continue;
			}
			if (char === '"') {
				this.#at = index + 1;
				return value;
			}
			value += char;
			index += 1;
		}
		throw unreadable("an unclosed string");
	}

	#literal(): Uint8Array {
		const text = this.#text();
		if (!/^\{\d+\+?\}$/.test(text.slice(this.#at))) {
			throw unreadable("a malformed literal");
		}
		const literal = this.#parts[this.#part + 1];
		if (!(literal instanceof Uint8Array)) {
			throw unreadable("a literal without its bytes");
		}
		this.#part += 2;
		this.#at = 0;
		return literal;
	}

	/** Reads an atom; a `[` takes everything to its `]`, spaces and parentheses included (`BODY[HEADER.FIELDS (A)]`). */
	#atom(): string {
		const text = this.#text();
		const start = this.#at;
		let depth = 0;
		while (this.#at < text.length) {
			const char = text[this.#at];
			if (char === "[") {
				depth += 1;
			} else if (char === "]" && depth > 0) {
				depth -= 1;
			} else if (depth === 0 && " ()".includes(char)) {
				break;
			}
			this.#at += 1;
		}
		if (this.#at === start) {
			throw unreadable("an unreadable value");
		}
		return text.slice(start, this.#at);
	}
}

function concat(pieces: readonly Uint8Array[], length: number): Uint8Array {
	if (pieces.length === 1) {
		return pieces[0];
	}
	const bytes = new Uint8Array(length);
	let at = 0;
	for (const piece of pieces) {
		bytes.set(piece, at);
		at += piece.length;
	}
	return bytes;
}

function base64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}
