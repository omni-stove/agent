import type { MailCriteria } from "./types";

/** The most addresses or domains one of `from` and `to` takes. */
export const MAX_CRITERIA_ADDRESSES = 20;

/** The longest `subject` or `folder`, in characters. */
export const MAX_CRITERIA_TEXT_LENGTH = 200;

/**
 * The folders every mailbox has, which hold most of it: whatever a provider calls them, a criterion of one of these
 * alone narrows nothing.
 */
export type SystemFolder =
	| "inbox"
	| "sent"
	| "drafts"
	| "spam"
	| "trash"
	| "archive"
	| "outbox"
	| "flagged"
	| "important"
	| "other";

/** Why {@link mailCriteriaOf} refused what it was given. */
export type MailCriteriaProblem =
	| { kind: "address"; value: string }
	| { kind: "tooManyAddresses"; max: number }
	| { kind: "tooLong"; field: "subject" | "folder"; max: number };

// The names each provider (and its Japanese interface) gives the folders of SystemFolder, lowercased: Gmail's system
// labels, Outlook's well-known folders and their display names, and the usual IMAP names and special-use flags.
const SYSTEM_FOLDERS: Readonly<Record<string, SystemFolder>> = {
	inbox: "inbox",
	受信トレイ: "inbox",
	受信箱: "inbox",
	受信ボックス: "inbox",
	sent: "sent",
	"sent mail": "sent",
	"sent items": "sent",
	"sent messages": "sent",
	sentitems: "sent",
	送信済み: "sent",
	送信済みメール: "sent",
	送信済みアイテム: "sent",
	draft: "drafts",
	drafts: "drafts",
	下書き: "drafts",
	spam: "spam",
	junk: "spam",
	"junk mail": "spam",
	"junk email": "spam",
	"junk e-mail": "spam",
	junkemail: "spam",
	"bulk mail": "spam",
	迷惑メール: "spam",
	trash: "trash",
	bin: "trash",
	deleted: "trash",
	"deleted items": "trash",
	"deleted messages": "trash",
	deleteditems: "trash",
	ゴミ箱: "trash",
	ごみ箱: "trash",
	削除済みアイテム: "trash",
	archive: "archive",
	archives: "archive",
	all: "archive",
	"all mail": "archive",
	allmail: "archive",
	anywhere: "archive",
	アーカイブ: "archive",
	すべてのメール: "archive",
	outbox: "outbox",
	送信トレイ: "outbox",
	flagged: "flagged",
	starred: "flagged",
	important: "important",
	スター付き: "flagged",
	重要: "important",
	unread: "other",
	read: "other",
	chat: "other",
	chats: "other",
	snoozed: "other",
	scheduled: "other",
	clutter: "other",
	"conversation history": "other",
	conversationhistory: "other",
	msgfolderroot: "other",
	recoverableitemsdeletions: "other",
	searchfolders: "other",
	syncissues: "other",
	スヌーズ中: "other",
	予定: "other",
};

// What a criterion's address or domain may be: plain ASCII, so that it goes into every provider's search as it is.
const ADDRESS =
	/^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const DOMAIN =
	/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/**
 * Returns the {@link SystemFolder} the folder `name` is, by any provider's name of it (`INBOX`, `受信トレイ`,
 * `[Gmail]/Sent Mail`, `\Junk`, `Deleted Items`…), or `null` for a folder the person made.
 */
export function systemFolderOf(name: string): SystemFolder | null {
	const key = name
		.trim()
		.replace(/^\\+/, "")
		.replace(/^\[(gmail|google mail)\]\//i, "")
		.replace(/\s+/g, " ")
		.toLowerCase();
	return Object.hasOwn(SYSTEM_FOLDERS, key)
		? (SYSTEM_FOLDERS[key] ?? null)
		: null;
}

/**
 * Reads what a person asked to be watched or searched into {@link MailCriteria}: each address or domain trimmed and
 * lowercased (`<…>` and a leading `@` dropped), blank values and duplicates left out, and a field left out when it
 * comes to nothing.
 *
 * @returns `{ criteria }`, or `{ problem }` when an address is neither an address nor a domain, `from` or `to` has more
 *   than {@link MAX_CRITERIA_ADDRESSES}, or `subject` or `folder` is longer than {@link MAX_CRITERIA_TEXT_LENGTH}.
 */
export function mailCriteriaOf(input: {
	from?: unknown;
	to?: unknown;
	subject?: unknown;
	folder?: unknown;
}): { criteria: MailCriteria } | { problem: MailCriteriaProblem } {
	const criteria: MailCriteria = {};
	for (const field of ["from", "to"] as const) {
		const values = addressesOf(input[field]);
		if ("problem" in values) {
			return values;
		}
		if (values.addresses.length > 0) {
			criteria[field] = values.addresses;
		}
	}
	for (const field of ["subject", "folder"] as const) {
		const raw = input[field];
		const value =
			typeof raw === "string"
				? (field === "subject" ? raw.replaceAll('"', " ") : raw)
						.replace(/\s+/g, " ")
						.trim()
				: "";
		if ([...value].length > MAX_CRITERIA_TEXT_LENGTH) {
			return {
				problem: { kind: "tooLong", field, max: MAX_CRITERIA_TEXT_LENGTH },
			};
		}
		if (value !== "") {
			criteria[field] = value;
		}
	}
	return { criteria };
}

/**
 * Tells whether `criteria` keep to a part of the mailbox: whether every mail they match has to come from or go to the
 * addresses or domains given, or have the subject given, or be in a folder the person made. Criteria that are empty,
 * or name only a folder every mailbox has (the inbox, sent mail, spam, the archive… by any provider's name), match
 * most of a mailbox and do not.
 *
 * @example
 *   narrowsMailbox({ to: ["support@example.com"] }); // true
 *   narrowsMailbox({ folder: "受信トレイ" }); // false
 */
export function narrowsMailbox(criteria: MailCriteria): boolean {
	if ((criteria.from?.length ?? 0) > 0 || (criteria.to?.length ?? 0) > 0) {
		return true;
	}
	if ((criteria.subject?.trim() ?? "") !== "") {
		return true;
	}
	const folder = criteria.folder?.trim() ?? "";
	return folder !== "" && systemFolderOf(folder) === null;
}

/**
 * Returns `criteria` as one line for a post or the model, e.g. `from:a@example.com,example.jp subject:"見積"`, or `-`
 * when they are empty.
 */
export function describeCriteria(criteria: MailCriteria): string {
	const parts: string[] = [];
	if (criteria.from !== undefined && criteria.from.length > 0) {
		parts.push(`from:${criteria.from.join(",")}`);
	}
	if (criteria.to !== undefined && criteria.to.length > 0) {
		parts.push(`to:${criteria.to.join(",")}`);
	}
	if (criteria.subject !== undefined && criteria.subject !== "") {
		parts.push(`subject:"${criteria.subject}"`);
	}
	if (criteria.folder !== undefined && criteria.folder !== "") {
		parts.push(`folder:"${criteria.folder}"`);
	}
	return parts.length === 0 ? "-" : parts.join(" ");
}

/** Whether `a` and `b` match the same mail: the same addresses in any order, the same subject and folder. */
export function sameCriteria(a: MailCriteria, b: MailCriteria): boolean {
	return criteriaKey(a) === criteriaKey(b);
}

/**
 * Reads criteria kept as JSON (`mail_watches.criteria`), keeping only the fields of {@link MailCriteria} with the
 * types they have; anything else reads as `{}`.
 */
export function parseStoredCriteria(json: string): MailCriteria {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return {};
	}
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return {};
	}
	const record = value as Record<string, unknown>;
	const criteria: MailCriteria = {};
	for (const field of ["from", "to"] as const) {
		const list = record[field];
		if (Array.isArray(list)) {
			const strings = list.filter(
				(each): each is string => typeof each === "string" && each !== "",
			);
			if (strings.length > 0) {
				criteria[field] = strings;
			}
		}
	}
	for (const field of ["subject", "folder"] as const) {
		const text = record[field];
		if (typeof text === "string" && text !== "") {
			criteria[field] = text;
		}
	}
	return criteria;
}

/** Returns `criteria` as the JSON kept in `mail_watches.criteria`, its fields in a fixed order. */
export function storedCriteria(criteria: MailCriteria): string {
	const kept: MailCriteria = {};
	if (criteria.from !== undefined && criteria.from.length > 0) {
		kept.from = criteria.from;
	}
	if (criteria.to !== undefined && criteria.to.length > 0) {
		kept.to = criteria.to;
	}
	if (criteria.subject !== undefined && criteria.subject !== "") {
		kept.subject = criteria.subject;
	}
	if (criteria.folder !== undefined && criteria.folder !== "") {
		kept.folder = criteria.folder;
	}
	return JSON.stringify(kept);
}

function criteriaKey(criteria: MailCriteria): string {
	const sorted = (list: string[] | undefined) =>
		[...new Set((list ?? []).map((each) => each.toLowerCase()))].sort();
	return JSON.stringify([
		sorted(criteria.from),
		sorted(criteria.to),
		criteria.subject?.trim() ?? "",
		criteria.folder?.trim().toLowerCase() ?? "",
	]);
}

function addressesOf(
	raw: unknown,
): { addresses: string[] } | { problem: MailCriteriaProblem } {
	if (raw === undefined || raw === null) {
		return { addresses: [] };
	}
	const list = Array.isArray(raw) ? raw : [raw];
	const addresses: string[] = [];
	for (const entry of list) {
		const text = typeof entry === "string" ? entry : String(entry);
		const value = text
			.trim()
			.replace(/^<(.*)>$/, "$1")
			.replace(/^@/, "")
			.trim()
			.toLowerCase();
		if (value === "") {
			continue;
		}
		if (!ADDRESS.test(value) && !DOMAIN.test(value)) {
			return { problem: { kind: "address", value: text.trim() } };
		}
		if (!addresses.includes(value)) {
			addresses.push(value);
		}
	}
	if (addresses.length > MAX_CRITERIA_ADDRESSES) {
		return {
			problem: { kind: "tooManyAddresses", max: MAX_CRITERIA_ADDRESSES },
		};
	}
	return { addresses };
}
