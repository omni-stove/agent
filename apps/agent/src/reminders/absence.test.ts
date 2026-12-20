import { describe, expect, it } from "vitest";
import type { BusyInterval } from "../google/calendar";
import { absenceWindow, judgeAbsence, judgeSharedAbsence } from "./absence";

// 2026-12-01 is a Tuesday; 2026-12-05 and 06 are the weekend.
const jst = (iso: string) => Date.parse(`${iso}+09:00`);
const busy = (start: string, end: string): BusyInterval => ({
	start: jst(start),
	end: jst(end),
});
/** An all-day event from `first` through `last`, as freeBusy reports it for a calendar in JST. */
const allDay = (first: string, last: string): BusyInterval => ({
	start: jst(`${first}T00:00`),
	end: jst(`${last}T00:00`) + 24 * 60 * 60 * 1000,
});

const handoverUntil = (day: string) =>
	`${day}まで不在らしい。引き継ぐなら『@誰々 に引き継いで』と返信`;

/** Judges for a Japanese thread. */
const judge = (input: Parameters<typeof judgeAbsence>[0]) =>
	judgeAbsence(input, "ja");

describe("judgeAbsence", () => {
	it("会議で埋まっただけの日は不在にならない", () => {
		const judgement = judge({
			busy: [
				busy("2026-12-01T09:00", "2026-12-01T12:00"),
				busy("2026-12-01T13:00", "2026-12-01T18:00"),
				busy("2026-12-02T09:00", "2026-12-02T17:30"),
			],
			dueAt: jst("2026-12-01T10:00"),
			now: jst("2026-12-01T10:00"),
		});
		expect(judgement).toEqual({ postponeTo: null, handover: null });
	});

	it("終日の予定がある日は、次の営業日の 9:00 に延びる", () => {
		const judgement = judge({
			busy: [allDay("2026-12-01", "2026-12-01")],
			dueAt: jst("2026-12-01T10:00"),
			now: jst("2026-12-01T10:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-02T09:00"),
			handover: null,
		});
	});

	it("業務時間だけを覆う予定でも不在になる", () => {
		const judgement = judge({
			busy: [busy("2026-12-01T09:00", "2026-12-01T18:00")],
			dueAt: jst("2026-12-01T15:00"),
			now: jst("2026-12-01T08:00"),
		});
		expect(judgement.postponeTo).toBe(jst("2026-12-02T09:00"));
	});

	it("業務時間を少しでも残す予定では延びない", () => {
		const judgement = judge({
			busy: [busy("2026-12-01T09:00", "2026-12-01T17:59")],
			dueAt: jst("2026-12-01T15:00"),
			now: jst("2026-12-01T08:00"),
		});
		expect(judgement.postponeTo).toBeNull();
	});

	it("週末をまたぐ不在のときは、明けた月曜の 9:00 JST になる", () => {
		const judgement = judge({
			busy: [allDay("2026-12-03", "2026-12-04")],
			dueAt: jst("2026-12-04T10:00"),
			now: jst("2026-12-04T10:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-07T09:00"),
			handover: null,
		});
	});

	it("予定時刻の日に不在でなければ、その後の不在があっても延ばさない", () => {
		const judgement = judge({
			busy: [allDay("2026-12-02", "2026-12-04")],
			dueAt: jst("2026-12-01T15:00"),
			now: jst("2026-12-01T15:00"),
		});
		expect(judgement).toEqual({ postponeTo: null, handover: null });
	});

	it("続けて入った終日の予定は、明けるまでまとめて延ばす", () => {
		const judgement = judge({
			busy: [
				allDay("2026-12-01", "2026-12-01"),
				allDay("2026-12-02", "2026-12-02"),
			],
			dueAt: jst("2026-12-01T10:00"),
			now: jst("2026-12-01T09:30"),
		});
		expect(judgement.postponeTo).toBe(jst("2026-12-03T09:00"));
	});

	it("今日から2営業日の不在では、最後の日を添えて引き継ぎを提案する", () => {
		const judgement = judge({
			busy: [allDay("2026-12-01", "2026-12-02")],
			dueAt: jst("2026-12-01T10:00"),
			now: jst("2026-12-01T10:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-03T09:00"),
			handover: handoverUntil("2026年12月2日(水)"),
		});
	});

	it("週末をまたいで2営業日以上なら、明けた日の前の営業日までと書く", () => {
		const judgement = judge({
			busy: [allDay("2026-12-03", "2026-12-07")],
			dueAt: jst("2026-12-03T10:00"),
			now: jst("2026-12-03T10:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-08T09:00"),
			handover: handoverUntil("2026年12月7日(月)"),
		});
	});

	it("不在が今日からでなければ、2営業日以上でも提案しない", () => {
		const judgement = judge({
			busy: [allDay("2026-12-03", "2026-12-04")],
			dueAt: jst("2026-12-03T10:00"),
			now: jst("2026-12-01T15:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-07T09:00"),
			handover: null,
		});
	});

	it("土曜に判定すれば、月曜からの不在を今日からとして数える", () => {
		const judgement = judge({
			busy: [allDay("2026-12-07", "2026-12-08")],
			dueAt: jst("2026-12-07T09:00"),
			now: jst("2026-12-05T12:00"),
		});
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-09T09:00"),
			handover: handoverUntil("2026年12月8日(火)"),
		});
	});

	it("14日先より後は調べず、そこで不在が明けたものとする", () => {
		const judgement = judge({
			busy: [allDay("2026-12-01", "2027-01-08")],
			dueAt: jst("2026-12-01T10:00"),
			now: jst("2026-12-01T10:00"),
		});
		// 12-15 (Tuesday) closes at 18:00, past 14 days from 12-01 10:00.
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-15T09:00"),
			handover: handoverUntil("2026年12月14日(月)"),
		});
	});

	it("英語のスレッドには、英語の日付で引き継ぎを提案する", () => {
		const judgement = judgeAbsence(
			{
				busy: [allDay("2026-12-01", "2026-12-02")],
				dueAt: jst("2026-12-01T10:00"),
				now: jst("2026-12-01T10:00"),
			},
			"en",
		);
		expect(judgement).toEqual({
			postponeTo: jst("2026-12-03T09:00"),
			handover:
				'Away until Wed, Dec 2, 2026. To hand this over, reply "hand it over to @name"',
		});
	});
});

describe("judgeSharedAbsence", () => {
	const dueAt = jst("2026-12-01T10:00");
	const now = jst("2026-12-01T10:00");

	it("全員が不在の日だけを不在として、誰かが戻る営業日の 9:00 に延びる", () => {
		expect(
			judgeSharedAbsence({
				zone: "Asia/Tokyo",
				busy: [
					[allDay("2026-12-01", "2026-12-03")],
					[allDay("2026-12-01", "2026-12-01")],
				],
				dueAt,
				now,
			}),
		).toBe(jst("2026-12-02T09:00"));
	});

	it("予定時刻の日に一人でも居れば延ばさない", () => {
		expect(
			judgeSharedAbsence({
				zone: "Asia/Tokyo",
				busy: [
					[allDay("2026-12-01", "2026-12-03")],
					[busy("2026-12-01T09:00", "2026-12-01T12:00")],
				],
				dueAt,
				now,
			}),
		).toBeNull();
	});

	it("一人だけなら judgeAbsence と同じ日に延びる", () => {
		const busyIntervals = [allDay("2026-12-04", "2026-12-07")];
		const due = jst("2026-12-04T15:00");
		expect(
			judgeSharedAbsence({
				zone: "Asia/Tokyo",
				busy: [busyIntervals],
				dueAt: due,
				now,
			}),
		).toBe(judge({ busy: busyIntervals, dueAt: due, now }).postponeTo);
		expect(
			judgeSharedAbsence({
				zone: "Asia/Tokyo",
				busy: [busyIntervals],
				dueAt: due,
				now,
			}),
		).toBe(jst("2026-12-08T09:00"));
	});

	it("カレンダーを読めた人が一人もいなければ延ばさない", () => {
		expect(
			judgeSharedAbsence({ zone: "Asia/Tokyo", busy: [], dueAt, now }),
		).toBeNull();
	});
});

describe("absenceWindow", () => {
	it("今日の業務時間の始まりから、予定時刻の14日後までを読む", () => {
		expect(
			absenceWindow(jst("2026-12-03T10:00"), jst("2026-12-01T15:00")),
		).toEqual({
			from: jst("2026-12-01T09:00"),
			to: jst("2026-12-17T10:00"),
		});
	});

	it("予定時刻が今日より前なら、予定時刻の日から読む", () => {
		expect(
			absenceWindow(jst("2026-11-30T17:00"), jst("2026-12-01T10:00")),
		).toEqual({
			from: jst("2026-11-30T09:00"),
			to: jst("2026-12-14T17:00"),
		});
	});
});
