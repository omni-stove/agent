import { afterEach, describe, expect, it, vi } from "vitest";
import { GMAIL_READONLY_SCOPE } from "../google/gmail";
import { MailboxError } from "../mail-replies/errors";
import type { MailboxLinks } from "../mail-replies/mailboxes";
import type {
	Mailbox,
	MailProvider,
	MailSearch,
	MailSearchResult,
} from "../mail-replies/types";
import type { ChatUser } from "../types";
import { bookingGoogleGrants } from "./google";
import {
	type BookingMailConfirmation,
	bookingMailboxesOver,
	searchableBookingMailboxes,
} from "./mailbox";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };

const NOW = Date.parse("2026-12-17T12:00:00Z");
const PRESSED = NOW - 2 * 60 * 60 * 1000;
const QUERY = {
	from: "tablecheck.com",
	after: PRESSED,
	keywords: ["R-123456"],
};

afterEach(() => {
	vi.restoreAllMocks();
});

/** Alice's links: her Google link holds `google` (none when `null`), her Microsoft link `microsoft`. */
function links(options: {
	google?: string | null;
	microsoft?: string | null;
	imap?: boolean;
}): MailboxLinks {
	const google = options.google ?? null;
	const microsoft = options.microsoft ?? null;
	return {
		google: {
			find: vi.fn(async () =>
				google === null
					? null
					: { googleEmail: "alice@example.com", scopes: google },
			),
		},
		accounts: {
			microsoftScopes: vi.fn(async () => microsoft),
			hasImapAccount: vi.fn(async () => options.imap ?? false),
		},
	};
}

function found(
	id: string,
	receivedAt: number,
	body = "ご予約ありがとうございます。予約番号 R-123456",
): MailSearchResult {
	return {
		id,
		threadId: `thread-${id}`,
		subject: "ご予約の確認",
		from: "TableCheck <noreply@tablecheck.com>",
		receivedAt,
		body,
		bodyTruncated: false,
	};
}

/** A mailbox whose `find` answers `answer`; its other methods are not used here. */
function mailbox(answer: () => Promise<MailSearchResult[]>) {
	const unused = async (): Promise<never> => {
		throw new Error("not used here");
	};
	const find = vi.fn(async (_user: ChatUser, _input: MailSearch) => answer());
	const box: Mailbox = {
		readThread: unused,
		newMessages: unused,
		find,
		saveReplyDraft: unused,
		findReplyDraft: unused,
		messageUrl: unused,
	};
	return { box, find };
}

function setup(options: {
	links: MailboxLinks;
	gmail?: () => Promise<BookingMailConfirmation | null>;
	outlook?: () => Promise<MailSearchResult[]>;
	imap?: () => Promise<MailSearchResult[]>;
}) {
	const gmail = vi.fn(
		async (_user: ChatUser, _query: typeof QUERY) =>
			(await options.gmail?.()) ?? null,
	);
	const outlook = mailbox(options.outlook ?? (async () => []));
	const imap = mailbox(options.imap ?? (async () => []));
	const boxes: Record<Exclude<MailProvider, "gmail">, Mailbox> = {
		outlook: outlook.box,
		imap: imap.box,
	};
	const mailboxes = bookingMailboxesOver({
		links: options.links,
		mailboxes: (provider) => {
			if (provider === "gmail") {
				throw new Error("Gmail is searched by GoogleGmail");
			}
			return boxes[provider];
		},
		gmail: { findBookingConfirmation: gmail },
		now: () => NOW,
	});
	return { mailboxes, gmail, outlook: outlook.find, imap: imap.find };
}

describe("searchableBookingMailboxes", () => {
	it("検索できる Gmail、メールを読める Outlook、登録した IMAP を数える", async () => {
		expect(
			await searchableBookingMailboxes(
				links({
					google: `openid ${GMAIL_READONLY_SCOPE}`,
					microsoft: "Mail.Read",
					imap: true,
				}),
				alice,
			),
		).toEqual(["gmail", "outlook", "imap"]);
	});

	it("gmail.metadata だけの Google の連携と、メールを読めない Microsoft の連携は数えない", async () => {
		const given = links({
			google: "openid https://www.googleapis.com/auth/gmail.metadata",
			microsoft: "User.Read",
		});

		expect(await searchableBookingMailboxes(given, alice)).toEqual([]);
		expect(given.google.find).toHaveBeenCalledOnce();
		expect(given.accounts?.microsoftScopes).toHaveBeenCalledOnce();
	});
});

describe("bookingMailboxesOver", () => {
	it("Gmail だけなら、今までどおり Gmail を探してその結果を返す", async () => {
		const t = setup({
			links: links({ google: GMAIL_READONLY_SCOPE }),
			gmail: async () => ({
				messageId: "18c0ffee",
				subject: "ご予約の確認",
				excerpt: "予約番号 R-123456",
				receivedAt: PRESSED + 60_000,
				provider: "gmail",
			}),
		});

		const result = await t.mailboxes.findBookingConfirmation(alice, QUERY);

		expect(t.gmail).toHaveBeenCalledExactlyOnceWith(alice, QUERY);
		expect(t.outlook).not.toHaveBeenCalled();
		expect(t.imap).not.toHaveBeenCalled();
		expect(result).toEqual({
			messageId: "18c0ffee",
			subject: "ご予約の確認",
			excerpt: "予約番号 R-123456",
			receivedAt: PRESSED + 60_000,
			provider: "gmail",
		});
	});

	it("Outlook だけなら、差出人・予約番号・押した日からの日数で探し、押した後に届いたものを返す", async () => {
		const t = setup({
			links: links({ microsoft: "Mail.Read" }),
			outlook: async () => [
				found("old", PRESSED - 60 * 60 * 1000),
				found("new", PRESSED + 5 * 60 * 1000),
			],
		});

		const result = await t.mailboxes.findBookingConfirmation(alice, QUERY);

		expect(t.gmail).not.toHaveBeenCalled();
		expect(t.outlook).toHaveBeenCalledExactlyOnceWith(alice, {
			criteria: { from: ["tablecheck.com"] },
			words: "R-123456",
			days: 1,
		});
		expect(result).toEqual({
			messageId: "new",
			subject: "ご予約の確認",
			excerpt: "ご予約ありがとうございます。予約番号 R-123456",
			receivedAt: PRESSED + 5 * 60 * 1000,
			provider: "outlook",
		});
	});

	it("押す前に届いたメールしか無ければ null", async () => {
		const t = setup({
			links: links({ imap: true }),
			imap: async () => [found("old", PRESSED - 1)],
		});

		expect(await t.mailboxes.findBookingConfirmation(alice, QUERY)).toBeNull();
	});

	it("いくつかのメールボックスで見つかれば、受信日時が新しいものを使う", async () => {
		const t = setup({
			links: links({
				google: GMAIL_READONLY_SCOPE,
				microsoft: "Mail.ReadWrite",
				imap: true,
			}),
			gmail: async () => ({
				messageId: "g1",
				subject: "ご予約の確認",
				excerpt: "",
				receivedAt: PRESSED + 1_000,
				provider: "gmail",
			}),
			outlook: async () => [found("o1", PRESSED + 3_000)],
			imap: async () => [found("i1", PRESSED + 2_000)],
		});

		const result = await t.mailboxes.findBookingConfirmation(alice, QUERY);

		expect(result).toMatchObject({ messageId: "o1", provider: "outlook" });
	});

	it("本文は空白を詰め、長ければ切って抜粋にする", async () => {
		const long = `ご予約\n\n  ありがとうございます ${"あ".repeat(300)}`;
		const t = setup({
			links: links({ imap: true }),
			imap: async () => [found("i1", PRESSED + 1_000, long)],
		});

		const result = await t.mailboxes.findBookingConfirmation(alice, QUERY);

		expect(result?.excerpt.startsWith("ご予約 ありがとうございます あ")).toBe(
			true,
		);
		expect(result?.excerpt).toHaveLength(201);
		expect(result?.excerpt.endsWith("…")).toBe(true);
	});

	it("1 つが失敗しても、ほかで見つかればそれを返す", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const t = setup({
			links: links({ google: GMAIL_READONLY_SCOPE, microsoft: "Mail.Read" }),
			gmail: async () => {
				throw new Error("Gmail down");
			},
			outlook: async () => [found("o1", PRESSED + 1_000)],
		});

		const result = await t.mailboxes.findBookingConfirmation(alice, QUERY);

		expect(result).toMatchObject({ messageId: "o1", provider: "outlook" });
		expect(error).toHaveBeenCalledOnce();
	});

	it("どこでも見つからず、失敗したものがあれば投げる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const t = setup({
			links: links({ microsoft: "Mail.Read", imap: true }),
			outlook: async () => {
				throw new MailboxError("rateLimited", "429");
			},
		});

		await expect(
			t.mailboxes.findBookingConfirmation(alice, QUERY),
		).rejects.toBeInstanceOf(AggregateError);
	});

	it("連携が消えたか読む権限を失ったメールボックスは、見つからなかったことにする", async () => {
		const t = setup({
			links: links({ microsoft: "Mail.Read", imap: true }),
			outlook: async () => {
				throw new MailboxError("readScopeMissing", "403");
			},
			imap: async () => {
				throw new MailboxError("notLinked", "gone");
			},
		});

		expect(await t.mailboxes.findBookingConfirmation(alice, QUERY)).toBeNull();
	});

	it("探せるメールボックスが無ければ、どれも呼ばずに null", async () => {
		const t = setup({ links: links({ google: "openid email" }) });

		expect(await t.mailboxes.findBookingConfirmation(alice, QUERY)).toBeNull();
		expect(await t.mailboxes.canSearch(alice)).toBe(false);
		expect(t.gmail).not.toHaveBeenCalled();
		expect(t.outlook).not.toHaveBeenCalled();
		expect(t.imap).not.toHaveBeenCalled();
	});

	it("探せない問い合わせは、メールボックスを読む前に RangeError で断る", async () => {
		const given = links({ microsoft: "Mail.Read" });
		const t = setup({ links: given });

		await expect(
			t.mailboxes.findBookingConfirmation(alice, { ...QUERY, keywords: [" "] }),
		).rejects.toBeInstanceOf(RangeError);
		expect(given.google.find).not.toHaveBeenCalled();
		expect(t.outlook).not.toHaveBeenCalled();
	});
});

describe("bookingGoogleGrants", () => {
	it("メールは探せるメールボックスがあるかで、カレンダーは Google の連携の権限で決める", async () => {
		const t = setup({ links: links({ microsoft: "Mail.Read" }) });
		const noGoogle = bookingGoogleGrants(
			{ find: async () => null },
			t.mailboxes,
		);
		const calendarOnly = bookingGoogleGrants(
			{
				find: async () => ({
					googleEmail: "alice@example.com",
					scopes: "https://www.googleapis.com/auth/calendar.events",
				}),
			},
			{ canSearch: async () => false },
		);

		expect(await noGoogle.grants(alice)).toEqual({
			mail: true,
			calendar: false,
		});
		expect(await calendarOnly.grants(alice)).toEqual({
			mail: false,
			calendar: true,
		});
	});
});
