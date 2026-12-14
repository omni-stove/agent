import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	BookingFlow,
	CODE_WAIT_MS,
	CONFIRMING_WATCHDOG_MS,
	RETENTION_MS,
} from "./booking-flow";
import {
	DETAILS,
	deferred,
	FakeBrowsers,
	FakeStore,
	fakeAdapter,
	PNG,
	RESERVATION_URL,
	slotAt,
} from "./fakes.test-helper";
import { SiteChangedError } from "./sites/tablecheck";
import type { SiteCancelResult, SiteSubmitResult } from "./sites/types";

const CODE_EXPIRED_REASON =
	"確認コードの期限切れ（10 分以内に入力されなかった）";
const START = Date.parse("2026-12-01T09:00:00+09:00");
const VISIT = Date.parse(DETAILS.startsAt);
const ID = "booking-1";
const BOOKED: SiteSubmitResult = {
	kind: "booked",
	confirmationNumber: "R-1",
	reservationUrl: RESERVATION_URL,
	screenshot: PNG,
};

let store: FakeStore;
let browsers: FakeBrowsers;
let adapter: ReturnType<typeof fakeAdapter>;
let now: number;

function flow() {
	return new BookingFlow({
		store,
		browsers,
		adapters: [adapter],
		now: () => now,
	});
}

beforeEach(() => {
	store = new FakeStore();
	browsers = new FakeBrowsers();
	adapter = fakeAdapter();
	now = START;
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** Prepares {@link ID} and returns the flow, failing the test unless it is `prepared`. */
async function prepared() {
	const booking = flow();
	const result = await booking.prepare(ID, DETAILS);
	expect(result.kind).toBe("ok");
	return booking;
}

/** Prepares and confirms {@link ID} up to the code page, failing the test unless it is `awaiting_code`. */
async function awaitingCode() {
	adapter.submit.mockResolvedValueOnce({
		kind: "needs_code",
		channel: "sms",
		destination: "090-****-0000",
		screenshot: PNG,
	});
	const booking = await prepared();
	const result = await booking.confirm();
	expect(result.kind).toBe("needs_code");
	return booking;
}

describe("prepare", () => {
	it("fills the form up to the button that books, keeps the slot and closes the browser", async () => {
		const result = await flow().prepare(ID, DETAILS);

		expect(result).toEqual({
			kind: "ok",
			booking: {
				id: ID,
				status: "prepared",
				details: DETAILS,
				confirmationNumber: null,
				reason: null,
			},
			screenshot: PNG,
		});
		expect(adapter.fill).toHaveBeenCalledWith(expect.anything(), DETAILS);
		expect(adapter.submit).not.toHaveBeenCalled();
		expect(store.record?.slot).toEqual({
			startsAt: "2026-12-24T19:30:00+09:00",
			seatType: "カウンター",
		});
		expect(browsers.launches).toEqual([{}]);
		expect(browsers.open()).toEqual([]);
		expect(store.alarmAt).toBeNull();
	});

	it("asks the site only for the booked time", async () => {
		await flow().prepare(ID, DETAILS);

		expect(adapter.searchSlots).toHaveBeenCalledWith(expect.anything(), {
			site: "tablecheck",
			storeUrl: DETAILS.storeUrl,
			date: "2026-12-24",
			timeRange: { from: "19:30", to: "19:30" },
			partySize: 2,
		});
	});

	it("hands off a site no adapter supports, without making a booking or opening a browser", async () => {
		const storeUrl = "https://unknown.example/store";

		const result = await flow().prepare(ID, { ...DETAILS, storeUrl });

		expect(result).toEqual({
			kind: "handoff",
			reason: "unsupported_site",
			url: storeUrl,
			booking: null,
			screenshot: null,
		});
		expect(browsers.launches).toEqual([]);
		expect(store.record).toBeNull();
	});

	it("rejects malformed details before opening a browser", async () => {
		const result = await flow().prepare(ID, {
			...DETAILS,
			startsAt: "2026-12-24 19:30",
		});

		expect(result.kind).toBe("failed");
		expect(result.booking).toBeNull();
		expect(browsers.launches).toEqual([]);
	});

	it("reports a slot that is not open with the day's other slots, leaving the booking prepared", async () => {
		adapter.open = [slotAt("18:00"), slotAt("20:00", "個室")];

		const result = await flow().prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "slot_changed",
			booking: { status: "prepared" },
			alternatives: [slotAt("18:00"), slotAt("20:00", "個室")],
			screenshot: PNG,
		});
		if (result.kind === "slot_changed") {
			expect(result.change).toContain("19:30");
			expect(result.change).toContain("18:00、20:00");
		}
		expect(adapter.fill).not.toHaveBeenCalled();
		expect(browsers.open()).toEqual([]);
	});

	it("hands off with the filled booking page when the site needs a person", async () => {
		adapter.fill.mockResolvedValueOnce({
			kind: "handoff",
			reason: "captcha",
			screenshot: PNG,
		});

		const result = await flow().prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "handoff",
			reason: "captcha",
			url: adapter.bookingPageUrl(DETAILS),
			booking: { status: "handed_off", reason: "CAPTCHA を解く必要がある" },
			screenshot: PNG,
		});
		expect(browsers.open()).toEqual([]);
	});

	it("fails the booking when no browser starts", async () => {
		browsers.failLaunch = true;

		const result = await flow().prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "failed" },
			screenshot: null,
		});
		expect(result.kind === "failed" && result.reason).toContain(
			"concurrency limit reached",
		);
	});

	it("fails the booking with a screenshot when the site does not behave as the adapter expects", async () => {
		adapter.fill.mockRejectedValueOnce(new Error("#guest-name not found"));

		const result = await flow().prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "failed" },
			screenshot: PNG,
		});
		expect(browsers.open()).toEqual([]);
	});

	it("does not make the same booking twice", async () => {
		const booking = await prepared();

		const result = await booking.prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "prepared" },
		});
		expect(adapter.fill).toHaveBeenCalledTimes(1);
	});
});

describe("confirm", () => {
	it("books in a new browser after checking the slot again, and closes it", async () => {
		const booking = await prepared();

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "ok",
			booking: { status: "booked", confirmationNumber: "R-1", reason: null },
			screenshot: PNG,
		});
		expect(adapter.searchSlots).toHaveBeenCalledTimes(2);
		expect(adapter.fill).toHaveBeenCalledTimes(2);
		expect(adapter.submit).toHaveBeenCalledTimes(1);
		expect(browsers.launches).toEqual([{}, { keepAliveMs: CODE_WAIT_MS }]);
		expect(browsers.open()).toEqual([]);
		expect(store.record?.booking.status).toBe("booked");
		expect(store.alarmAt).toBe(VISIT + RETENTION_MS);
	});

	it("keeps the browser for no longer than Browser Run's keep-alive allows", async () => {
		const booking = await prepared();

		await booking.confirm();

		for (const { keepAliveMs } of browsers.launches) {
			expect(keepAliveMs ?? 0).toBeLessThanOrEqual(600_000);
		}
	});

	it("does not submit when the slot was taken since the approval", async () => {
		const booking = await prepared();
		adapter.open = [slotAt("20:00")];

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "slot_changed",
			booking: { status: "prepared" },
			alternatives: [slotAt("20:00")],
			screenshot: PNG,
		});
		expect(adapter.submit).not.toHaveBeenCalled();
		expect(store.record?.booking.status).toBe("prepared");
		expect(browsers.open()).toEqual([]);
		expect(store.alarmAt).toBe(START + RETENTION_MS);
	});

	it("does not submit when the slot's seat type changed since the approval", async () => {
		const booking = await prepared();
		adapter.open = [slotAt("19:30", "テーブル")];

		const result = await booking.confirm();

		expect(result.kind).toBe("slot_changed");
		if (result.kind === "slot_changed") {
			expect(result.change).toContain("カウンター");
			expect(result.change).toContain("テーブル");
		}
		expect(adapter.submit).not.toHaveBeenCalled();
	});

	it("answers a second confirmation during the first with the state, submitting once", async () => {
		const booking = await prepared();
		const held = deferred<SiteSubmitResult>();
		adapter.submit.mockReturnValueOnce(held.promise);

		const first = booking.confirm();
		await vi.waitFor(() => expect(adapter.submit).toHaveBeenCalled());
		const second = await booking.confirm();
		held.resolve(BOOKED);

		expect(second).toMatchObject({
			kind: "unchanged",
			booking: { status: "confirming" },
		});
		expect((await first).kind).toBe("ok");
		expect(adapter.submit).toHaveBeenCalledTimes(1);
	});

	it("answers a confirmation of a booked booking with the state", async () => {
		const booking = await prepared();
		await booking.confirm();

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "unchanged",
			booking: { status: "booked" },
		});
		expect(adapter.submit).toHaveBeenCalledTimes(1);
	});

	it("does not confirm a booking left confirming by an object that went away", async () => {
		await prepared();
		const record = store.record;
		if (record === null) throw new Error("no record");
		store.record = {
			...record,
			booking: { ...record.booking, status: "confirming" },
		};

		const result = await flow().confirm();

		expect(result.kind).toBe("unchanged");
		expect(adapter.submit).not.toHaveBeenCalled();
	});

	it("watches a confirmation in progress with the alarm", async () => {
		const booking = await prepared();
		const held = deferred<SiteSubmitResult>();
		adapter.submit.mockReturnValueOnce(held.promise);

		const result = booking.confirm();
		await vi.waitFor(() => expect(adapter.submit).toHaveBeenCalled());

		expect(store.alarmAt).toBe(START + CONFIRMING_WATCHDOG_MS);
		held.resolve(BOOKED);
		await result;
		expect(store.alarmAt).toBe(VISIT + RETENTION_MS);
	});

	it("keeps the browser and waits for the code when the site asks for one", async () => {
		const booking = await prepared();
		adapter.submit.mockResolvedValueOnce({
			kind: "needs_code",
			channel: "sms",
			destination: "090-****-0000",
			screenshot: PNG,
		});

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "needs_code",
			booking: { status: "awaiting_code" },
			channel: "sms",
			destination: "090-****-0000",
			screenshot: PNG,
		});
		expect(browsers.open()).toEqual(["session-2"]);
		expect(store.record?.session).toEqual({
			id: "session-2",
			expiresAt: START + CODE_WAIT_MS,
		});
		expect(store.alarmAt).toBe(START + CODE_WAIT_MS);
	});

	it("fails without saying it was not booked when the site breaks after the button was pressed", async () => {
		const booking = await prepared();
		adapter.submit.mockRejectedValueOnce(new Error("navigation timeout"));

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "failed" },
			screenshot: PNG,
		});
		expect(result.kind === "failed" && result.reason).toContain(
			"予約が通ったかは",
		);
		expect(browsers.open()).toEqual([]);
	});

	it("fails asking to check the confirmation email, not handing off, when the site's answer cannot be read", async () => {
		const booking = await prepared();
		adapter.submit.mockResolvedValueOnce({ kind: "unsure", screenshot: PNG });

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "failed",
			reason:
				"予約できたか画面から読み取れなかった。確認メールが届いているかを見て確かめる必要がある",
			booking: { status: "failed" },
			screenshot: PNG,
		});
		expect(browsers.open()).toEqual([]);
	});

	it("hands off when the site asks for payment at the button", async () => {
		const booking = await prepared();
		adapter.submit.mockResolvedValueOnce({
			kind: "handoff",
			reason: "payment",
			screenshot: null,
		});

		const result = await booking.confirm();

		expect(result).toMatchObject({
			kind: "handoff",
			reason: "payment",
			url: adapter.bookingPageUrl(DETAILS),
			booking: { status: "handed_off" },
		});
		expect(browsers.open()).toEqual([]);
	});

	it("fails for a booking that does not exist", async () => {
		const result = await flow().confirm();

		expect(result).toMatchObject({ kind: "failed", booking: null });
	});
});

describe("submitCode", () => {
	it("enters the code in the kept browser and books", async () => {
		const booking = await awaitingCode();
		now = START + 5 * 60_000;

		const result = await booking.submitCode(" 1234 ");

		expect(result).toMatchObject({
			kind: "ok",
			booking: { status: "booked", confirmationNumber: "R-1" },
		});
		expect(adapter.enterCode).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: "session-2" }),
			"1234",
		);
		expect(browsers.open()).toEqual([]);
		expect(store.record?.session).toBeNull();
		expect(store.alarmAt).toBe(VISIT + RETENTION_MS);
	});

	it("goes on from a new object, as after the Durable Object was evicted", async () => {
		await awaitingCode();

		const result = await flow().submitCode("1234");

		expect(result.kind).toBe("ok");
	});

	it("asks again for a wrong code, keeping the browser and restarting the wait", async () => {
		const booking = await awaitingCode();
		now = START + 5 * 60_000;

		const result = await booking.submitCode("0000");

		expect(result).toMatchObject({
			kind: "needs_code",
			booking: { status: "awaiting_code" },
		});
		expect(browsers.open()).toEqual(["session-2"]);
		expect(store.record?.session?.expiresAt).toBe(now + CODE_WAIT_MS);
		expect(store.alarmAt).toBe(now + CODE_WAIT_MS);
	});

	it("fails as expired after 10 minutes, closing the kept browser", async () => {
		const booking = await awaitingCode();
		now = START + CODE_WAIT_MS;

		const result = await booking.submitCode("1234");

		expect(result).toMatchObject({
			kind: "failed",
			reason: CODE_EXPIRED_REASON,
			booking: { status: "failed", reason: CODE_EXPIRED_REASON },
		});
		expect(adapter.enterCode).not.toHaveBeenCalled();
		expect(browsers.open()).toEqual([]);
	});

	it("fails when the kept browser has gone", async () => {
		const booking = await awaitingCode();
		await browsers.connect("session-2").then((session) => session.close());

		const result = await booking.submitCode("1234");

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "failed" },
		});
		expect(adapter.enterCode).not.toHaveBeenCalled();
	});

	it("answers a code for a booking that is not waiting for one with the state", async () => {
		const booking = await prepared();

		const result = await booking.submitCode("1234");

		expect(result).toMatchObject({
			kind: "unchanged",
			booking: { status: "prepared" },
		});
	});

	it("answers a second code during the first with the state", async () => {
		const booking = await awaitingCode();
		const held = deferred<SiteSubmitResult>();
		adapter.enterCode.mockReturnValueOnce(held.promise);

		const first = booking.submitCode("1234");
		await vi.waitFor(() => expect(adapter.enterCode).toHaveBeenCalled());
		const second = await booking.submitCode("1234");
		held.resolve(BOOKED);

		expect(second).toMatchObject({
			kind: "unchanged",
			booking: { status: "confirming" },
		});
		expect((await first).kind).toBe("ok");
		expect(adapter.enterCode).toHaveBeenCalledTimes(1);
	});
});

describe("alarm", () => {
	it("fails a booking whose code did not come in 10 minutes, closing the kept browser", async () => {
		await awaitingCode();
		now = START + CODE_WAIT_MS;

		await flow().alarm();

		expect(store.record?.booking).toMatchObject({
			status: "failed",
			reason: CODE_EXPIRED_REASON,
		});
		expect(browsers.open()).toEqual([]);
		expect(store.alarmAt).toBe(now + RETENTION_MS);
	});

	it("waits on when it fires before the code expires", async () => {
		const booking = await awaitingCode();
		await booking.submitCode("0000");
		const expiresAt = store.record?.session?.expiresAt;
		store.alarmAt = null;

		await flow().alarm();

		expect(store.record?.booking.status).toBe("awaiting_code");
		expect(store.alarmAt).toBe(expiresAt);
	});

	it("fails a booking left confirming by an operation that is no longer running", async () => {
		await awaitingCode();
		const record = store.record;
		if (record === null) throw new Error("no record");
		store.record = {
			...record,
			booking: { ...record.booking, status: "confirming" },
		};

		await flow().alarm();

		expect(store.record?.booking.status).toBe("failed");
		expect(browsers.open()).toEqual([]);
	});

	it("leaves a confirmation that is still running alone", async () => {
		const booking = await prepared();
		const held = deferred<SiteSubmitResult>();
		adapter.submit.mockReturnValueOnce(held.promise);
		const result = booking.confirm();
		await vi.waitFor(() => expect(adapter.submit).toHaveBeenCalled());
		now = START + CONFIRMING_WATCHDOG_MS;

		await booking.alarm();

		expect(store.record?.booking.status).toBe("confirming");
		expect(store.alarmAt).toBe(now + CONFIRMING_WATCHDOG_MS);
		held.resolve(BOOKED);
		expect((await result).kind).toBe("ok");
	});
});

describe("deleting ended bookings", () => {
	it("deletes a failed booking 7 days after it failed", async () => {
		adapter.submit.mockResolvedValueOnce({ kind: "unsure", screenshot: PNG });
		const booking = await prepared();
		await booking.confirm();
		expect(store.alarmAt).toBe(START + RETENTION_MS);

		now = START + RETENTION_MS;
		await flow().alarm();

		expect(store.record).toBeNull();
		expect(store.alarmAt).toBeNull();
		expect(await flow().get()).toBeNull();
	});

	it("deletes a cancelled booking 7 days after it was cancelled", async () => {
		const booking = await prepared();
		now = START + 60_000;
		await booking.cancel();

		now = START + 60_000 + RETENTION_MS;
		await flow().alarm();

		expect(store.record).toBeNull();
	});

	it("deletes a handed-off booking 7 days after it was handed off", async () => {
		adapter.fill.mockResolvedValueOnce({
			kind: "handoff",
			reason: "captcha",
			screenshot: PNG,
		});
		await flow().prepare(ID, DETAILS);

		now = START + RETENTION_MS;
		await flow().alarm();

		expect(store.record).toBeNull();
	});

	it("deletes a booked booking 7 days after the visit, not before", async () => {
		const booking = await prepared();
		await booking.confirm();

		now = START + RETENTION_MS;
		await flow().alarm();
		expect(store.record?.booking.status).toBe("booked");
		expect(store.alarmAt).toBe(VISIT + RETENTION_MS);

		now = VISIT + RETENTION_MS;
		await flow().alarm();
		expect(store.record).toBeNull();
	});

	it("deletes a booking left prepared by a changed slot 7 days later", async () => {
		const booking = await prepared();
		adapter.open = [slotAt("20:00")];
		await booking.confirm();

		now = START + RETENTION_MS;
		await flow().alarm();

		expect(store.record).toBeNull();
	});

	it("keeps a prepared booking that waits for its approval", async () => {
		await prepared();

		now = START + RETENTION_MS;
		await flow().alarm();

		expect(store.record?.booking.status).toBe("prepared");
		expect(store.alarmAt).toBeNull();
	});

	it("comes back later when the alarm fires during a cancellation", async () => {
		const booking = await prepared();
		await booking.confirm();
		const held = deferred<SiteCancelResult>();
		adapter.cancel.mockReturnValueOnce(held.promise);
		now = VISIT + RETENTION_MS;
		const cancelling = booking.cancel();
		await vi.waitFor(() => expect(adapter.cancel).toHaveBeenCalled());

		await booking.alarm();

		expect(store.record).not.toBeNull();
		expect(store.alarmAt).toBe(now + CONFIRMING_WATCHDOG_MS);
		held.resolve({ kind: "cancelled", screenshot: PNG });
		await cancelling;
	});
});

describe("cancel", () => {
	it("drops a prepared booking without touching the site", async () => {
		const booking = await prepared();

		const result = await booking.cancel();

		expect(result).toEqual({
			kind: "ok",
			booking: expect.objectContaining({ status: "cancelled" }),
			screenshot: null,
		});
		expect(adapter.cancel).not.toHaveBeenCalled();
		expect(browsers.launches).toHaveLength(1);
	});

	it("drops a booking waiting for its code and closes the kept browser", async () => {
		const booking = await awaitingCode();

		const result = await booking.cancel();

		expect(result).toMatchObject({
			kind: "ok",
			booking: { status: "cancelled" },
		});
		expect(browsers.open()).toEqual([]);
		expect(store.alarmAt).toBe(START + RETENTION_MS);
	});

	it("cancels a booked booking on the site, from the booking's page the site reported", async () => {
		const booking = await prepared();
		await booking.confirm();

		const result = await booking.cancel();

		expect(result).toMatchObject({
			kind: "ok",
			booking: { status: "cancelled", confirmationNumber: "R-1" },
			screenshot: PNG,
		});
		expect(adapter.cancel).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ confirmationNumber: "R-1" }),
			RESERVATION_URL,
		);
		expect(browsers.open()).toEqual([]);
	});

	it("keeps a booked booking booked when cancelling it on the site fails", async () => {
		const booking = await prepared();
		await booking.confirm();
		adapter.cancel.mockRejectedValueOnce(new Error("no cancel button"));

		const result = await booking.cancel();

		expect(result).toMatchObject({
			kind: "failed",
			booking: { status: "booked", confirmationNumber: "R-1" },
			screenshot: PNG,
		});
		expect(store.record?.booking.status).toBe("booked");
		expect(browsers.open()).toEqual([]);
	});

	it("answers a cancellation during the confirmation with the state", async () => {
		const booking = await prepared();
		const held = deferred<SiteSubmitResult>();
		adapter.submit.mockReturnValueOnce(held.promise);

		const confirming = booking.confirm();
		await vi.waitFor(() => expect(adapter.submit).toHaveBeenCalled());
		const result = await booking.cancel();
		held.resolve(BOOKED);

		expect(result).toMatchObject({
			kind: "unchanged",
			booking: { status: "confirming" },
		});
		expect((await confirming).kind).toBe("ok");
	});

	it("answers a cancellation of an ended booking with the state", async () => {
		const booking = await prepared();
		await booking.cancel();

		const result = await booking.cancel();

		expect(result).toMatchObject({
			kind: "unchanged",
			booking: { status: "cancelled" },
		});
	});
});

describe("locale", () => {
	/** Prepares {@link ID} in English and confirms it up to the code page. */
	async function awaitingCodeInEnglish() {
		adapter.submit.mockResolvedValueOnce({
			kind: "needs_code",
			channel: "sms",
			destination: "090-****-0000",
			screenshot: PNG,
		});
		const booking = flow();
		expect((await booking.prepare(ID, DETAILS, "en")).kind).toBe("ok");
		expect((await booking.confirm()).kind).toBe("needs_code");
		return booking;
	}

	it("writes a failed preparation in the caller's language", async () => {
		browsers.failLaunch = true;

		const result = await flow().prepare(ID, DETAILS, "en");

		expect(result).toMatchObject({
			kind: "failed",
			reason: "Could not start a browser: concurrency limit reached",
			booking: {
				status: "failed",
				reason: "Could not start a browser: concurrency limit reached",
			},
		});
	});

	it("writes in Japanese as before when no language is passed", async () => {
		browsers.failLaunch = true;

		const result = await flow().prepare(ID, DETAILS);

		expect(result).toMatchObject({
			kind: "failed",
			reason: "ブラウザを起動できなかった: concurrency limit reached",
		});
	});

	it("writes a site's changed page in the caller's language", async () => {
		adapter.fill.mockRejectedValueOnce(
			new SiteChangedError("guestDetails", "requestsField"),
		);

		const result = await flow().prepare(ID, DETAILS, "en");

		expect(result.kind === "failed" && result.reason).toBe(
			"Could not fill in the booking page: The site's page has changed (step: entering the guest's details; not found: the requests field)",
		);
	});

	it("writes a slot that is not open in the caller's language, keeping the site's seat types", async () => {
		adapter.open = [slotAt("18:00"), slotAt("20:00", "個室")];

		const result = await flow().prepare(ID, DETAILS, "en");

		expect(result.kind === "slot_changed" && result.change).toBe(
			"The 19:30 slot on 2026-12-24 for 2 people is not open (open slots: 18:00, 20:00)",
		);
	});

	it("writes a slot that is not open in Japanese as before when no language is passed", async () => {
		adapter.open = [slotAt("18:00"), slotAt("20:00", "個室")];

		const result = await flow().prepare(ID, DETAILS);

		expect(result.kind === "slot_changed" && result.change).toBe(
			"2026-12-24 19:30 の 2 名の枠が空いていない（空いている枠: 18:00、20:00）",
		);
	});

	it("writes a changed seat type in the booking's language when the confirmation names none", async () => {
		const booking = flow();
		await booking.prepare(ID, DETAILS, "en");
		adapter.open = [slotAt("19:30", "テーブル")];

		const result = await booking.confirm();

		expect(result.kind === "slot_changed" && result.change).toBe(
			'The seating of the 19:30 slot changed from "カウンター" to "テーブル" (open slots: 19:30)',
		);
	});

	it("writes in the confirmation's language over the booking's", async () => {
		const booking = await prepared();
		adapter.open = [];

		const result = await booking.confirm("en");

		expect(result.kind === "slot_changed" && result.change).toBe(
			"The 19:30 slot on 2026-12-24 for 2 people is not open (no other slots are open that day)",
		);
	});

	it("expires a code at the alarm in the language the booking was prepared in", async () => {
		await awaitingCodeInEnglish();
		now = START + CODE_WAIT_MS;

		await flow().alarm();

		expect(store.record?.booking).toMatchObject({
			status: "failed",
			reason:
				"The confirmation code expired (it was not entered within 10 minutes)",
		});
	});

	it("expires a code in the language the code was sent in", async () => {
		await awaitingCode();
		now = START + CODE_WAIT_MS;

		const result = await flow().submitCode("1234", "en");

		expect(result).toMatchObject({
			kind: "failed",
			reason:
				"The confirmation code expired (it was not entered within 10 minutes)",
		});
	});

	it("takes a booking stored without a language as Japanese", async () => {
		await awaitingCodeInEnglish();
		const record = store.record;
		if (record === null) throw new Error("no record");
		delete record.locale;
		now = START + CODE_WAIT_MS;

		await flow().alarm();

		expect(store.record?.booking.reason).toBe(CODE_EXPIRED_REASON);
	});

	it("writes a booking that is not found in the caller's language", async () => {
		expect(await flow().cancel("en")).toMatchObject({
			kind: "failed",
			reason: "The booking was not found",
		});
		expect(await flow().cancel()).toMatchObject({
			kind: "failed",
			reason: "予約が見つからない",
		});
	});
});

describe("get", () => {
	it("returns null before the booking is prepared", async () => {
		expect(await flow().get()).toBeNull();
	});

	it("returns the stored booking", async () => {
		await prepared();

		expect(await flow().get()).toMatchObject({
			id: ID,
			status: "prepared",
		});
	});
});
