import { describe, expect, it } from "vitest";
import { reminderTimes, withinBusinessHours } from "./schedule";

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
