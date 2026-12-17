import { describe, expect, it } from "vitest";
import {
	describeCriteria,
	MAX_CRITERIA_ADDRESSES,
	mailCriteriaOf,
	narrowsMailbox,
	parseStoredCriteria,
	sameCriteria,
	storedCriteria,
	systemFolderOf,
} from "./criteria";
import type { MailCriteria } from "./types";

describe("narrowsMailbox", () => {
	it.each<MailCriteria>([
		{ to: ["support@example.com"] },
		{ from: ["tanaka@example.com"], folder: "INBOX" },
		{ from: ["customer.example.com"] },
		{ subject: "見積" },
		{ folder: "サポート" },
		{ folder: "INBOX/Support" },
		{ from: ["a@example.com", "b@example.com"], folder: "受信トレイ" },
	])("宛先・差出人・件名・自分で作ったフォルダで絞る %j を通す", (criteria) => {
		expect(narrowsMailbox(criteria)).toBe(true);
	});

	it.each<MailCriteria>([
		{},
		{ from: [], to: [] },
		{ subject: "   " },
		{ folder: "inbox" },
		{ folder: "INBOX" },
		{ folder: "受信トレイ" },
		{ folder: "Sent Items" },
		{ folder: "送信済みアイテム" },
		{ folder: "[Gmail]/Sent Mail" },
		{ folder: "\\Junk" },
		{ folder: "迷惑メール" },
		{ folder: "Deleted Items" },
		{ folder: "アーカイブ" },
		{ folder: "All Mail" },
		{ folder: "starred" },
	])("受信箱のほとんどに当たる %j を断る", (criteria) => {
		expect(narrowsMailbox(criteria)).toBe(false);
	});
});

describe("systemFolderOf", () => {
	it("接続先ごとの名前を同じシステムのフォルダとして読む", () => {
		expect(systemFolderOf("Inbox")).toBe("inbox");
		expect(systemFolderOf("[Google Mail]/Spam")).toBe("spam");
		expect(systemFolderOf("junkemail")).toBe("spam");
		expect(systemFolderOf("ごみ箱")).toBe("trash");
		expect(systemFolderOf("お客様")).toBeNull();
		expect(systemFolderOf("toString")).toBeNull();
	});
});

describe("mailCriteriaOf", () => {
	it("アドレスとドメインを小文字にそろえ、重複と空を除く", () => {
		expect(
			mailCriteriaOf({
				from: [
					"Tanaka@Example.com",
					"@Customer.example.jp",
					"",
					"tanaka@example.com",
				],
				to: "<Support@Example.com>",
				subject: "  お問い合わせ  ",
				folder: "",
			}),
		).toEqual({
			criteria: {
				from: ["tanaka@example.com", "customer.example.jp"],
				to: ["support@example.com"],
				subject: "お問い合わせ",
			},
		});
	});

	it("アドレスでもドメインでもないもの、多すぎるもの、長すぎるものは断る", () => {
		expect(mailCriteriaOf({ to: ["me"] })).toEqual({
			problem: { kind: "address", value: "me" },
		});
		expect(mailCriteriaOf({ from: ["a@b.com) OR (x"] })).toEqual({
			problem: { kind: "address", value: "a@b.com) OR (x" },
		});
		expect(
			mailCriteriaOf({
				from: Array.from(
					{ length: MAX_CRITERIA_ADDRESSES + 1 },
					(_, index) => `a${index}@example.com`,
				),
			}),
		).toEqual({
			problem: { kind: "tooManyAddresses", max: MAX_CRITERIA_ADDRESSES },
		});
		expect(mailCriteriaOf({ subject: "あ".repeat(201) })).toEqual({
			problem: { kind: "tooLong", field: "subject", max: 200 },
		});
	});
});

describe("criteria の保存と比較", () => {
	it("JSON に書いて読み戻し、順番の違うアドレスは同じ条件とみなす", () => {
		const criteria: MailCriteria = {
			to: ["support@example.com", "example.jp"],
			subject: "見積",
		};
		expect(parseStoredCriteria(storedCriteria(criteria))).toEqual(criteria);
		expect(
			sameCriteria(criteria, {
				to: ["example.jp", "support@example.com"],
				subject: "見積",
			}),
		).toBe(true);
		expect(sameCriteria(criteria, { to: ["example.jp"] })).toBe(false);
	});

	it("壊れた JSON や知らない形は空の条件として読む", () => {
		expect(parseStoredCriteria("not json")).toEqual({});
		expect(parseStoredCriteria("[]")).toEqual({});
		expect(parseStoredCriteria('{"from":"a@example.com","subject":3}')).toEqual(
			{},
		);
	});

	it("条件を 1 行で表し、空なら - にする", () => {
		expect(
			describeCriteria({
				from: ["a@example.com", "example.jp"],
				subject: "見積",
				folder: "サポート",
			}),
		).toBe('from:a@example.com,example.jp subject:"見積" folder:"サポート"');
		expect(describeCriteria({})).toBe("-");
	});
});
