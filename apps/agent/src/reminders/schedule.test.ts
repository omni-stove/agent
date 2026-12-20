import { describe, expect, it } from "vitest";
import {
	businessDay,
	dateLabel,
	parseTime,
	reminderTimes,
	timeLabel,
	withinBusinessHours,
} from "./schedule";

const jst = (iso: string) => Date.parse(`${iso}+09:00`);

describe("withinBusinessHours", () => {
	// 2026-12-01 is a Tuesday and 2026-12-04 a Friday.
	const cases: [string, string][] = [
		["2026-12-01T13:15", "2026-12-01T13:15"],
		["2026-12-01T09:00", "2026-12-01T09:00"],
		["2026-12-01T05:00", "2026-12-01T09:00"],
		["2026-12-01T18:00", "2026-12-02T09:00"],
		["2026-12-04T22:00", "2026-12-07T09:00"],
		["2026-12-05T12:00", "2026-12-07T09:00"],
		["2026-12-06T08:00", "2026-12-07T09:00"],
		// 0:30 JST is still the previous day in UTC, so the day must be taken in JST.
		["2026-12-07T00:30", "2026-12-07T09:00"],
	];
	it.each(cases)("%s JST は %s JST に寄せる", (at, expected) => {
		expect(withinBusinessHours(jst(at))).toBe(jst(expected));
	});
});

describe("reminderTimes", () => {
	it("金曜 17:30 JST に出した質問は、1回目が月曜 9:00、2回目が3日後の月曜 17:30 になる", () => {
		const times = reminderTimes(jst("2026-11-27T17:30:00"));
		expect(times).toEqual([
			new Date(jst("2026-11-30T09:00:00")),
			new Date(jst("2026-11-30T17:30:00")),
		]);
	});

	it("平日の昼に出せば、24時間後と3日後をそのまま使う", () => {
		const times = reminderTimes(jst("2026-12-01T10:00:00"));
		expect(times).toEqual([
			new Date(jst("2026-12-02T10:00:00")),
			new Date(jst("2026-12-04T10:00:00")),
		]);
	});

	it("3日後が週末に当たれば次の月曜 9:00 に寄せる", () => {
		const times = reminderTimes(jst("2026-12-02T15:00:00"));
		expect(times).toEqual([
			new Date(jst("2026-12-03T15:00:00")),
			new Date(jst("2026-12-07T09:00:00")),
		]);
	});

	it("2回が同じ時刻に寄るときは、2回目を次の平日の 9:00 にずらす", () => {
		const times = reminderTimes(jst("2026-11-26T18:30:00"));
		expect(times).toEqual([
			new Date(jst("2026-11-30T09:00:00")),
			new Date(jst("2026-12-01T09:00:00")),
		]);
	});
});

describe("parseTime", () => {
	const cases: [string, number][] = [
		["2026-12-08", jst("2026-12-08T09:00")],
		["2026-12-08T14:30", jst("2026-12-08T14:30")],
		["2026-12-08 14:30:15", jst("2026-12-08T14:30:15")],
		["2026-12-08T05:30Z", jst("2026-12-08T14:30")],
		["2026-12-08T14:30+09:00", jst("2026-12-08T14:30")],
		["2026-12-08T00:30-05:00", jst("2026-12-08T14:30")],
	];
	it.each(cases)("%s を読む", (text, expected) => {
		expect(parseTime(text, "Asia/Tokyo")).toBe(expected);
	});

	it.each(["来週", "2026-02-30", "2026-12-08T24:00", "12/8", ""])(
		"%s は読めない",
		(text) => {
			expect(parseTime(text, "Asia/Tokyo")).toBe(null);
		},
	);
});

describe("timeLabel", () => {
	it("JST の日付・曜日・時刻で書く", () => {
		expect(timeLabel(jst("2026-12-07T09:00"), "ja", "Asia/Tokyo")).toBe(
			"2026年12月7日(月) 9:00",
		);
		expect(timeLabel(Date.parse("2026-12-07T15:05Z"), "ja", "Asia/Tokyo")).toBe(
			"2026年12月8日(火) 0:05",
		);
	});

	it("英語では曜日・月・日・年の順に書き、JST と添える", () => {
		expect(timeLabel(Date.parse("2026-12-07T15:05Z"), "en", "Asia/Tokyo")).toBe(
			"Tue, Dec 8, 2026, 0:05 JST",
		);
	});
});

describe("dateLabel", () => {
	it("JST の日付と曜日だけを書く", () => {
		expect(dateLabel(Date.parse("2026-12-07T15:05Z"), "ja", "Asia/Tokyo")).toBe(
			"2026年12月8日(火)",
		);
		expect(dateLabel(jst("2027-01-03T09:00"), "en", "Asia/Tokyo")).toBe(
			"Sun, Jan 3, 2027",
		);
	});
});

describe("businessDay", () => {
	const cases: [string, string][] = [
		["2026-12-01T13:15", "2026-12-01T09:00"],
		["2026-12-01T20:00", "2026-12-01T09:00"],
		// 0:30 JST is still the previous day in UTC, so the day must be taken in JST.
		["2026-12-02T00:30", "2026-12-02T09:00"],
		["2026-12-05T12:00", "2026-12-07T09:00"],
		["2026-12-06T23:59", "2026-12-07T09:00"],
	];
	it.each(cases)("%s JST の営業日は %s JST に始まる", (at, opens) => {
		expect(businessDay(jst(at))).toEqual({
			opens: jst(opens),
			closes: jst(opens) + 9 * 60 * 60 * 1000,
		});
	});
});
