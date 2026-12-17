import PostalMime from "postal-mime";
import { MAX_FOUND_MESSAGES } from "../google/gmail-drafts";
import { systemFolderOf } from "../mail-replies/criteria";
import { MailboxError } from "../mail-replies/errors";
import {
	AGENT_REPLY_HEADER,
	bareAddress,
	type MailHeader,
	messageBodyText,
	replyHeaders,
	replyMime,
	splitAddresses,
} from "../mail-replies/text";
import type {
	FoundMailMessage,
	FoundMailMessages,
	Mailbox,
	MailCriteria,
	MailMessage,
	MailSearch,
	MailSearchResult,
	MailThread,
	SavedMailDraft,
} from "../mail-replies/types";
import type { ChatUser } from "../types";
import {
	encodeFolderName,
	type ImapAppended,
	type ImapConnect,
	ImapError,
	type ImapFetchedMessage,
	type ImapFolder,
	type ImapLogin,
	type ImapSearchKey,
	type ImapSession,
	leafName,
	withImapSession,
} from "./client";

/** A mailbox a person registered: where and as whom to sign in, and the folder to save drafts in. */
export interface ImapAccount extends ImapLogin {
	/** The folder drafts are saved in, by its name; `null` to find it by its special-use flag or its usual names. */
	draftsFolder: string | null;
}

/** Returns the IMAP account `user` registered, its password decrypted, or `null` when they have none. */
export type ImapAccounts = (user: ChatUser) => Promise<ImapAccount | null>;

/** The most messages of each of the inbox and the sent folder {@link ImapMailbox.readThread} reads, the newest. */
export const MAX_THREAD_MESSAGES = 50;

/** How many messages {@link ImapMailbox.newMessages} returns at most. */
export const MAX_NEW_MESSAGES = 20;

// The headers of this many messages are read at once while looking for new mail.
const FETCH_BATCH = 20;

// Bounds the reads of one call, as a session has one deadline; what is left is reported as `more`.
const MAX_FETCH_BATCHES = 10;

// The drafts the agent read back to find its own, newest first.
const MAX_DRAFTS_CHECKED = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

const INBOX: ImapFolder = {
	path: "INBOX",
	name: "INBOX",
	delimiter: null,
	flags: [],
};

/** Where a message is: by its `Message-ID`, or, for one without, by its place in a folder. */
export type ImapMessageRef =
	| { kind: "header"; messageId: string }
	| { kind: "uid"; folder: string; uidValidity: number; uid: number };

/** One message read and parsed, with what is needed of it. */
interface ParsedMessage {
	/** The id {@link imapMessageId} gives it. */
	id: string;
	threadId: string;
	/** Its `Message-ID` (`<…>`), `null` when it has none. */
	messageId: string | null;
	/** The ids of its `References`, oldest first. */
	references: string[];
	inReplyTo: string | null;
	uid: number;
	flags: string[];
	receivedAt: number;
	from: string;
	replyTo: string;
	to: string;
	cc: string;
	subject: string;
	source: { text: string; html: boolean } | null;
	/** The value of {@link AGENT_REPLY_HEADER}, `null` when it has none. */
	agentReplyTo: string | null;
}

/** An address of postal-mime's answer, as far as it is read here. */
interface ParsedAddress {
	name?: string;
	address?: string;
	group?: ParsedAddress[];
}

/** postal-mime's answer, as far as it is read here. */
interface ParsedEmail {
	headers?: { key: string; value: string }[];
	from?: ParsedAddress;
	replyTo?: ParsedAddress[];
	to?: ParsedAddress[];
	cc?: ParsedAddress[];
	subject?: string;
	messageId?: string;
	inReplyTo?: string;
	references?: string;
	text?: string;
	html?: string;
}

/**
 * The mailbox a person registered over IMAP, as the {@link Mailbox} the replies read and write. Each call is one IMAP
 * session ({@link withImapSession}); nothing is sent, and the messages read are left unread.
 *
 * - Message ids are {@link imapMessageId}s: the `Message-ID` header, or for a message without one its folder,
 *   `UIDVALIDITY` and UID. A thread is named by the first id of `References`, else `In-Reply-To`, else the message's own.
 * - `readThread` gathers the thread from the inbox and the sent folder.
 * - `newMessages` and `find` search the inbox, or the folder of the criteria.
 * - `saveReplyDraft` appends the reply, flagged `\Draft`, to the drafts folder; `findReplyDraft` finds it again by
 *   {@link AGENT_REPLY_HEADER}. Its `url` is the draft's IMAP URL (RFC 5092), for IMAP mail has no web mail.
 * - `messageUrl` is always `null`.
 *
 * Failures are `MailboxError`s: `notLinked` without an account, `unauthorized` when the server refuses the sign-in,
 * `unreachable` when it cannot be reached or does not answer in time, `failed` when it answers `NO` or `BAD`.
 */
export class ImapMailbox implements Mailbox {
	readonly #accounts: ImapAccounts;
	readonly #connect: ImapConnect;
	readonly #timeoutMs: number | undefined;
	readonly #now: () => number;

	/**
	 * @param deps `accounts` gives each person's account; `connect` opens the TLS connection (`workersImapConnect` in
	 *   the Worker); `timeoutMs` bounds each session (the client's default when absent); `now` defaults to `Date.now`.
	 */
	constructor(deps: {
		accounts: ImapAccounts;
		connect: ImapConnect;
		timeoutMs?: number;
		now?: () => number;
	}) {
		this.#accounts = deps.accounts;
		this.#connect = deps.connect;
		this.#timeoutMs = deps.timeoutMs;
		this.#now = deps.now ?? Date.now;
	}

	async readThread(user: ChatUser, threadId: string): Promise<MailThread> {
		const ref = imapMessageRef(threadId);
		if (ref === null) {
			throw new MailboxError(
				"messageNotFound",
				"not an IMAP thread id of the agent's",
			);
		}
		return this.#session(user, async (session, account) => {
			const own = ownAddress(account);
			const sent = await session.folderOf("sent");
			const found: { message: ParsedMessage; inSent: boolean }[] = [];
			if (ref.kind === "uid") {
				const message = await locateByUid(session, ref);
				if (message !== null) {
					found.push({ message, inSent: sent?.path === ref.folder });
				}
			} else {
				const root = ref.messageId;
				const mentions = ["Message-ID", "References", "In-Reply-To"].map(
					(field): ImapSearchKey => ({ kind: "header", field, value: root }),
				);
				for (const folder of await headerFolders(session, sent)) {
					// The other folders are searched until the inbox or the sent folder holds the root message itself: a reply
					// of ours in the sent folder does not mean the earlier mails filtered into another folder are there.
					if (
						folder !== INBOX &&
						folder !== sent &&
						found.some(({ message }) => message.messageId === root)
					) {
						break;
					}
					const { uidValidity } = await session.examine(folder.path);
					const uids = await session.search([
						{ kind: "deleted", set: false },
						{ kind: "draft", set: false },
						{ kind: "or", keys: mentions },
					]);
					for (const uid of uids.slice(-MAX_THREAD_MESSAGES)) {
						// One message per command keeps a thread's attachments from piling up in memory.
						const [raw] = await session.fetch([uid]);
						if (raw === undefined) {
							continue;
						}
						const message = await parseMessage(raw, folder.path, uidValidity);
						if (
							message.threadId === threadId ||
							message.messageId === root ||
							message.inReplyTo === root ||
							message.references.includes(root)
						) {
							found.push({ message, inSent: folder === sent });
						}
					}
				}
			}
			const seen = new Set<string>();
			const messages = found
				.filter(({ message }) => !hasFlag(message, "\\draft"))
				.filter(({ message }) => !hasFlag(message, "\\deleted"))
				.sort((a, b) => a.message.receivedAt - b.message.receivedAt)
				.filter(({ message }) => {
					// A message sent to oneself is in both the inbox and the sent folder.
					if (seen.has(message.id)) {
						return false;
					}
					seen.add(message.id);
					return true;
				})
				.map(({ message, inSent }, index): MailMessage => {
					const body = messageBodyText(message.source, "", index > 0);
					return {
						id: message.id,
						from: message.from,
						to: message.to,
						cc: message.cc,
						subject: message.subject,
						receivedAt: message.receivedAt,
						fromMe: inSent || isFrom(message, own),
						body: body.body,
						bodyTruncated: body.truncated,
					};
				});
			if (messages.length === 0) {
				throw new MailboxError(
					"messageNotFound",
					"the IMAP thread has no message in the inbox or the sent folder",
				);
			}
			return { id: threadId, messages };
		});
	}

	/**
	 * Searches the inbox, or the folder of `criteria.folder`, with `SINCE` and the criteria, then keeps the messages
	 * received at or after `after`. A folder that is not there, or is the drafts, spam or trash folder, has none.
	 */
	async newMessages(
		user: ChatUser,
		input: { criteria: MailCriteria; after: number },
	): Promise<FoundMailMessages> {
		if (!narrows(input.criteria)) {
			throw new RangeError("the criteria match the whole mailbox");
		}
		if (!Number.isFinite(input.after)) {
			throw new RangeError(`not a time: ${input.after}`);
		}
		return this.#session(user, async (session, account) => {
			const folder = await folderNamed(session, input.criteria.folder);
			if (folder === null || (await isNeverNewMail(session, folder))) {
				return { messages: [], more: false };
			}
			const own = ownAddress(account);
			const { uidValidity } = await session.examine(folder.path);
			// SINCE compares dates in the server's time zone, so a day earlier is searched and the time is checked here.
			const uids = (
				await session.search([
					{ kind: "since", at: input.after - DAY_MS },
					{ kind: "deleted", set: false },
					{ kind: "draft", set: false },
					...criteriaKeys(input.criteria),
				])
			).reverse();
			const found: FoundMailMessage[] = [];
			let read = 0;
			for (
				let batch = 0;
				batch < MAX_FETCH_BATCHES && read < uids.length;
				batch += 1
			) {
				const fetched = await session.fetch(
					uids.slice(read, read + FETCH_BATCH),
					{ header: true },
				);
				read += FETCH_BATCH;
				const parsed = await Promise.all(
					fetched.map((raw) => parseMessage(raw, folder.path, uidValidity)),
				);
				const newestFirst = parsed.sort((a, b) => b.uid - a.uid);
				for (const [index, message] of newestFirst.entries()) {
					if (
						message.receivedAt < input.after ||
						hasFlag(message, "\\draft") ||
						hasFlag(message, "\\deleted") ||
						isFrom(message, own)
					) {
						continue;
					}
					found.push({
						id: message.id,
						threadId: message.threadId,
						receivedAt: message.receivedAt,
					});
					if (found.length === MAX_NEW_MESSAGES) {
						return {
							messages: oldestFirst(found),
							more: index + 1 < newestFirst.length || read < uids.length,
						};
					}
				}
			}
			return { messages: oldestFirst(found), more: read < uids.length };
		});
	}

	/** Searches the inbox, or the folder of `criteria.folder`, with the criteria, each of the words, and the days. */
	async find(user: ChatUser, input: MailSearch): Promise<MailSearchResult[]> {
		if (
			input.days !== null &&
			(!Number.isInteger(input.days) || input.days < 1)
		) {
			throw new RangeError(
				`the days must be a positive whole number: ${input.days}`,
			);
		}
		const words = input.words.split(/\s+/).filter((word) => word !== "");
		const days = input.days;
		if (!narrows(input.criteria) && words.length === 0 && days === null) {
			throw new RangeError("the search matches the whole mailbox");
		}
		const since = days === null ? null : this.#now() - days * DAY_MS;
		return this.#session(user, async (session) => {
			const folder = await folderNamed(session, input.criteria.folder);
			if (folder === null) {
				return [];
			}
			const { uidValidity } = await session.examine(folder.path);
			const uids = await session.search([
				{ kind: "deleted", set: false },
				{ kind: "draft", set: false },
				...criteriaKeys(input.criteria),
				...words.map((value): ImapSearchKey => ({ kind: "text", value })),
				...(since === null
					? []
					: [{ kind: "since", at: since - DAY_MS } as const]),
			]);
			// One message per command, so that the raw messages are not all held at once.
			const parsed: ParsedMessage[] = [];
			for (const uid of uids.slice(-MAX_FOUND_MESSAGES)) {
				const [raw] = await session.fetch([uid]);
				if (raw !== undefined) {
					parsed.push(await parseMessage(raw, folder.path, uidValidity));
				}
			}
			return parsed
				.filter((message) => since === null || message.receivedAt >= since)
				.sort((a, b) => b.receivedAt - a.receivedAt)
				.map((message) => {
					const body = messageBodyText(message.source, "", false);
					return {
						id: message.id,
						threadId: message.threadId,
						subject: message.subject,
						from: message.from,
						receivedAt: message.receivedAt,
						body: body.body,
						bodyTruncated: body.truncated,
					};
				});
		});
	}

	/**
	 * Appends the reply to the drafts folder, flagged `\Seen \Draft`, with `In-Reply-To`, `References` and
	 * {@link AGENT_REPLY_HEADER}. Not idempotent: after a failure, call {@link findReplyDraft} before calling it again.
	 *
	 * @throws {MailboxError} `messageNotFound` when the message is not in the inbox or the sent folder, `failed` when the
	 *   mailbox has no drafts folder.
	 */
	async saveReplyDraft(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<SavedMailDraft> {
		const ref = imapMessageRef(input.messageId);
		if (ref === null) {
			throw new MailboxError(
				"messageNotFound",
				"not an IMAP message id of the agent's",
			);
		}
		return this.#session(user, async (session, account) => {
			const original = await locate(session, ref);
			if (original === null) {
				throw new MailboxError(
					"messageNotFound",
					"the IMAP message to reply to is not in the mailbox",
				);
			}
			const drafts = await draftsFolderOf(session, account);
			const own = ownAddress(account);
			const headers = replyHeaders(headersOf(original), own ?? "");
			const domain = messageIdDomain(account);
			const draftMessageId = `<${crypto.randomUUID()}@${domain}>`;
			const mime = [
				...(own === null ? [] : [`From: ${own}`]),
				`Date: ${mailDate(this.#now())}`,
				`Message-ID: ${draftMessageId}`,
				replyMime({ ...headers, agentReplyTo: input.messageId }, input.body),
			].join("\r\n");
			const appended = await session.append(
				drafts.path,
				new TextEncoder().encode(mime),
				["\\Seen", "\\Draft"],
			);
			return {
				id: imapMessageId({ kind: "header", messageId: draftMessageId }),
				url: draftUrl(account, drafts.path, appended),
			};
		});
	}

	/**
	 * Searches the drafts folder for {@link AGENT_REPLY_HEADER} of `messageId`, and returns the newest draft whose header
	 * is exactly it; `null` when there is none or the mailbox has no drafts folder.
	 */
	async findReplyDraft(
		user: ChatUser,
		{ messageId }: { messageId: string },
	): Promise<SavedMailDraft | null> {
		return this.#session(user, async (session, account) => {
			let drafts: ImapFolder;
			try {
				drafts = await draftsFolderOf(session, account);
			} catch (error) {
				if (error instanceof MailboxError) {
					return null;
				}
				throw error;
			}
			const { uidValidity } = await session.examine(drafts.path);
			const uids = await session.search([
				{ kind: "deleted", set: false },
				{ kind: "header", field: AGENT_REPLY_HEADER, value: messageId },
			]);
			const fetched = await session.fetch(uids.slice(-MAX_DRAFTS_CHECKED), {
				header: true,
			});
			const parsed = await Promise.all(
				fetched.map((raw) => parseMessage(raw, drafts.path, uidValidity)),
			);
			const draft = parsed
				.filter((message) => message.agentReplyTo === messageId)
				.sort((a, b) => b.uid - a.uid)[0];
			return draft === undefined
				? null
				: {
						id: draft.id,
						url: draftUrl(account, drafts.path, {
							uidValidity,
							uid: draft.uid,
						}),
					};
		});
	}

	async messageUrl(): Promise<null> {
		return null;
	}

	/** Runs `work` in a session of `user`'s account, turning the client's failures into `MailboxError`s. */
	async #session<T>(
		user: ChatUser,
		work: (session: ImapSession, account: ImapAccount) => Promise<T>,
	): Promise<T> {
		const account = await this.#accounts(user);
		if (account === null) {
			throw new MailboxError("notLinked", "no IMAP account");
		}
		try {
			return await withImapSession(
				this.#connect,
				account,
				(session) => work(session, account),
				{ timeoutMs: this.#timeoutMs },
			);
		} catch (error) {
			if (error instanceof ImapError) {
				throw new MailboxError(error.kind, error.message, { cause: error });
			}
			throw error;
		}
	}
}

/**
 * Returns the id of a message: its `Message-ID` (`<…>`), or for one without its folder, `UIDVALIDITY` and UID, as
 * base64url of UTF-8, so that it is plain ASCII and the inverse of {@link imapMessageRef}.
 */
export function imapMessageId(ref: ImapMessageRef): string {
	const text =
		ref.kind === "header"
			? ref.messageId
			: `uid\n${ref.uidValidity}\n${ref.uid}\n${ref.folder}`;
	return base64url(new TextEncoder().encode(text));
}

/** Returns what {@link imapMessageId} made `id` of, or `null` when it is not one. */
export function imapMessageRef(id: string): ImapMessageRef | null {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) {
		return null;
	}
	let text: string;
	try {
		const binary = atob(
			id
				.replaceAll("-", "+")
				.replaceAll("_", "/")
				.padEnd(Math.ceil(id.length / 4) * 4, "="),
		);
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
			Uint8Array.from(binary, (char) => char.charCodeAt(0)),
		);
	} catch {
		return null;
	}
	if (/^<[^<>\s]+>$/.test(text)) {
		return { kind: "header", messageId: text };
	}
	const uid = /^uid\n(\d+)\n(\d+)\n([\s\S]+)$/.exec(text);
	return uid === null
		? null
		: {
				kind: "uid",
				uidValidity: Number(uid[1]),
				uid: Number(uid[2]),
				folder: uid[3],
			};
}

/** Parses one fetched message (whole, or its header alone) with postal-mime. */
async function parseMessage(
	fetched: ImapFetchedMessage,
	folder: string,
	uidValidity: number,
): Promise<ParsedMessage> {
	let email: ParsedEmail;
	try {
		email = await PostalMime.parse(fetched.raw);
	} catch (error) {
		throw new MailboxError("failed", "an IMAP message cannot be parsed", {
			cause: error,
		});
	}
	const messageId = messageIdsOf(email.messageId ?? "")[0] ?? null;
	const references = messageIdsOf(email.references ?? "");
	const inReplyTo = messageIdsOf(email.inReplyTo ?? "")[0] ?? null;
	const id = imapMessageId(
		messageId === null
			? { kind: "uid", folder, uidValidity, uid: fetched.uid }
			: { kind: "header", messageId },
	);
	const root = references[0] ?? inReplyTo ?? messageId;
	const replyHeaderKey = AGENT_REPLY_HEADER.toLowerCase();
	const agentReplyTo = email.headers
		?.find((header) => header.key.toLowerCase() === replyHeaderKey)
		?.value.trim();
	return {
		id,
		threadId:
			root === null ? id : imapMessageId({ kind: "header", messageId: root }),
		messageId,
		references,
		inReplyTo,
		uid: fetched.uid,
		flags: fetched.flags,
		receivedAt: fetched.receivedAt,
		from: addressList(email.from === undefined ? [] : [email.from]),
		replyTo: addressList(email.replyTo ?? []),
		to: addressList(email.to ?? []),
		cc: addressList(email.cc ?? []),
		subject: email.subject ?? "",
		source:
			typeof email.text === "string" && email.text.trim() !== ""
				? { text: email.text, html: false }
				: typeof email.html === "string" && email.html.trim() !== ""
					? { text: email.html, html: true }
					: null,
		agentReplyTo: agentReplyTo ? agentReplyTo : null,
	};
}

/** Finds the message `ref`: by its place, or by its `Message-ID` in the inbox and then the sent folder. */
async function locate(
	session: ImapSession,
	ref: ImapMessageRef,
): Promise<ParsedMessage | null> {
	if (ref.kind === "uid") {
		return locateByUid(session, ref);
	}
	const sent = await session.folderOf("sent");
	for (const folder of await headerFolders(session, sent)) {
		const { uidValidity } = await session.examine(folder.path);
		const uids = await session.search([
			{ kind: "deleted", set: false },
			{ kind: "header", field: "Message-ID", value: ref.messageId },
		]);
		const fetched = await session.fetch(uids.slice(-MAX_DRAFTS_CHECKED));
		for (const raw of fetched.sort((a, b) => b.uid - a.uid)) {
			const message = await parseMessage(raw, folder.path, uidValidity);
			if (message.messageId === ref.messageId) {
				return message;
			}
		}
	}
	return null;
}

/**
 * Returns the folders to look in for a message known by its `Message-ID` alone: the inbox, the sent folder, then the
 * other folders that can hold mail, as the search or the watch may have found it in any of them.
 */
async function headerFolders(
	session: ImapSession,
	sent: ImapFolder | null,
): Promise<ImapFolder[]> {
	const known = new Set([INBOX.path, ...(sent === null ? [] : [sent.path])]);
	for (const role of ["drafts", "junk", "trash"] as const) {
		const folder = await session.folderOf(role);
		if (folder !== null) {
			known.add(folder.path);
		}
	}
	const others = (await session.list()).filter(
		({ path, flags }) =>
			!known.has(path) &&
			!flags.some((flag) =>
				["\\noselect", "\\nonexistent"].includes(flag.toLowerCase()),
			),
	);
	return [INBOX, ...(sent === null ? [] : [sent]), ...others];
}

async function locateByUid(
	session: ImapSession,
	ref: Extract<ImapMessageRef, { kind: "uid" }>,
): Promise<ParsedMessage | null> {
	const { uidValidity } = await session.examine(ref.folder);
	// Another UIDVALIDITY means the folder was rebuilt, and the UID names another message or none.
	if (uidValidity !== ref.uidValidity) {
		return null;
	}
	const [fetched] = await session.fetch([ref.uid]);
	return fetched === undefined
		? null
		: parseMessage(fetched, ref.folder, uidValidity);
}

/**
 * Returns the folder the person calls `name`: by its name or path, its last level, or, for a system folder by any of
 * its names (`受信トレイ`, `Junk`…), the server's folder of it. The inbox for no name; `null` when there is none.
 */
async function folderNamed(
	session: ImapSession,
	name: string | undefined,
): Promise<ImapFolder | null> {
	const wanted = (name ?? "").trim();
	if (wanted === "" || wanted.toUpperCase() === "INBOX") {
		return INBOX;
	}
	const folders = await session.list();
	const lower = wanted.toLowerCase();
	const named =
		folders.find(({ name, path }) => name === wanted || path === wanted) ??
		folders.find((folder) => folder.name.toLowerCase() === lower) ??
		folders.find((folder) => leafName(folder).toLowerCase() === lower);
	if (named !== undefined) {
		return named;
	}
	switch (systemFolderOf(wanted)) {
		case "inbox":
			return INBOX;
		case "sent":
			return session.folderOf("sent");
		case "drafts":
			return session.folderOf("drafts");
		case "spam":
			return session.folderOf("junk");
		case "trash":
			return session.folderOf("trash");
		case "archive":
			return (
				folders.find((folder) =>
					folder.flags.some((flag) =>
						["\\all", "\\archive"].includes(flag.toLowerCase()),
					),
				) ?? null
			);
		default:
			return null;
	}
}

/** Whether `folder` holds no mail received: it is the drafts, spam or trash folder. */
async function isNeverNewMail(
	session: ImapSession,
	folder: ImapFolder,
): Promise<boolean> {
	for (const role of ["drafts", "junk", "trash"] as const) {
		if ((await session.folderOf(role))?.path === folder.path) {
			return true;
		}
	}
	const system = systemFolderOf(leafName(folder));
	return system === "drafts" || system === "spam" || system === "trash";
}

/** Returns the drafts folder: the account's, else the server's `\Drafts` or usual name. */
async function draftsFolderOf(
	session: ImapSession,
	account: ImapAccount,
): Promise<ImapFolder> {
	if (account.draftsFolder !== null) {
		const folders = await session.list();
		return (
			folders.find(
				(folder) =>
					folder.name === account.draftsFolder ||
					folder.path === account.draftsFolder,
			) ?? {
				path: encodeFolderName(account.draftsFolder),
				name: account.draftsFolder,
				delimiter: null,
				flags: [],
			}
		);
	}
	const drafts = await session.folderOf("drafts");
	if (drafts === null) {
		throw new MailboxError("failed", "the IMAP mailbox has no drafts folder");
	}
	return drafts;
}

/** The search keys of `criteria`, but its folder: senders, recipients (To or Cc), and the subject. */
function criteriaKeys(criteria: MailCriteria): ImapSearchKey[] {
	const keys: ImapSearchKey[] = [];
	const from = (criteria.from ?? []).filter((value) => value !== "");
	if (from.length > 0) {
		keys.push({
			kind: "or",
			keys: from.map((value) => ({ kind: "from", value })),
		});
	}
	const to = (criteria.to ?? []).filter((value) => value !== "");
	if (to.length > 0) {
		keys.push({
			kind: "or",
			keys: to.flatMap((value): ImapSearchKey[] => [
				{ kind: "to", value },
				{ kind: "cc", value },
			]),
		});
	}
	const subject = (criteria.subject ?? "").trim();
	if (subject !== "") {
		keys.push({ kind: "subject", value: subject });
	}
	return keys;
}

function narrows(criteria: MailCriteria): boolean {
	return (
		(criteria.from ?? []).some((value) => value !== "") ||
		(criteria.to ?? []).some((value) => value !== "") ||
		(criteria.subject ?? "").trim() !== "" ||
		(criteria.folder ?? "").trim() !== ""
	);
}

/** The headers of `message` that {@link replyHeaders} reads, written back from what postal-mime decoded. */
function headersOf(message: ParsedMessage): MailHeader[] {
	return [
		{ name: "From", value: message.from },
		{ name: "Reply-To", value: message.replyTo },
		{ name: "To", value: message.to },
		{ name: "Subject", value: message.subject },
		{ name: "Message-ID", value: message.messageId ?? "" },
		{ name: "References", value: message.references.join(" ") },
	];
}

/** The address the account signs in as, when its user name is one; `null` otherwise. */
function ownAddress(account: ImapAccount): string | null {
	const username = account.username.trim().toLowerCase();
	return /^[^\s@<>]+@[^\s@<>]+$/.test(username) ? username : null;
}

function isFrom(message: ParsedMessage, own: string | null): boolean {
	const senders = splitAddresses(message.from).map(bareAddress);
	return own !== null && senders.includes(own);
}

function hasFlag(message: ParsedMessage, flag: string): boolean {
	return message.flags.some((each) => each.toLowerCase() === flag);
}

function messageIdsOf(value: string): string[] {
	const ids = value.match(/<[^<>\s]+>/g);
	if (ids !== null) {
		return ids;
	}
	const bare = value.trim();
	return bare !== "" && !/[\s<>]/.test(bare) ? [`<${bare}>`] : [];
}

function addressList(addresses: readonly ParsedAddress[]): string {
	return addresses
		.flatMap((address) => address.group ?? [address])
		.filter((address) => (address.address ?? "") !== "")
		.map((address) =>
			address.name
				? `"${address.name.replace(/[\\"]/g, "\\$&")}" <${address.address}>`
				: (address.address ?? ""),
		)
		.join(", ");
}

function messageIdDomain(account: ImapAccount): string {
	const own = ownAddress(account);
	return own === null ? account.host : own.slice(own.indexOf("@") + 1);
}

/** Returns the RFC 5322 date of `at` (Unix epoch ms), in UTC. */
function mailDate(at: number): string {
	return new Date(at).toUTCString().replace(/GMT$/, "+0000");
}

/**
 * Returns the IMAP URL (RFC 5092) of a draft in `path`, without the user name, which the post it is shown in has no
 * need of; without `appended`, of the folder.
 */
function draftUrl(
	account: ImapAccount,
	path: string,
	appended: ImapAppended,
): string {
	const port = account.port === 993 ? "" : `:${account.port}`;
	const folder = encodeURIComponent(path).replaceAll("%2F", "/");
	const place =
		appended === null
			? ""
			: `;UIDVALIDITY=${appended.uidValidity}/;UID=${appended.uid}`;
	return `imap://${account.host}${port}/${folder}${place}`;
}

function oldestFirst(messages: FoundMailMessage[]): FoundMailMessage[] {
	return [...messages].sort((a, b) => a.receivedAt - b.receivedAt);
}

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}
