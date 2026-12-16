import { describe, expect, it } from "vitest";
import { narrowsMailbox } from "./query";

describe("narrowsMailbox", () => {
	it.each([
		"to:support@example.com",
		"from:tanaka@example.com in:inbox",
		"subject:見積 newer_than:7d",
		"label:サポート",
		"list:users@example.com",
		"in:inbox (from:a@example.com OR from:b@example.com)",
		"{from:a@example.com to:b@example.com}",
		"from:(a@example.com OR b@example.com)",
		'subject:"お問い合わせ" is:unread',
		"deliveredto:support@example.com",
	])("宛先・差出人・件名・ラベルで絞る %s を通す", (query) => {
		expect(narrowsMailbox(query)).toBe(true);
	});

	it.each([
		"",
		"   ",
		"in:inbox",
		"is:unread newer_than:1d",
		"category:primary",
		"to:me",
		"from:*",
		"label:inbox",
		"label:unread",
		"-from:noreply@example.com",
		"-(subject:広告)",
		"in:inbox OR from:a@example.com",
		"from:a@example.com OR in:inbox",
		"{in:inbox from:a@example.com}",
		"見積",
		"from:",
		"-)",
	])("受信箱のほとんどに当たる %s を断る", (query) => {
		expect(narrowsMailbox(query)).toBe(false);
	});
});
