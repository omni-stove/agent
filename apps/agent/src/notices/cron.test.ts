import { describe, expect, it } from "vitest";
import {
	type CronRule,
	firesMoreThanHourly,
	nextCronTime,
	parseCron,
} from "./cron";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(
	year: number,
	month: number,
	day: number,
	hour = 0,
	minute = 0,
): number {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

function rule(text: string): CronRule {
	const parsed = parseCron(text);
	if (parsed === null) {
		throw new Error(`${text} did not parse`);
	}
	return parsed;
}

describe("nextCronTime", () => {
	it.each<[string, string, number, number]>([
		[
			"金曜17時を火曜から",
			"0 17 * * 5",
			jst(2026, 12, 8, 10),
			jst(2026, 12, 11, 17),
		],
		[
			"ちょうどその時刻からは次の週",
			"0 17 * * 5",
			jst(2026, 12, 11, 17),
			jst(2026, 12, 18, 17),
		],
		[
			"同じ日の後の時刻",
			"0 9,17 * * *",
			jst(2026, 12, 8, 10),
			jst(2026, 12, 8, 17),
		],
		[
			"平日は金曜の後に月曜へ飛ぶ",
			"0 9 * * 1-5",
			jst(2026, 12, 11, 10),
			jst(2026, 12, 14, 9),
		],
		[
			"31日は30日までの月を飛ばす",
			"0 9 31 * *",
			jst(2026, 11, 15),
			jst(2026, 12, 31, 9),
		],
		[
			"月末から次の31日のある月へ",
			"0 9 31 * *",
			jst(2026, 12, 31, 9),
			jst(2027, 1, 31, 9),
		],
		[
			"年末から元日0時へ",
			"0 0 1 1 *",
			jst(2026, 12, 31, 23, 59),
			jst(2027, 1, 1, 0, 0),
		],
		[
			"大晦日の夜は年をまたいで次の日へ",
			"30 23 * * *",
			jst(2026, 12, 31, 23, 45),
			jst(2027, 1, 1, 23, 30),
		],
		[
			"JST の月曜朝は UTC では日曜でも月曜として読む",
			"30 8 * * 1",
			Date.UTC(2026, 11, 13, 23, 0),
			Date.UTC(2026, 11, 13, 23, 30),
		],
		[
			"欧州の夏時間の切り替わりでも9時のまま",
			"0 9 * * *",
			jst(2027, 3, 27, 12),
			jst(2027, 3, 28, 9),
		],
		[
			"米国の夏時間の切り替わりでも9時のまま",
			"0 9 * * *",
			jst(2027, 3, 14, 10),
			jst(2027, 3, 15, 9),
		],
		[
			"2月29日はうるう年まで待つ",
			"0 9 29 2 *",
			jst(2027, 1, 1),
			jst(2028, 2, 29, 9),
		],
		[
			"日と曜日の両方を指定したらどちらかに当たる日",
			"0 9 13 * 5",
			jst(2026, 12, 1),
			jst(2026, 12, 4, 9),
		],
		["曜日の7は日曜", "0 10 * * 7", jst(2026, 12, 8), jst(2026, 12, 13, 10)],
		[
			"曜日と月は英語の略称でも書ける",
			"0 10 * jan mon",
			jst(2026, 12, 8),
			jst(2027, 1, 4, 10),
		],
		[
			"範囲の刻み",
			"0 8-18/5 * * *",
			jst(2026, 12, 8, 14),
			jst(2026, 12, 8, 18),
		],
	])("%s", (_, text, after, expected) => {
		expect(nextCronTime(rule(text), after, "Asia/Tokyo")).toBe(expected);
	});

	it("秒の途中からでも、その分の後の時刻を返す", () => {
		expect(
			nextCronTime(
				rule("0 17 * * *"),
				jst(2026, 12, 8, 16, 59) + 30_000,
				"Asia/Tokyo",
			),
		).toBe(jst(2026, 12, 8, 17));
	});

	it("一度も来ない日付なら null", () => {
		expect(
			nextCronTime(rule("0 9 31 2 *"), jst(2026, 12, 8), "Asia/Tokyo"),
		).toBeNull();
		expect(
			nextCronTime(rule("0 9 30 2 *"), jst(2026, 12, 8), "Asia/Tokyo"),
		).toBeNull();
	});

	it("定期の時刻を続けて出すと、毎回24時間ずつ進む", () => {
		const daily = rule("0 9 * * *");
		let at = jst(2026, 12, 25, 10);
		const times: number[] = [];
		for (let i = 0; i < 10; i++) {
			at = nextCronTime(daily, at, "Asia/Tokyo") ?? Number.NaN;
			times.push(at);
		}
		for (const [index, time] of times.entries()) {
			expect(time).toBe(jst(2026, 12, 26 + index, 9));
		}
	});
});

describe("parseCron", () => {
	it.each([
		"0 17 * *",
		"0 17 * * 5 2026",
		"60 * * * *",
		"0 24 * * *",
		"0 9 0 * *",
		"0 9 * 13 *",
		"0 9 * * 8",
		"*/0 * * * *",
		"0 9 5-1 * *",
		"0 9 1-2-3 * *",
		"0 9 * * fri/x",
		"a b c d e",
		"",
	])("%j は読めない", (text) => {
		expect(parseCron(text)).toBeNull();
	});

	it("余分な空白は無視する", () => {
		expect(parseCron("  0  17 * *   5 ")).not.toBeNull();
	});
});

describe("firesMoreThanHourly", () => {
	it.each<[string, boolean]>([
		["*/30 * * * *", true],
		["0,30 9 * * *", true],
		["* 9 * * *", true],
		["0 * * * *", false],
		["15 9-17 * * 1-5", false],
		["0 17 * * 5", false],
	])("%s → %s", (text, expected) => {
		expect(firesMoreThanHourly(rule(text))).toBe(expected);
	});
});

describe("nextCronTime の夏時間", () => {
	const NEW_YORK = "America/New_York";
	const instant = (text: string) => Date.parse(text);

	it("夏時間に変わっても、現地の同じ時刻に来る", () => {
		const daily = rule("0 9 * * *");
		expect(nextCronTime(daily, instant("2027-03-13T12:00Z"), NEW_YORK)).toBe(
			instant("2027-03-13T09:00-05:00"),
		);
		expect(nextCronTime(daily, instant("2027-03-13T15:00Z"), NEW_YORK)).toBe(
			instant("2027-03-14T09:00-04:00"),
		);
	});

	it("2 回ある時刻には 1 回だけ来る", () => {
		const daily = rule("30 1 * * *");
		const first = nextCronTime(daily, instant("2026-11-01T03:00Z"), NEW_YORK);
		expect(first).toBe(instant("2026-11-01T01:30-04:00"));
		expect(nextCronTime(daily, first ?? 0, NEW_YORK)).toBe(
			instant("2026-11-02T01:30-05:00"),
		);
	});

	it("曜日は現地の曜日で数える", () => {
		expect(
			nextCronTime(rule("0 20 * * 5"), instant("2026-12-08T00:00Z"), NEW_YORK),
		).toBe(instant("2026-12-11T20:00-05:00"));
	});
});
