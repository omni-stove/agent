import type {
	Booking,
	BookingDetails,
	SlotQuery,
} from "@agent/errand-contract";
import { beforeEach, describe, expect, it } from "vitest";
import { PNG } from "../fakes.test-helper";
import {
	partyOption,
	reservePageUrl,
	SELECTORS,
	SiteChangedError,
	seatTypeOf,
	shopSlug,
	slotsFromOptions,
	splitName,
	startsAtOf,
	TableCheckAdapter,
} from "./tablecheck";
import type { SitePage } from "./types";

/** An element of the fake tab: what the adapter reads from it and what it typed into it. */
interface FakeElement {
	value?: string;
	text?: string;
	attrs?: Record<string, string>;
	checked?: boolean;
	hidden?: boolean;
}

interface FakeDialog {
	accept(): Promise<void>;
}

/**
 * A tab whose page is a map from the adapter's selectors to elements. A click or a navigation runs the handler a
 * test set for it, which shows the next page with {@link show}. Only what the adapter calls is implemented.
 */
class FakeTab {
	currentUrl = "about:blank";
	elements = new Map<string, FakeElement[]>();
	onGoto: (url: URL) => void = () => {};
	onClick = new Map<string, () => void>();
	clicks: string[] = [];
	selected = new Map<string, string>();
	dialogAccepted = false;
	#dialog: ((dialog: FakeDialog) => void) | null = null;

	/** Replaces the page with a copy of `elements`, so that what the adapter types stays on this page. */
	show(elements: Record<string, FakeElement[]>) {
		this.elements = new Map(Object.entries(structuredClone(elements)));
	}

	element(selector: string): FakeElement | undefined {
		return this.elements.get(selector)?.[0];
	}

	async goto(url: string) {
		this.currentUrl = url;
		this.onGoto(new URL(url));
		return null;
	}

	url() {
		return this.currentUrl;
	}

	async waitForLoadState() {}

	async screenshot() {
		return PNG;
	}

	once(_event: "dialog", handler: (dialog: FakeDialog) => void) {
		this.#dialog = handler;
	}

	/** What a `window.confirm` on the page does: runs the handler the adapter registered, if any. */
	confirmDialog() {
		const handler = this.#dialog;
		this.#dialog = null;
		handler?.({
			accept: async () => {
				this.dialogAccepted = true;
			},
		});
	}

	locator(selector: string) {
		return new FakeLocator(this, selector, null);
	}

	asPage(): SitePage {
		return this as unknown as SitePage;
	}
}

class FakeLocator {
	constructor(
		readonly tab: FakeTab,
		readonly selector: string,
		readonly index: number | null,
	) {}

	#found(): FakeElement[] {
		const all = this.tab.elements.get(this.selector) ?? [];
		if (this.index === null) {
			return all;
		}
		const one = all[this.index];
		return one === undefined ? [] : [one];
	}

	#one(): FakeElement {
		const one = this.#found()[0];
		if (one === undefined) {
			throw new Error(`no element for ${this.selector}`);
		}
		return one;
	}

	first() {
		return new FakeLocator(this.tab, this.selector, 0);
	}
	async all() {
		return this.#found().map(
			(_, index) => new FakeLocator(this.tab, this.selector, index),
		);
	}
	async count() {
		return this.#found().length;
	}
	async isVisible() {
		const one = this.#found()[0];
		return one !== undefined && one.hidden !== true;
	}
	async waitFor() {
		if (!(await this.isVisible())) {
			throw new Error(`timed out waiting for ${this.selector}`);
		}
	}
	async fill(value: string) {
		this.#one().value = value;
	}
	async selectOption(value: string) {
		this.#one().value = value;
		this.tab.selected.set(this.selector, value);
	}
	async inputValue() {
		return this.#one().value ?? "";
	}
	async dispatchEvent() {}
	async check() {
		this.#one().checked = true;
	}
	async isChecked() {
		return this.#one().checked === true;
	}
	async getAttribute(name: string) {
		return this.#one().attrs?.[name] ?? null;
	}
	async textContent() {
		return this.#one().text ?? null;
	}
	async click() {
		this.#one();
		this.tab.clicks.push(this.selector);
		this.tab.onClick.get(this.selector)?.();
	}
}

const SLUG = "sushi-sato";
const STORE_URL = `https://www.tablecheck.com/ja/shops/${SLUG}/reserve`;
const DATE = "2026-12-24";
const RESERVATION_URL = "https://www.tablecheck.com/ja/reservations/abc123";
const { blockers, reserve, guest, confirm, code, done, cancel } = SELECTORS;

const QUERY: SlotQuery = {
	site: "tablecheck",
	storeUrl: STORE_URL,
	date: DATE,
	timeRange: { from: "18:00", to: "20:00" },
	partySize: 2,
};

const DETAILS: BookingDetails = {
	storeUrl: STORE_URL,
	startsAt: `${DATE}T19:30:00+09:00`,
	partySize: 2,
	name: "山田 太郎",
	phone: "090-0000-0000",
	email: "taro@example.com",
	requests: "えびのアレルギーがある",
};

const BOOKING: Booking = {
	id: "booking-1",
	status: "booked",
	details: DETAILS,
	confirmationNumber: "AB12-3456",
	reason: null,
};

/** The time option for `time` (JST) on {@link DATE}. */
function timeOption(time: string, label = time, disabled = false): FakeElement {
	const epoch = Date.parse(`${DATE}T${time}:00+09:00`) / 1000;
	return {
		text: label,
		attrs: {
			value: String(epoch),
			...(disabled ? { disabled: "" } : {}),
		},
	};
}

/** The booking form, as TableCheck shows it for {@link DATE} and 2 people. */
function reserveForm(times: FakeElement[]): Record<string, FakeElement[]> {
	return {
		[reserve.partySize]: [{ value: "2" }],
		[partyOption(1)]: [{}],
		[partyOption(2)]: [{}],
		[partyOption(3)]: [{}],
		[partyOption(4)]: [{}],
		[reserve.date]: [{ value: DATE }],
		[reserve.time]: [{}],
		[reserve.timeOptions]: [
			{ text: "時間を選択", attrs: { value: "" } },
			...times,
		],
		[reserve.next]: [{}],
	};
}

const GUEST_FORM: Record<string, FakeElement[]> = {
	[guest.lastName]: [{}],
	[guest.firstName]: [{}],
	[guest.phone]: [{}],
	[guest.email]: [{}],
	[guest.requests]: [{}],
	[guest.agreements]: [{ checked: false }],
	[guest.toConfirm]: [{}],
};

const CONFIRM_PAGE: Record<string, FakeElement[]> = {
	[confirm.submit]: [{}],
};

const DONE_PAGE: Record<string, FakeElement[]> = {
	[done.number]: [{ text: "予約番号： AB12-3456 " }],
	[done.reservationLink]: [{ attrs: { href: "/ja/reservations/abc123" } }],
};

const CODE_PAGE: Record<string, FakeElement[]> = {
	[code.input]: [{}],
	[code.destination]: [{ text: " 090-****-0000 " }],
	[code.submit]: [{}],
};

let tab: FakeTab;
let adapter: TableCheckAdapter;

/** Makes {@link tab} TableCheck for {@link SLUG}, open at 18:00, 19:30 (counter) and 21:00, full at 19:00. */
function tableCheck() {
	tab.onGoto = (url) => {
		if (url.pathname === `/ja/shops/${SLUG}/reserve`) {
			tab.show(
				reserveForm([
					timeOption("18:00"),
					timeOption("19:00", "19:00", true),
					timeOption("19:30", "19:30（カウンター）"),
					timeOption("21:00"),
				]),
			);
		}
	};
	tab.onClick.set(reserve.next, () => tab.show(GUEST_FORM));
	tab.onClick.set(guest.toConfirm, () => tab.show(CONFIRM_PAGE));
	tab.onClick.set(confirm.submit, () => {
		tab.currentUrl = "https://www.tablecheck.com/ja/shops/sushi-sato/done";
		tab.show(DONE_PAGE);
	});
}

beforeEach(() => {
	tab = new FakeTab();
	adapter = new TableCheckAdapter({ timeoutMs: 100, pollMs: 1 });
	tableCheck();
});

describe("shopSlug and matches", () => {
	it("reads the shop from TableCheck's shop pages, with or without a locale", () => {
		expect(shopSlug(new URL(STORE_URL))).toBe(SLUG);
		expect(shopSlug(new URL("https://www.tablecheck.com/shops/x-y"))).toBe(
			"x-y",
		);
		expect(
			shopSlug(new URL("https://tablecheck.com/zh-CN/shops/abc?x=1")),
		).toBe("abc");
	});

	it("matches no other host, scheme or page", () => {
		const matches = (url: string) => adapter.matches(new URL(url));
		expect(matches("https://example.com/ja/shops/x")).toBe(false);
		expect(matches("http://www.tablecheck.com/ja/shops/x")).toBe(false);
		expect(matches("https://www.tablecheck.com/ja/")).toBe(false);
		expect(matches(STORE_URL)).toBe(true);
	});
});

describe("bookingPageUrl", () => {
	it("chooses the party size, date and time on the shop's booking page", () => {
		const url = new URL(adapter.bookingPageUrl(DETAILS));
		expect(url.origin + url.pathname).toBe(STORE_URL);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			num_people: "2",
			start_date: DATE,
			start_time: "19:30",
		});
	});

	it("falls back to the store URL when it is not a shop page", () => {
		const storeUrl = "https://www.tablecheck.com/ja/";
		expect(adapter.bookingPageUrl({ ...DETAILS, storeUrl })).toBe(storeUrl);
	});
});

describe("startsAtOf", () => {
	it("gives the shop's local time with the offset the value and label imply", () => {
		const jst = timeOption("19:30");
		expect(
			startsAtOf({
				value: jst.attrs?.value ?? null,
				label: "19:30",
				disabled: false,
			}),
		).toBe(`${DATE}T19:30:00+09:00`);
		const honolulu = Date.parse("2026-12-24T19:30:00-10:00") / 1000;
		expect(
			startsAtOf({ value: String(honolulu), label: "19:30", disabled: false }),
		).toBe("2026-12-24T19:30:00-10:00");
	});

	it("puts a time past midnight on the next day", () => {
		const late = Date.parse("2026-12-25T00:30:00+09:00") / 1000;
		expect(
			startsAtOf({ value: String(late), label: "24:30", disabled: false }),
		).toBe("2026-12-25T00:30:00+09:00");
	});

	it("rejects an option that is not an epoch with a time", () => {
		expect(
			startsAtOf({ value: "19:30", label: "19:30", disabled: false }),
		).toBeNull();
		expect(
			startsAtOf({ value: "1798104600", label: "夜", disabled: false }),
		).toBeNull();
	});
});

describe("seatTypeOf and splitName", () => {
	it("reads the seat type after the time", () => {
		expect(seatTypeOf("19:30（カウンター）")).toBe("カウンター");
		expect(seatTypeOf("19:30 - 個室")).toBe("個室");
		expect(seatTypeOf(" 19:30 ")).toBeNull();
	});

	it("splits 氏名 at a half- or full-width space", () => {
		expect(splitName("山田 太郎")).toEqual({ last: "山田", first: "太郎" });
		expect(splitName("山田　太郎")).toEqual({ last: "山田", first: "太郎" });
		expect(splitName("山田")).toEqual({ last: "山田", first: "" });
	});
});

describe("slotsFromOptions", () => {
	it("fails as a changed page on an open option it cannot read", () => {
		expect(() =>
			slotsFromOptions(
				[{ value: "x", label: "19:30", disabled: false }],
				SLUG,
				2,
				"空き枠の取得",
			),
		).toThrow(
			"サイトの画面が変わった（手順: 空き枠の取得、見つからない: 時間の選択肢の時刻（「19:30」））",
		);
	});
});

describe("searchSlots", () => {
	it("opens the booking page for the date and party size and returns the open times in range", async () => {
		const result = await adapter.searchSlots(tab.asPage(), QUERY);

		const url = new URL(tab.currentUrl);
		expect(url.searchParams.get("num_people")).toBe("2");
		expect(url.searchParams.get("start_date")).toBe(DATE);
		expect(result).toEqual({
			kind: "slots",
			slots: [
				{
					startsAt: `${DATE}T18:00:00+09:00`,
					seatType: null,
					bookingUrl: reservePageUrl(SLUG, {
						date: DATE,
						time: "18:00",
						partySize: 2,
					}),
				},
				{
					startsAt: `${DATE}T19:30:00+09:00`,
					seatType: "カウンター",
					bookingUrl: reservePageUrl(SLUG, {
						date: DATE,
						time: "19:30",
						partySize: 2,
					}),
				},
			],
		});
		expect(tab.clicks).toEqual([]);
	});

	it("chooses the party size and date when the page did not take them from the URL", async () => {
		const onGoto = tab.onGoto;
		tab.onGoto = (url) => {
			onGoto(url);
			const party = tab.element(reserve.partySize);
			const date = tab.element(reserve.date);
			if (party !== undefined && date !== undefined) {
				party.value = "1";
				date.value = "";
			}
		};

		await adapter.searchSlots(tab.asPage(), QUERY);

		expect(tab.selected.get(reserve.partySize)).toBe("2");
		expect(tab.element(reserve.date)?.value).toBe(DATE);
	});

	it("returns no slots when the page says the day is full", async () => {
		tab.onGoto = () =>
			tab.show({
				...reserveForm([]),
				[reserve.time]: [],
				[reserve.noSlots]: [{}],
			});

		const result = await adapter.searchSlots(tab.asPage(), QUERY);

		expect(result).toEqual({ kind: "slots", slots: [] });
	});

	it("returns no slots for a party size the form does not offer", async () => {
		const result = await adapter.searchSlots(tab.asPage(), {
			...QUERY,
			partySize: 12,
		});

		expect(result).toEqual({ kind: "slots", slots: [] });
	});

	it("hands off on a CAPTCHA without touching the form", async () => {
		tab.onGoto = () =>
			tab.show({
				...reserveForm([timeOption("19:30")]),
				[blockers.captcha]: [{}],
			});

		const result = await adapter.searchSlots(tab.asPage(), QUERY);

		expect(result).toEqual({
			kind: "handoff",
			reason: "captcha",
			screenshot: PNG,
		});
	});

	it("fails as a changed page, naming the step, when the form is not there", async () => {
		tab.onGoto = () => tab.show({});

		await expect(adapter.searchSlots(tab.asPage(), QUERY)).rejects.toThrow(
			new SiteChangedError("店の予約ページを開く", "人数の選択欄"),
		);
	});
});

describe("fill", () => {
	it("chooses the time, enters the guest and stops on the confirmation page", async () => {
		const result = await adapter.fill(tab.asPage(), DETAILS);

		expect(result).toEqual({ kind: "filled", screenshot: PNG });
		expect(tab.selected.get(reserve.time)).toBe(
			String(Date.parse(DETAILS.startsAt) / 1000),
		);
		expect(tab.clicks).toEqual([reserve.next, guest.toConfirm]);
		expect(tab.element(confirm.submit)).toBeDefined();
	});

	it("enters the guest's details and requests, and checks the agreements", async () => {
		tab.onClick.set(guest.toConfirm, () => {});

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow();

		expect(tab.element(guest.lastName)?.value).toBe("山田");
		expect(tab.element(guest.firstName)?.value).toBe("太郎");
		expect(tab.element(guest.phone)?.value).toBe(DETAILS.phone);
		expect(tab.element(guest.email)?.value).toBe(DETAILS.email);
		expect(tab.element(guest.requests)?.value).toBe(DETAILS.requests);
		expect(tab.element(guest.agreements)?.checked).toBe(true);
	});

	it("fails without going on when the requests have nowhere to go", async () => {
		const withoutRequests = Object.fromEntries(
			Object.entries(GUEST_FORM).filter(([key]) => key !== guest.requests),
		);
		tab.onClick.set(reserve.next, () => tab.show(withoutRequests));

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow(
			new SiteChangedError("予約者情報の入力", "要望の入力欄"),
		);
		expect(tab.clicks).toEqual([reserve.next]);
	});

	it("fails when the time is no longer open", async () => {
		await expect(
			adapter.fill(tab.asPage(), {
				...DETAILS,
				startsAt: `${DATE}T19:00:00+09:00`,
			}),
		).rejects.toThrow(`${DATE} 19:00 の 2 名の枠が予約ページに無い`);
		expect(tab.clicks).toEqual([]);
	});

	it("hands off when the confirmation page asks for a card", async () => {
		tab.onClick.set(guest.toConfirm, () =>
			tab.show({ ...CONFIRM_PAGE, [blockers.payment]: [{}] }),
		);

		const result = await adapter.fill(tab.asPage(), DETAILS);

		expect(result).toEqual({
			kind: "handoff",
			reason: "payment",
			screenshot: PNG,
		});
	});

	it("hands off when the shop asks to log in", async () => {
		tab.onClick.set(reserve.next, () => tab.show({ [blockers.login]: [{}] }));

		const result = await adapter.fill(tab.asPage(), DETAILS);

		expect(result).toMatchObject({ kind: "handoff", reason: "login" });
	});

	it("fails with the site's message when it rejects the details", async () => {
		tab.onClick.set(guest.toConfirm, () =>
			tab.show({
				...GUEST_FORM,
				[guest.error]: [{ text: "電話番号が正しくありません" }],
			}),
		);

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow(
			"予約者情報が受け付けられなかった: 電話番号が正しくありません",
		);
	});
});

describe("submit", () => {
	beforeEach(async () => {
		await adapter.fill(tab.asPage(), DETAILS);
	});

	it("books and reads the reservation number and the booking's page", async () => {
		const result = await adapter.submit(tab.asPage());

		expect(result).toEqual({
			kind: "booked",
			confirmationNumber: "AB12-3456",
			reservationUrl: RESERVATION_URL,
			screenshot: PNG,
		});
		expect(tab.clicks.at(-1)).toBe(confirm.submit);
	});

	it("stops at the code page with where the code went", async () => {
		tab.onClick.set(confirm.submit, () => tab.show(CODE_PAGE));

		const result = await adapter.submit(tab.asPage());

		expect(result).toEqual({
			kind: "needs_code",
			channel: "sms",
			destination: "090-****-0000",
			screenshot: PNG,
		});
	});

	it("does not press the button when a CAPTCHA has appeared", async () => {
		tab.show({ ...CONFIRM_PAGE, [blockers.captcha]: [{}] });

		const result = await adapter.submit(tab.asPage());

		expect(result).toMatchObject({ kind: "handoff", reason: "captcha" });
		expect(tab.clicks).not.toContain(confirm.submit);
	});

	it("fails as a changed page when nothing it knows follows", async () => {
		tab.onClick.set(confirm.submit, () => tab.show({}));

		await expect(adapter.submit(tab.asPage())).rejects.toThrow(
			new SiteChangedError("予約の送信", "予約番号か確認コードの入力欄"),
		);
	});
});

describe("enterCode", () => {
	beforeEach(() => {
		tab.show(CODE_PAGE);
		tab.onClick.set(code.submit, () => {
			const entered = tab.element(code.input)?.value;
			if (entered === "1234") {
				tab.show(DONE_PAGE);
			} else {
				tab.show({
					...CODE_PAGE,
					[code.error]: [{ text: "コードが違います" }],
				});
			}
		});
	});

	it("books with the right code", async () => {
		const result = await adapter.enterCode(tab.asPage(), "1234");

		expect(result).toMatchObject({
			kind: "booked",
			confirmationNumber: "AB12-3456",
		});
	});

	it("asks again for a wrong code", async () => {
		const result = await adapter.enterCode(tab.asPage(), "0000");

		expect(result).toMatchObject({
			kind: "needs_code",
			destination: "090-****-0000",
		});
	});

	it("does not read an earlier wrong code's error as this code's result", async () => {
		tab.show({ ...CODE_PAGE, [code.error]: [{ text: "コードが違います" }] });
		tab.onClick.set(code.submit, () => {
			setTimeout(() => tab.show(DONE_PAGE), 2);
		});

		const result = await adapter.enterCode(tab.asPage(), "1234");

		expect(result).toMatchObject({ kind: "booked" });
	});

	it("asks again when the code page stays as it was", async () => {
		tab.onClick.set(code.submit, () => {});

		const result = await adapter.enterCode(tab.asPage(), "0000");

		expect(result).toMatchObject({ kind: "needs_code" });
	});
});

describe("cancel", () => {
	const BOOKING_PAGE: Record<string, FakeElement[]> = {
		[cancel.number]: [{ text: "AB12-3456" }],
		[cancel.open]: [{}],
	};

	function cancelBooking() {
		return adapter.cancel(tab.asPage(), BOOKING, RESERVATION_URL);
	}

	beforeEach(() => {
		tab.onGoto = (url) => {
			if (url.toString() === RESERVATION_URL) {
				tab.show(BOOKING_PAGE);
			}
		};
		tab.onClick.set(cancel.open, () => {
			tab.confirmDialog();
			if (tab.dialogAccepted) {
				tab.show({ [cancel.confirm]: [{}] });
			}
		});
		tab.onClick.set(cancel.confirm, () => tab.show({ [cancel.done]: [{}] }));
	});

	it("cancels from the booking's page, accepting the site's confirmation", async () => {
		const result = await cancelBooking();

		expect(result).toEqual({ kind: "cancelled", screenshot: PNG });
		expect(tab.currentUrl).toBe(RESERVATION_URL);
		expect(tab.clicks).toEqual([cancel.open, cancel.confirm]);
	});

	it("takes a booking already cancelled as cancelled", async () => {
		tab.onGoto = () => tab.show({ [cancel.done]: [{}] });

		const result = await cancelBooking();

		expect(result).toEqual({ kind: "cancelled", screenshot: PNG });
		expect(tab.clicks).toEqual([]);
	});

	it("presses nothing on a page for another reservation number", async () => {
		tab.onGoto = () =>
			tab.show({ ...BOOKING_PAGE, [cancel.number]: [{ text: "ZZ99-0000" }] });

		await expect(cancelBooking()).rejects.toThrow("ZZ99-0000");
		expect(tab.clicks).toEqual([]);
	});

	it("fails without the booking's page", async () => {
		await expect(adapter.cancel(tab.asPage(), BOOKING, null)).rejects.toThrow(
			"確認メールのリンクから取り消す必要がある",
		);
		expect(tab.currentUrl).toBe("about:blank");
	});
});
