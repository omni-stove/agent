import { systemFolderOf } from "../mail-replies/criteria";
import { MailboxError, type MailboxFailure } from "../mail-replies/errors";
import {
	AGENT_REPLY_HEADER,
	cutText,
	htmlText,
	MAX_FOUND_BODY_LENGTH,
	messageBodyText,
	withinThreadLength,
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

/** The signed-in user of a delegated token in Graph's v1.0 API; every request of {@link OutlookMailbox} is under it. */
export const OUTLOOK_GRAPH_ME = "https://graph.microsoft.com/v1.0/me";

/**
 * The single-value extended property a draft saved by {@link OutlookMailbox.saveReplyDraft} is marked with: a string
 * named as `AGENT_REPLY_HEADER` in a property set of the agent's own, whose value is the id of the message the draft
 * replies to. Graph keeps it on the draft as long as the draft exists, and it is not sent with the mail.
 */
export const OUTLOOK_AGENT_REPLY_PROPERTY = `String {6b9c3f0a-2d4e-4f7b-9a51-3c8e2d1f7a64} Name ${AGENT_REPLY_HEADER}`;

/** How many messages {@link OutlookMailbox.newMessages} returns at most; `more` tells that there were others. */
export const MAX_NEW_OUTLOOK_MESSAGES = 20;

/** How many messages {@link OutlookMailbox.find} returns at most. */
export const MAX_FOUND_OUTLOOK_MESSAGES = 10;

/** What the person linked an Outlook mailbox with, as {@link OutlookMailbox} uses it. */
export interface OutlookAccount {
	/** The address of the mailbox (the account's primary SMTP address), which tells the mail the person sent. */
	address: string;
	/** A delegated access token for Graph with `Mail.ReadWrite`, fresh enough for the calls of one method. */
	accessToken: string;
}

/**
 * Returns the Outlook account `user` linked, or `null` when they have not linked one. It may throw when the link
 * cannot be read or its token refreshed; {@link OutlookMailbox} lets that through.
 */
export type OutlookAccountSource = (
	user: ChatUser,
) => Promise<OutlookAccount | null>;

// Graph's ids are base64 (URL-safe or not); anything else is refused before it reaches a URL or an OData literal.
const GRAPH_ID = /^[A-Za-z0-9+/=_-]{1,1024}$/;

// Bounds the subrequests of one call, since a Worker's are counted; what is left is reported as `more`.
const MAX_LIST_PAGES = 10;

const THREAD_PAGE_SIZE = 50;
const NEW_MESSAGES_PAGE_SIZE = 50;
// $search cannot be combined with $filter, so some of what it finds may still be dropped by the criteria in code.
const SEARCH_PAGE_SIZE = 25;

// Without it, Graph's id of a message changes when the message is moved to another folder, and a message kept by id
// (`mail_jobs.message_id`) is lost as soon as the person files it.
const IMMUTABLE_IDS = 'IdType="ImmutableId"';
const TEXT_BODY = 'outlook.body-content-type="text"';
const HTML_BODY = 'outlook.body-content-type="html"';

const THREAD_FIELDS =
	"id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,isDraft,parentFolderId,body,bodyPreview";
const LISTED_FIELDS =
	"id,conversationId,receivedDateTime,from,toRecipients,ccRecipients,subject,isDraft,parentFolderId,flag,importance";
const FOUND_FIELDS =
	"id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,isDraft,body,bodyPreview,flag,importance";

/** The folders whose mail is never new mail to answer, by Graph's well-known names. */
const NOT_RECEIVED_FOLDERS = [
	"sentitems",
	"drafts",
	"junkemail",
	"deleteditems",
	"outbox",
] as const;

/** The names of the whole mailbox among those `systemFolderOf` reads as `archive`; the others name Outlook's Archive folder. */
const WHOLE_MAILBOX = new Set([
	"all",
	"all mail",
	"allmail",
	"anywhere",
	"すべてのメール",
]);

/** Outlook's well-known folders that `systemFolderOf` reads as `other`, by their names without spaces. */
const OTHER_WELL_KNOWN = new Set([
	"clutter",
	"conversationhistory",
	"msgfolderroot",
	"recoverableitemsdeletions",
	"scheduled",
	"searchfolders",
	"syncissues",
]);

/** KQL's operators, which a word of the person's would otherwise be read as. */
const KQL_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR", "ONEAR", "TO"]);

/** A recipient as Graph answers it. */
interface GraphRecipient {
	emailAddress?: { name?: string | null; address?: string | null } | null;
}

/** A message as Graph answers it, as far as it is read here. */
interface GraphMessage {
	id?: string;
	conversationId?: string;
	subject?: string | null;
	receivedDateTime?: string | null;
	createdDateTime?: string | null;
	from?: GraphRecipient | null;
	toRecipients?: GraphRecipient[] | null;
	ccRecipients?: GraphRecipient[] | null;
	isDraft?: boolean | null;
	parentFolderId?: string | null;
	body?: { contentType?: string | null; content?: string | null } | null;
	bodyPreview?: string | null;
	webLink?: string | null;
	flag?: { flagStatus?: string | null } | null;
	importance?: string | null;
}

/** A page of a Graph collection. */
interface GraphList<T> {
	value?: T[];
	"@odata.nextLink"?: unknown;
}

/** A mail folder as Graph answers it. */
interface GraphFolder {
	id?: string;
}

/** Where in the mailbox the folder of criteria keeps to, as {@link OutlookMailbox} lists it. */
interface FolderScope {
	/** The folder's id or well-known name, or `null` for the whole mailbox. */
	folder: string | null;
	/** Whether the folder holds only mail that is not received (sent items, drafts, junk, deleted items, outbox). */
	notReceived: boolean;
	/** What a message has to be besides being in `folder` (flagged, of high importance); `null` for nothing. */
	keep: ((message: GraphMessage) => boolean) | null;
}

/** How one Graph call is made and what its failures are reported as. */
interface GraphCall {
	/** The Graph API's operation (`messages.list`…), for the error's message. */
	operation: string;
	method?: "GET" | "POST" | "PATCH" | "DELETE";
	/** The JSON body of the request. */
	body?: unknown;
	/** `Prefer` values besides immutable ids. */
	prefer?: string[];
	/** What Graph saying the token may not do it (403) is reported as. */
	scopeMissing: MailboxFailure;
	/** Whether a message, folder or id Graph does not know (404, or 400 for a malformed id) is `null` rather than a failure. */
	missingIsNull?: boolean;
}

/**
 * The Outlook mailbox (Exchange Online, Microsoft 365 or Outlook.com) each person linked, as the {@link Mailbox} the
 * replies read and write, through Microsoft Graph with the person's delegated token (`Mail.ReadWrite`). Nothing is ever
 * sent. Ids are Graph's immutable ids, so that a message filed in another folder keeps its id.
 *
 * - `readThread` reads the messages of a conversation (`conversationId`) in every folder, oldest first, without
 *   drafts and deleted items; bodies are read as text, without their quotes of the earlier mail.
 * - `newMessages` lists the mail received since a time and matches the criteria in code, as Graph cannot `$filter` and
 *   `$search` at once; the folder of the criteria is looked up by its name.
 * - `find` searches with KQL (`$search`).
 * - `saveReplyDraft` saves a draft with `createReply`, writes the reply above the quoted original, and marks it with
 *   {@link OUTLOOK_AGENT_REPLY_PROPERTY}, by which `findReplyDraft` finds it in the drafts folder.
 * - `messageUrl` is the message's `webLink`.
 *
 * Graph's refusals are `MailboxError`s: 401 `unauthorized`, 403 a missing scope, 404 `messageNotFound`, 429
 * `rateLimited` with its `Retry-After`, 5xx `failed`. Their messages name no mail.
 *
 * @example
 *   const mailbox = new OutlookMailbox({ account: (user) => outlookLinks.account(user) });
 *   const thread = await mailbox.readThread(user, job.mailThreadId);
 */
export class OutlookMailbox implements Mailbox {
	readonly #account: OutlookAccountSource;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;

	/**
	 * @param deps `account` gives each person's address and token, from their link; `fetch` defaults to the global one
	 *   and `now` to `Date.now`; tests pass a fake Graph.
	 */
	constructor(deps: {
		account: OutlookAccountSource;
		fetch?: typeof fetch;
		now?: () => number;
	}) {
		this.#account = deps.account;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#now = deps.now ?? (() => Date.now());
	}

	async readThread(user: ChatUser, threadId: string): Promise<MailThread> {
		const account = await this.#linked(user);
		if (!GRAPH_ID.test(threadId)) {
			throw new MailboxError(
				"messageNotFound",
				"not an Outlook conversation id",
			);
		}
		const [folders, listed] = await Promise.all([
			this.#wellKnownIds(account, ["sentitems", "deleteditems"]),
			this.#listAll(
				account,
				`${OUTLOOK_GRAPH_ME}/messages?${odataQuery({
					$filter: `conversationId eq '${threadId}'`,
					$select: THREAD_FIELDS,
					$top: String(THREAD_PAGE_SIZE),
				})}`,
				{
					operation: "messages.list",
					prefer: [TEXT_BODY],
					scopeMissing: "readScopeMissing",
				},
			),
		]);
		const sent = folders.get("sentitems");
		const deleted = folders.get("deleteditems");
		const own = account.address.toLowerCase();
		const messages = listed
			.filter(
				(message) =>
					message.isDraft !== true &&
					(deleted === undefined || message.parentFolderId !== deleted),
			)
			.map((message) => ({
				message,
				at: receivedAt(message, "messages.list"),
			}))
			.sort((a, b) => a.at - b.at)
			.map(({ message, at }, index): MailMessage => {
				const body = messageBodyText(
					bodySource(message),
					message.bodyPreview ?? "",
					index > 0,
				);
				return {
					id: messageId(message, "messages.list"),
					from: recipientText(message.from),
					to: recipientsText(message.toRecipients),
					cc: recipientsText(message.ccRecipients),
					subject: message.subject ?? "",
					receivedAt: at,
					fromMe:
						(sent !== undefined && message.parentFolderId === sent) ||
						(own !== "" && senderAddress(message) === own),
					body: body.body,
					bodyTruncated: body.truncated,
				};
			});
		if (messages.length === 0) {
			throw new MailboxError(
				"messageNotFound",
				"Outlook has no received or sent message in the conversation",
			);
		}
		return { id: threadId, messages: withinThreadLength(messages) };
	}

	/** @throws {RangeError} Also when `criteria` name nothing at all, as Graph would list the whole mailbox. */
	async newMessages(
		user: ChatUser,
		input: { criteria: MailCriteria; after: number },
	): Promise<FoundMailMessages> {
		if (isEmptyCriteria(input.criteria)) {
			throw new RangeError("the criteria are empty");
		}
		if (!Number.isFinite(input.after)) {
			throw new RangeError(`not a time: ${input.after}`);
		}
		const account = await this.#linked(user);
		const scope = await this.#scope(account, input.criteria.folder);
		if (scope === null || scope.notReceived) {
			return { messages: [], more: false };
		}
		const excluded =
			scope.folder === null
				? new Set(
						(await this.#wellKnownIds(account, NOT_RECEIVED_FOLDERS)).values(),
					)
				: new Set<string>();
		const own = account.address.toLowerCase();
		const keep = (message: GraphMessage): boolean =>
			message.isDraft !== true &&
			!excluded.has(message.parentFolderId ?? "") &&
			(own === "" || senderAddress(message) !== own) &&
			matchesCriteria(message, input.criteria) &&
			(scope.keep === null || scope.keep(message));

		const found: FoundMailMessage[] = [];
		const seen = new Set<string>();
		let url: string | null = `${folderMessagesUrl(scope.folder)}?${odataQuery({
			// Graph reads the time to the second; the code below drops what it reads earlier than `after`.
			$filter: `receivedDateTime ge ${graphInstant(input.after)}`,
			$orderby: "receivedDateTime desc",
			$select: LISTED_FIELDS,
			$top: String(NEW_MESSAGES_PAGE_SIZE),
		})}`;
		for (let page = 0; url !== null && page < MAX_LIST_PAGES; page += 1) {
			const list: GraphList<GraphMessage> = await this.#listPage<GraphMessage>(
				account,
				url,
				{
					operation: "messages.list",
					scopeMissing: "readScopeMissing",
				},
			);
			url = nextLink(list);
			const values = list.value ?? [];
			for (const [index, message] of values.entries()) {
				const id = messageId(message, "messages.list");
				// A message that arrives while the pages are read shifts the pages, and Graph lists one again.
				if (seen.has(id)) {
					continue;
				}
				seen.add(id);
				const at = receivedAt(message, "messages.list");
				if (at < input.after || !keep(message)) {
					continue;
				}
				found.push({ id, threadId: threadIdOf(message), receivedAt: at });
				if (found.length === MAX_NEW_OUTLOOK_MESSAGES) {
					return {
						messages: oldestFirst(found),
						more: index + 1 < values.length || url !== null,
					};
				}
			}
		}
		return { messages: oldestFirst(found), more: url !== null };
	}

	async find(user: ChatUser, input: MailSearch): Promise<MailSearchResult[]> {
		if (
			input.days !== null &&
			(!Number.isInteger(input.days) || input.days < 1)
		) {
			throw new RangeError(
				`the days must be a positive whole number: ${input.days}`,
			);
		}
		const since =
			input.days === null ? null : this.#now() - input.days * 86_400_000;
		const kql = outlookSearchOf(input.criteria, input.words, since);
		if (kql === "" && (input.criteria.folder?.trim() ?? "") === "") {
			throw new RangeError("the search matches the whole mailbox");
		}
		const account = await this.#linked(user);
		const scope = await this.#scope(account, input.criteria.folder);
		if (scope === null) {
			return [];
		}
		const params: Record<string, string> = {
			$select: FOUND_FIELDS,
			$top: String(SEARCH_PAGE_SIZE),
		};
		if (kql === "") {
			params.$orderby = "receivedDateTime desc";
		} else {
			params.$search = `"${kql}"`;
		}
		const list = await this.#listPage<GraphMessage>(
			account,
			`${folderMessagesUrl(scope.folder)}?${odataQuery(params)}`,
			{
				operation: "messages.search",
				prefer: [TEXT_BODY],
				scopeMissing: "readScopeMissing",
			},
		);
		const results: MailSearchResult[] = [];
		for (const message of list.value ?? []) {
			const at = receivedAt(message, "messages.search");
			if (
				message.isDraft === true ||
				(since !== null && at < since) ||
				!matchesAddresses(message, input.criteria) ||
				(scope.keep !== null && !scope.keep(message))
			) {
				continue;
			}
			const source = bodySource(message);
			const text =
				source === null
					? (message.bodyPreview ?? "")
					: source.html
						? htmlText(source.text)
						: source.text;
			const body = cutText(text.trim(), MAX_FOUND_BODY_LENGTH);
			results.push({
				id: messageId(message, "messages.search"),
				threadId: threadIdOf(message),
				subject: message.subject ?? "",
				from: recipientText(message.from),
				receivedAt: at,
				body: body.text,
				bodyTruncated: body.truncated,
			});
		}
		return results
			.sort((a, b) => b.receivedAt - a.receivedAt)
			.slice(0, MAX_FOUND_OUTLOOK_MESSAGES);
	}

	/**
	 * Not idempotent: when the draft was made but its body could not be written, it is deleted, but a failure after
	 * Graph kept the written draft leaves it, so call {@link findReplyDraft} before calling this again.
	 */
	async saveReplyDraft(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<SavedMailDraft> {
		const account = await this.#linked(user);
		if (!GRAPH_ID.test(input.messageId)) {
			throw new MailboxError("messageNotFound", "not an Outlook message id");
		}
		const created = await this.#call<GraphMessage>(
			account,
			`${OUTLOOK_GRAPH_ME}/messages/${encodeURIComponent(input.messageId)}/createReply`,
			{
				operation: "messages.createReply",
				method: "POST",
				body: {},
				prefer: [HTML_BODY],
				scopeMissing: "composeScopeMissing",
				missingIsNull: true,
			},
		);
		if (created === null) {
			throw new MailboxError(
				"messageNotFound",
				"Outlook has no message to reply to",
			);
		}
		const draftId = created.id;
		if (typeof draftId !== "string" || !GRAPH_ID.test(draftId)) {
			throw new MailboxError(
				"failed",
				"Graph messages.createReply answered without the draft's id",
			);
		}
		// The mark is written with the body, so that a draft left without its body is never found as the agent's reply.
		let written: GraphMessage | null;
		try {
			written = await this.#call<GraphMessage>(
				account,
				`${OUTLOOK_GRAPH_ME}/messages/${encodeURIComponent(draftId)}`,
				{
					operation: "messages.update",
					method: "PATCH",
					body: {
						body: withReply(created.body, input.body),
						singleValueExtendedProperties: [
							{ id: OUTLOOK_AGENT_REPLY_PROPERTY, value: input.messageId },
						],
					},
					prefer: [HTML_BODY],
					scopeMissing: "composeScopeMissing",
				},
			);
		} catch (error) {
			await this.#discard(account, draftId);
			throw error;
		}
		const url = written?.webLink ?? created.webLink;
		if (typeof url !== "string" || url === "") {
			throw new MailboxError(
				"failed",
				"Graph messages.update answered without the draft's webLink",
			);
		}
		return { id: written?.id ?? draftId, url };
	}

	/** A draft whose person sent it is in the sent items, not the drafts, and is not found. */
	async findReplyDraft(
		user: ChatUser,
		input: { messageId: string },
	): Promise<SavedMailDraft | null> {
		const account = await this.#linked(user);
		if (!GRAPH_ID.test(input.messageId)) {
			return null;
		}
		const list = await this.#listPage<GraphMessage>(
			account,
			`${OUTLOOK_GRAPH_ME}/mailFolders/drafts/messages?${odataQuery({
				$filter: `singleValueExtendedProperties/Any(ep: ep/id eq '${OUTLOOK_AGENT_REPLY_PROPERTY}' and ep/value eq '${input.messageId}')`,
				$select: "id,webLink,createdDateTime,isDraft",
				$top: "10",
			})}`,
			{
				operation: "messages.list",
				scopeMissing: "readScopeMissing",
				missingIsNull: true,
			},
		);
		let best: SavedMailDraft | null = null;
		let bestAt = Number.NEGATIVE_INFINITY;
		for (const draft of list.value ?? []) {
			if (
				draft.isDraft === false ||
				typeof draft.id !== "string" ||
				draft.id === "" ||
				typeof draft.webLink !== "string" ||
				draft.webLink === ""
			) {
				continue;
			}
			const at = Date.parse(draft.createdDateTime ?? "");
			const time = Number.isFinite(at) ? at : 0;
			if (best === null || time > bestAt) {
				best = { id: draft.id, url: draft.webLink };
				bestAt = time;
			}
		}
		return best;
	}

	async messageUrl(user: ChatUser, messageId: string): Promise<string> {
		const account = await this.#linked(user);
		if (!GRAPH_ID.test(messageId)) {
			throw new MailboxError("messageNotFound", "not an Outlook message id");
		}
		const message = await this.#call<GraphMessage>(
			account,
			`${OUTLOOK_GRAPH_ME}/messages/${encodeURIComponent(messageId)}?${odataQuery({ $select: "webLink" })}`,
			{
				operation: "messages.get",
				scopeMissing: "readScopeMissing",
				missingIsNull: true,
			},
		);
		if (message === null) {
			throw new MailboxError("messageNotFound", "Outlook has no such message");
		}
		if (typeof message.webLink !== "string" || message.webLink === "") {
			throw new MailboxError(
				"failed",
				"Graph messages.get answered without the message's webLink",
			);
		}
		return message.webLink;
	}

	async #linked(user: ChatUser): Promise<OutlookAccount> {
		const account = await this.#account(user);
		if (account === null) {
			throw new MailboxError("notLinked", "no Outlook link");
		}
		return account;
	}

	/**
	 * Returns where the folder `name` of criteria keeps to: Outlook's well-known folder of a system folder (by any
	 * provider's name of it), the whole mailbox for Gmail's names of it, or the folder the person made of that name
	 * (`Parent/Child` for one inside another).
	 *
	 * @returns `null` when the person has no folder of that name.
	 */
	async #scope(
		account: OutlookAccount,
		name: string | undefined,
	): Promise<FolderScope | null> {
		const folder = name?.trim() ?? "";
		const scope = (
			id: string | null,
			keep: FolderScope["keep"] = null,
		): FolderScope => ({
			folder: id,
			notReceived: (NOT_RECEIVED_FOLDERS as readonly string[]).includes(
				id ?? "",
			),
			keep,
		});
		if (folder === "") {
			return scope(null);
		}
		switch (systemFolderOf(folder)) {
			case "inbox":
				return scope("inbox");
			case "sent":
				return scope("sentitems");
			case "drafts":
				return scope("drafts");
			case "spam":
				return scope("junkemail");
			case "trash":
				return scope("deleteditems");
			case "outbox":
				return scope("outbox");
			case "archive":
				return WHOLE_MAILBOX.has(folder.replace(/\s+/g, " ").toLowerCase())
					? scope(null)
					: scope("archive");
			case "flagged":
				return scope(
					null,
					(message) => message.flag?.flagStatus?.toLowerCase() === "flagged",
				);
			case "important":
				return scope(
					null,
					(message) => message.importance?.toLowerCase() === "high",
				);
			case "other": {
				const wellKnown = folder.replace(/\s+/g, "").toLowerCase();
				if (OTHER_WELL_KNOWN.has(wellKnown)) {
					return scope(wellKnown);
				}
				break;
			}
		}
		const id = await this.#folderByName(account, folder);
		return id === null ? null : scope(id);
	}

	/**
	 * Returns the id of the folder the person named `name`: at the top of the mailbox or in the inbox, and, for
	 * `Parent/Child` that is no folder's own name, the folder `Child` in `Parent`.
	 */
	async #folderByName(
		account: OutlookAccount,
		name: string,
	): Promise<string | null> {
		const direct =
			(await this.#childFolder(account, null, name)) ??
			(await this.#childFolder(account, "inbox", name));
		if (direct !== null) {
			return direct;
		}
		const path = name
			.split("/")
			.map((segment) => segment.trim())
			.filter((segment) => segment !== "");
		if (path.length < 2) {
			return null;
		}
		let id =
			(await this.#childFolder(account, null, path[0])) ??
			(await this.#childFolder(account, "inbox", path[0]));
		for (const segment of path.slice(1)) {
			if (id === null) {
				return null;
			}
			id = await this.#childFolder(account, id, segment);
		}
		return id;
	}

	async #childFolder(
		account: OutlookAccount,
		parent: string | null,
		name: string,
	): Promise<string | null> {
		const base =
			parent === null
				? `${OUTLOOK_GRAPH_ME}/mailFolders`
				: `${OUTLOOK_GRAPH_ME}/mailFolders/${encodeURIComponent(parent)}/childFolders`;
		const list = await this.#listPage<GraphFolder>(
			account,
			`${base}?${odataQuery({
				$filter: `displayName eq '${name.replaceAll("'", "''")}'`,
				$select: "id",
				$top: "1",
			})}`,
			{
				operation: "mailFolders.list",
				scopeMissing: "readScopeMissing",
				missingIsNull: true,
			},
		);
		const id = list.value?.[0]?.id;
		return typeof id === "string" && GRAPH_ID.test(id) ? id : null;
	}

	/** Returns the ids of the well-known folders `names` the mailbox has, by their names. */
	async #wellKnownIds(
		account: OutlookAccount,
		names: readonly string[],
	): Promise<Map<string, string>> {
		const ids = await Promise.all(
			names.map(async (name) => {
				const folder = await this.#call<GraphFolder>(
					account,
					`${OUTLOOK_GRAPH_ME}/mailFolders/${name}?${odataQuery({ $select: "id" })}`,
					{
						operation: "mailFolders.get",
						scopeMissing: "readScopeMissing",
						missingIsNull: true,
					},
				);
				return [name, folder?.id] as const;
			}),
		);
		const found = new Map<string, string>();
		for (const [name, id] of ids) {
			if (typeof id === "string" && id !== "") {
				found.set(name, id);
			}
		}
		return found;
	}

	/** Reads every page of the collection at `url`, up to {@link MAX_LIST_PAGES}. */
	async #listAll(
		account: OutlookAccount,
		url: string,
		call: GraphCall,
	): Promise<GraphMessage[]> {
		const values: GraphMessage[] = [];
		let next: string | null = url;
		for (let page = 0; next !== null && page < MAX_LIST_PAGES; page += 1) {
			const list: GraphList<GraphMessage> = await this.#listPage<GraphMessage>(
				account,
				next,
				call,
			);
			values.push(...(list.value ?? []));
			next = nextLink(list);
		}
		return values;
	}

	/** Reads one page of a collection; a collection Graph does not know (with `missingIsNull`) is an empty page. */
	async #listPage<T>(
		account: OutlookAccount,
		url: string,
		call: GraphCall,
	): Promise<GraphList<T>> {
		const list = await this.#call<GraphList<T>>(account, url, call);
		if (list === null) {
			return {};
		}
		if (list.value !== undefined && !Array.isArray(list.value)) {
			throw new MailboxError(
				"failed",
				`Graph ${call.operation} answered without a list`,
			);
		}
		return list;
	}

	/** Deletes the draft `draftId` the reply could not be written in; a failure to is only logged, by its kind. */
	async #discard(account: OutlookAccount, draftId: string): Promise<void> {
		try {
			await this.#call(
				account,
				`${OUTLOOK_GRAPH_ME}/messages/${encodeURIComponent(draftId)}`,
				{
					operation: "messages.delete",
					method: "DELETE",
					scopeMissing: "composeScopeMissing",
					missingIsNull: true,
				},
			);
		} catch (error) {
			console.warn(
				`an Outlook draft left without its reply was not deleted: ${
					error instanceof MailboxError ? error.kind : String(error)
				}`,
			);
		}
	}

	/**
	 * Calls Graph at `url` with `account`'s token and returns its JSON object (`{}` for an answer without content),
	 * or `null` for what Graph does not know when `call.missingIsNull`.
	 *
	 * @throws {MailboxError} When Graph cannot be reached, refuses, or answers something other than an object.
	 */
	async #call<T>(
		account: OutlookAccount,
		url: string,
		call: GraphCall,
	): Promise<T | null> {
		const headers = new Headers({
			Authorization: `Bearer ${account.accessToken}`,
			Accept: "application/json",
			Prefer: [IMMUTABLE_IDS, ...(call.prefer ?? [])].join(", "),
		});
		const init: RequestInit = { method: call.method ?? "GET", headers };
		if (call.body !== undefined) {
			headers.set("Content-Type", "application/json; charset=utf-8");
			init.body = JSON.stringify(call.body);
		}
		let response: Response;
		try {
			response = await this.#fetch(url, init);
		} catch (error) {
			throw new MailboxError(
				"unreachable",
				`Graph ${call.operation} could not be called`,
				{ cause: error },
			);
		}
		if (!response.ok) {
			const code = await errorCode(response);
			const missing =
				response.status === 404 ||
				(response.status === 400 &&
					(code === "ErrorInvalidIdMalformed" || code === "ErrorInvalidId"));
			if (missing && call.missingIsNull === true) {
				return null;
			}
			const message = `Graph ${call.operation} failed: ${response.status}${
				code === null ? "" : ` ${code}`
			}`;
			if (missing) {
				throw new MailboxError("messageNotFound", message);
			}
			throw new MailboxError(failureOf(response.status, call), message, {
				retryAfterMs:
					response.status === 429
						? retryAfterMs(response.headers.get("Retry-After"), this.#now())
						: null,
			});
		}
		if (response.status === 204) {
			return {} as T;
		}
		try {
			const body = (await response.json()) as T | null;
			if (body === null || typeof body !== "object") {
				throw new TypeError("not an object");
			}
			return body;
		} catch (error) {
			throw new MailboxError(
				"failed",
				`Graph ${call.operation} answered without a JSON object`,
				{ cause: error },
			);
		}
	}
}

/**
 * Returns the KQL search (`$search`) of `criteria`, `words` and `since`, `""` when they name nothing: the senders as
 * `from:`, the recipients as `recipients:` (To, Cc and Bcc), each word of the subject as `subject:`, each of `words` as
 * a word of the mail, and `since` (Unix epoch ms) as `received>=` its UTC date. Double quotes, backslashes,
 * parentheses and colons, which KQL would read as syntax and the `$search` string cannot escape, become spaces, and a
 * word that is a KQL operator is lowercased so that it is searched for. The folder of `criteria` is not in it, as it
 * is where Graph searches.
 *
 * @example
 *   outlookSearchOf({ from: ["a@example.com", "example.jp"], subject: "見積 依頼" }, "", null);
 *   // "(from:a@example.com OR from:example.jp) AND subject:見積 AND subject:依頼"
 */
export function outlookSearchOf(
	criteria: MailCriteria,
	words: string,
	since: number | null,
): string {
	const parts: string[] = [];
	const any = (property: string, values: string[] | undefined) => {
		const terms = (values ?? [])
			.flatMap(kqlWords)
			.map((value) => `${property}:${value}`);
		if (terms.length === 1) {
			parts.push(terms[0]);
		} else if (terms.length > 1) {
			parts.push(`(${terms.join(" OR ")})`);
		}
	};
	any("from", criteria.from);
	any("recipients", criteria.to);
	for (const word of kqlWords(criteria.subject ?? "")) {
		parts.push(`subject:${word}`);
	}
	parts.push(...kqlWords(words));
	if (since !== null) {
		parts.push(`received>=${new Date(since).toISOString().slice(0, 10)}`);
	}
	return parts.join(" AND ");
}

function kqlWords(text: string): string[] {
	return text
		.replace(/["\\():]/g, " ")
		.split(/\s+/)
		.filter((word) => word !== "")
		.map((word) => (KQL_OPERATORS.has(word) ? word.toLowerCase() : word));
}

/** Whether `criteria` name no sender, recipient, subject or folder. */
function isEmptyCriteria(criteria: MailCriteria): boolean {
	return (
		(criteria.from ?? []).length === 0 &&
		(criteria.to ?? []).length === 0 &&
		(criteria.subject?.trim() ?? "") === "" &&
		(criteria.folder?.trim() ?? "") === ""
	);
}

/** Whether `message` matches the senders, recipients and subject of `criteria`, as `MailCriteria` defines them. */
function matchesCriteria(
	message: GraphMessage,
	criteria: MailCriteria,
): boolean {
	if (!matchesAddresses(message, criteria)) {
		return false;
	}
	const subject = normalized(criteria.subject ?? "");
	return subject === "" || normalized(message.subject ?? "").includes(subject);
}

/** Whether `message` is from one of `criteria.from` and to (or Cc) one of `criteria.to`, each when given. */
function matchesAddresses(
	message: GraphMessage,
	criteria: MailCriteria,
): boolean {
	const from = criteria.from ?? [];
	if (from.length > 0 && !addressMatches([senderAddress(message)], from)) {
		return false;
	}
	const to = criteria.to ?? [];
	if (to.length > 0) {
		const recipients = [
			...(message.toRecipients ?? []),
			...(message.ccRecipients ?? []),
		].map(recipientAddress);
		if (!addressMatches(recipients, to)) {
			return false;
		}
	}
	return true;
}

/** Whether one of `addresses` is one of `wanted`: an address itself, or a domain any address at which matches. */
function addressMatches(addresses: string[], wanted: string[]): boolean {
	return addresses.some(
		(address) =>
			address !== "" &&
			wanted.some((value) => {
				const want = value.toLowerCase();
				return want.includes("@")
					? address === want
					: address.endsWith(`@${want}`);
			}),
	);
}

function normalized(text: string): string {
	return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function senderAddress(message: GraphMessage): string {
	return recipientAddress(message.from);
}

function recipientAddress(
	recipient: GraphRecipient | null | undefined,
): string {
	return (recipient?.emailAddress?.address ?? "").trim().toLowerCase();
}

/** Returns a recipient as a header writes it: `Name <address>`, the address alone, or the name alone. */
function recipientText(recipient: GraphRecipient | null | undefined): string {
	const address = (recipient?.emailAddress?.address ?? "").trim();
	const name = (recipient?.emailAddress?.name ?? "").trim();
	if (address === "") {
		return name;
	}
	if (name === "" || name.toLowerCase() === address.toLowerCase()) {
		return address;
	}
	const quoted = /[",;<>@()\\:[\]]/.test(name)
		? `"${name.replace(/(["\\])/g, "\\$1")}"`
		: name;
	return `${quoted} <${address}>`;
}

function recipientsText(
	recipients: GraphRecipient[] | null | undefined,
): string {
	return (recipients ?? [])
		.map(recipientText)
		.filter((text) => text !== "")
		.join(", ");
}

/** Returns the body of `message` as Graph answered it, or `null` when it has none. */
function bodySource(
	message: GraphMessage,
): { text: string; html: boolean } | null {
	const content = message.body?.content;
	if (typeof content !== "string" || content === "") {
		return null;
	}
	return {
		text: content,
		html: (message.body?.contentType ?? "").toLowerCase() === "html",
	};
}

/**
 * Returns the body of a draft `createReply` made, with `reply` (plain text) above what Outlook put in it (the
 * signature and the quoted original).
 */
function withReply(
	draft: GraphMessage["body"],
	reply: string,
): { contentType: "html" | "text"; content: string } {
	const content = draft?.content ?? "";
	if ((draft?.contentType ?? "").toLowerCase() === "text") {
		return {
			contentType: "text",
			content: content === "" ? reply : `${reply}\r\n\r\n${content}`,
		};
	}
	const html = `<div>${escapeHtml(reply).replace(/\r?\n/g, "<br>")}</div><br>`;
	const open = /<body\b[^>]*>/i.exec(content);
	if (open === null) {
		return { contentType: "html", content: `${html}${content}` };
	}
	const at = open.index + open[0].length;
	return {
		contentType: "html",
		content: `${content.slice(0, at)}${html}${content.slice(at)}`,
	};
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function messageId(message: GraphMessage, operation: string): string {
	if (typeof message.id !== "string" || !GRAPH_ID.test(message.id)) {
		throw new MailboxError(
			"failed",
			`Graph ${operation} answered a message without its id`,
		);
	}
	return message.id;
}

function threadIdOf(message: GraphMessage): string {
	const id = message.conversationId;
	if (typeof id !== "string" || !GRAPH_ID.test(id)) {
		throw new MailboxError(
			"failed",
			"Graph answered a message without its conversationId",
		);
	}
	return id;
}

function receivedAt(message: GraphMessage, operation: string): number {
	const at = Date.parse(message.receivedDateTime ?? "");
	if (!Number.isFinite(at)) {
		throw new MailboxError(
			"failed",
			`Graph ${operation} answered an unreadable receivedDateTime`,
		);
	}
	return at;
}

function oldestFirst(messages: FoundMailMessage[]): FoundMailMessage[] {
	return [...messages].sort((a, b) => a.receivedAt - b.receivedAt);
}

function folderMessagesUrl(folder: string | null): string {
	return folder === null
		? `${OUTLOOK_GRAPH_ME}/messages`
		: `${OUTLOOK_GRAPH_ME}/mailFolders/${encodeURIComponent(folder)}/messages`;
}

/** Returns Unix epoch ms `at` as an OData instant, to the second (`2026-12-17T09:00:00Z`). */
function graphInstant(at: number): string {
	return new Date(Math.floor(at / 1000) * 1000)
		.toISOString()
		.replace(/\.\d{3}Z$/, "Z");
}

/**
 * Returns `params` as a query string, the values encoded with `encodeURIComponent` and the `$` of the names kept.
 * `URLSearchParams` writes a space as `+`, which not every Graph API reads as a space in `$filter` and `$search`.
 */
function odataQuery(params: Record<string, string>): string {
	return Object.entries(params)
		.map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
		.join("&");
}

/** Returns the next page of `list`, or `null` when there is none or it is not on Graph, where the token is not sent. */
function nextLink(list: GraphList<unknown>): string | null {
	const next = list["@odata.nextLink"];
	return typeof next === "string" && next.startsWith(`${OUTLOOK_GRAPH_ME}/`)
		? next
		: null;
}

function failureOf(status: number, call: GraphCall): MailboxFailure {
	if (status === 401) {
		return "unauthorized";
	}
	if (status === 403) {
		return call.scopeMissing;
	}
	if (status === 429) {
		return "rateLimited";
	}
	return "failed";
}

/** Returns Graph's error code of a refusal, when it is a plain code; its message may quote the mail and is never read. */
async function errorCode(response: Response): Promise<string | null> {
	const body = (await response.json().catch(() => null)) as {
		error?: { code?: unknown };
	} | null;
	const code = body?.error?.code;
	return typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code)
		? code
		: null;
}

/** Reads `Retry-After` (seconds, or an HTTP date) as milliseconds from `now`; `null` when it is absent or unreadable. */
export function retryAfterMs(value: string | null, now: number): number | null {
	const text = value?.trim() ?? "";
	if (text === "") {
		return null;
	}
	if (/^\d+$/.test(text)) {
		return Number(text) * 1000;
	}
	const at = Date.parse(text);
	return Number.isFinite(at) ? Math.max(0, at - now) : null;
}
