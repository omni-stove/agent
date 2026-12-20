import { describe, expect, it } from "vitest";
import {
	addDays,
	dayStart,
	formatDateTime,
	formatDay,
	instantOf,
	parseDay,
	parseTimeZone,
	shiftDate,
} from "./time-zone";

const NEW_YORK = "America/New_York";

describe("parseTimeZone", () => {
	it.each([
		["Asia/Tokyo", "Asia/Tokyo"],
		[" america/new york ", NEW_YORK],
		["utc", "UTC"],
	])("%s を読む", (text, zone) => {
		expect(parseTimeZone(text)).toBe(zone);
	});

	it.each(["", "EST", "+09:00", "Mars/Base", "東京"])(
		"%s は読まない",
		(text) => {
			expect(parseTimeZone(text)).toBeNull();
		},
	);
});

describe("夏時間", () => {
	it("変わる日は 23 時間・25 時間の日として数える", () => {
		const hours = (date: string) => {
			const start = parseDay(date, NEW_YORK) ?? Number.NaN;
			return (addDays(start, 1, NEW_YORK) - start) / 3_600_000;
		};
		expect(hours("2027-03-14")).toBe(23);
		expect(hours("2026-11-01")).toBe(25);
		expect(hours("2026-12-10")).toBe(24);
	});

	it("無い時刻は飛んだ分だけ進め、2 回ある時刻は 1 回目にする", () => {
		expect(
			formatDateTime(
				instantOf(Date.UTC(2027, 2, 14, 2, 30), NEW_YORK),
				NEW_YORK,
			),
		).toBe("2027-03-14T03:30:00-04:00");
		expect(
			formatDateTime(
				instantOf(Date.UTC(2026, 10, 1, 1, 30), NEW_YORK),
				NEW_YORK,
			),
		).toBe("2026-11-01T01:30:00-04:00");
	});
});

describe("日付", () => {
	it("同じ瞬間でも、日はタイムゾーンごとに違う", () => {
		const at = Date.parse("2026-12-10T08:30+09:00");
		expect(formatDay(at, "Asia/Tokyo")).toBe("2026-12-10");
		expect(formatDay(at, NEW_YORK)).toBe("2026-12-09");
		expect(dayStart(at, NEW_YORK)).toBe(Date.parse("2026-12-09T00:00-05:00"));
	});

	it("30 分単位の時差も書く", () => {
		expect(formatDateTime(0, "Asia/Kolkata")).toBe("1970-01-01T05:30:00+05:30");
	});

	it("無い日付は読まない", () => {
		expect(parseDay("2026-02-30", NEW_YORK)).toBeNull();
		expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
	});
});
