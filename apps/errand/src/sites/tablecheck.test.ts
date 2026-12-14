import type {
	Booking,
	BookingDetails,
	SlotQuery,
} from "@agent/errand-contract";
import { beforeEach, describe, expect, it } from "vitest";
import { describeError } from "../capture";
import { PNG } from "../fakes.test-helper";
import {
	ChoiceRequiredError,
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
 * A tab whose page is a map from the adapter's selectors to elements. A click, a choice in a select or a
 * navigation runs the handler a test set for it, which changes the page or shows the next one with {@link show}.
 * Only what the adapter calls is implemented.
 */
class FakeTab {
	currentUrl = "about:blank";
	elements = new Map<string, FakeElement[]>();
	onGoto: (url: URL) => void = () => {};
	onClick = new Map<string, () => void>();
	onSelect = new Map<string, (value: string) => void>();
	clicks: string[] = [];
	selected = new Map<string, string>();
	dialogAccepted = false;
	/** Makes waiting for the page to settle time out, as a page that keeps loading does. */
	loadTimesOut = false;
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

	async waitForLoadState() {
		if (this.loadTimesOut) {
			throw new Error("Timeout 30000ms exceeded.");
		}
	}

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
		this.tab.onSelect.get(this.selector)?.(value);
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
const { blockers, reserve, availability, guest, confirm, code, done, cancel } =
	SELECTORS;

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

/** The epoch value of the time option for `time` (JST) on {@link DATE}. */
function epochOf(time: string): string {
	return String(Date.parse(`${DATE}T${time}:00+09:00`) / 1000);
}

/** The time option for `time` (JST) on {@link DATE}. */
function timeOption(time: string, label = time, disabled = false): FakeElement {
	return {
		text: label,
		attrs: {
			value: epochOf(time),
			...(disabled ? { disabled: "" } : {}),
		},
	};
}

/** The booking page, as TableCheck shows it for {@link DATE} and 2 people before a time is chosen. */
function reserveForm(times: FakeElement[]): Record<string, FakeElement[]> {
	return {
		[reserve.partySize]: [{ value: "2" }],
		[partyOption(1)]: [{}],
		[partyOption(2)]: [{}],
		[partyOption(3)]: [{}],
		[partyOption(4)]: [{}],
		[reserve.date]: [{ value: DATE }],
		[reserve.time]: [{ value: "" }],
		[reserve.timeOptions]: [
			{ text: "-- Select Time --", attrs: { value: "" } },
			...times,
		],
		[guest.lastName]: [{}],
		[guest.firstName]: [{}],
		[guest.phone]: [{}],
		[guest.email]: [{}],
		[guest.requests]: [{}],
		[guest.toConfirm]: [{}],
	};
}

/** Shows `kind` as what the page says about the time just chosen. */
function answer(kind: keyof typeof availability) {
	for (const selector of Object.values(availability)) {
		tab.elements.delete(selector);
	}
	tab.elements.set(availability[kind], [{}]);
}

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

/**
 * Makes {@link tab} TableCheck for {@link SLUG}: its English booking page lists 6:00 PM, 7:00 PM, 7:30 PM and
 * 9:00 PM, of which 7:00 PM is taken.
 */
function tableCheck() {
	tab.onGoto = (url) => {
		if (url.pathname === `/en/shops/${SLUG}/reserve`) {
			tab.show(
				reserveForm([
					timeOption("18:00", "6:00 PM"),
					timeOption("19:00", "7:00 PM"),
					timeOption("19:30", "7:30 PM"),
					timeOption("21:00", "9:00 PM"),
				]),
			);
		}
	};
	tab.onSelect.set(reserve.time, (value) =>
		answer(value === epochOf("19:00") ? "full" : "open"),
	);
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

	it("reads a 12-hour label", () => {
		expect(
			startsAtOf({
				value: epochOf("19:30"),
				label: "7:30 PM",
				disabled: false,
			}),
		).toBe(`${DATE}T19:30:00+09:00`);
		expect(
			startsAtOf({
				value: epochOf("12:00"),
				label: "12:00 PM",
				disabled: false,
			}),
		).toBe(`${DATE}T12:00:00+09:00`);
		const late = Date.parse("2026-12-25T00:30:00+09:00") / 1000;
		expect(
			startsAtOf({ value: String(late), label: "12:30 AM", disabled: false }),
		).toBe("2026-12-25T00:30:00+09:00");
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
		expect(seatTypeOf("7:30 PM")).toBeNull();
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
				"searchSlots",
			),
		).toThrow(
			"サイトの画面が変わった（手順: 空き枠の取得、見つからない: 時間の選択肢の時刻（「19:30」））",
		);
	});

	it("writes the changed page in English for an English caller, keeping the site's label", () => {
		let thrown: unknown;
		try {
			slotsFromOptions(
				[{ value: "x", label: "19:30", disabled: false }],
				SLUG,
				2,
				"searchSlots",
			);
		} catch (error) {
			thrown = error;
		}

		expect(describeError(thrown, "en")).toBe(
			'The site\'s page has changed (step: reading the open slots; not found: the time of the time option "19:30")',
		);
	});
});

describe("searchSlots", () => {
	it("chooses each time in range on the English booking page and returns those the site says are open", async () => {
		const result = await adapter.searchSlots(tab.asPage(), QUERY);

		const url = new URL(tab.currentUrl);
		expect(url.pathname).toBe(`/en/shops/${SLUG}/reserve`);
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
					seatType: null,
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

	it("asks only about the times in range", async () => {
		const asked: string[] = [];
		tab.onSelect.set(reserve.time, (value) => {
			asked.push(value);
			answer("open");
		});

		await adapter.searchSlots(tab.asPage(), {
			...QUERY,
			timeRange: { from: "19:00", to: "19:30" },
		});

		expect(asked).toEqual([epochOf("19:00"), epochOf("19:30")]);
	});

	it("chooses the party size when the page did not take it from the URL", async () => {
		const onGoto = tab.onGoto;
		tab.onGoto = (url) => {
			onGoto(url);
			const party = tab.element(reserve.partySize);
			if (party !== undefined) {
				party.value = "1";
			}
		};

		await adapter.searchSlots(tab.asPage(), QUERY);

		expect(tab.selected.get(reserve.partySize)).toBe("2");
	});

	it("fails as a changed page when the page did not take the date from the URL", async () => {
		const onGoto = tab.onGoto;
		tab.onGoto = (url) => {
			onGoto(url);
			const date = tab.element(reserve.date);
			if (date !== undefined) {
				date.value = "2026-12-25";
			}
		};

		await expect(adapter.searchSlots(tab.asPage(), QUERY)).rejects.toThrow(
			`サイトの画面が変わった（手順: 店の予約ページを開く、見つからない: ${DATE} の日付（入力欄は「2026-12-25」））`,
		);
	});

	it("returns no slots when the site says every time is taken", async () => {
		tab.onSelect.set(reserve.time, () => answer("full"));

		const result = await adapter.searchSlots(tab.asPage(), QUERY);

		expect(result).toEqual({ kind: "slots", slots: [] });
	});

	it("fails naming the booking page when the shop wants a course or seat category chosen", async () => {
		tab.onSelect.set(reserve.time, () => answer("choice"));

		const search = adapter.searchSlots(tab.asPage(), QUERY);

		await expect(search).rejects.toThrow(ChoiceRequiredError);
		await expect(search).rejects.toThrow(
			reservePageUrl(SLUG, { date: DATE, partySize: 2 }),
		);
	});

	it("fails as a changed page when the site does not answer for a time", async () => {
		tab.onSelect.set(reserve.time, () => {});

		await expect(adapter.searchSlots(tab.asPage(), QUERY)).rejects.toThrow(
			new SiteChangedError("searchSlots", "availability"),
		);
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
		expect(tab.selected.size).toBe(0);
	});

	it("fails as a changed page, naming the step, when the form is not there", async () => {
		tab.onGoto = () => tab.show({});

		await expect(adapter.searchSlots(tab.asPage(), QUERY)).rejects.toThrow(
			new SiteChangedError("openForm", "partySizeSelect"),
		);
	});
});

describe("fill", () => {
	it("chooses the time, enters the guest and stops on the confirmation page", async () => {
		const result = await adapter.fill(tab.asPage(), DETAILS);

		expect(result).toEqual({ kind: "filled", screenshot: PNG });
		expect(tab.selected.get(reserve.time)).toBe(epochOf("19:30"));
		expect(tab.clicks).toEqual([guest.toConfirm]);
		expect(tab.element(confirm.submit)).toBeDefined();
	});

	it("enters the guest's details and requests", async () => {
		tab.onClick.set(guest.toConfirm, () => {});

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow();

		expect(tab.element(guest.lastName)?.value).toBe("山田");
		expect(tab.element(guest.firstName)?.value).toBe("太郎");
		expect(tab.element(guest.phone)?.value).toBe(DETAILS.phone);
		expect(tab.element(guest.email)?.value).toBe(DETAILS.email);
		expect(tab.element(guest.requests)?.value).toBe(DETAILS.requests);
	});

	it("fails without going on when the requests have nowhere to go", async () => {
		const onGoto = tab.onGoto;
		tab.onGoto = (url) => {
			onGoto(url);
			tab.elements.delete(guest.requests);
		};

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow(
			new SiteChangedError("guestDetails", "requestsField"),
		);
		expect(tab.clicks).toEqual([]);
	});

	it("fails when the site says the time is taken", async () => {
		await expect(
			adapter.fill(tab.asPage(), {
				...DETAILS,
				startsAt: `${DATE}T19:00:00+09:00`,
			}),
		).rejects.toThrow(`${DATE} 19:00 の 2 名の枠が予約ページに無い`);
		expect(tab.clicks).toEqual([]);
	});

	it("fails when the page does not list the time", async () => {
		await expect(
			adapter.fill(tab.asPage(), {
				...DETAILS,
				startsAt: `${DATE}T20:00:00+09:00`,
			}),
		).rejects.toThrow(`${DATE} 20:00 の 2 名の枠が予約ページに無い`);
		expect(tab.selected.has(reserve.time)).toBe(false);
	});

	it("fails naming the booking page, entering nothing, when the shop wants a course or seat category chosen", async () => {
		tab.onSelect.set(reserve.time, () => answer("choice"));

		const fill = adapter.fill(tab.asPage(), DETAILS);

		await expect(fill).rejects.toThrow(ChoiceRequiredError);
		await expect(fill).rejects.toThrow(adapter.bookingPageUrl(DETAILS));
		expect(tab.element(guest.email)?.value).toBeUndefined();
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

	it("hands off, pressing nothing, when the shop asks to log in", async () => {
		tab.onSelect.set(reserve.time, () =>
			tab.elements.set(blockers.login, [{}]),
		);

		const result = await adapter.fill(tab.asPage(), DETAILS);

		expect(result).toMatchObject({ kind: "handoff", reason: "login" });
		expect(tab.clicks).toEqual([]);
	});

	it("fails with the site's message when it rejects the details", async () => {
		tab.onClick.set(guest.toConfirm, () =>
			tab.elements.set(guest.error, [{ text: "Phone is invalid" }]),
		);

		await expect(adapter.fill(tab.asPage(), DETAILS)).rejects.toThrow(
			"予約者情報が受け付けられなかった: Phone is invalid",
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

	it("books when the completion page also offers to make an account or shows a card form", async () => {
		tab.onClick.set(confirm.submit, () =>
			tab.show({
				...DONE_PAGE,
				[blockers.login]: [{}],
				[blockers.payment]: [{}],
			}),
		);

		const result = await adapter.submit(tab.asPage());

		expect(result).toMatchObject({
			kind: "booked",
			confirmationNumber: "AB12-3456",
		});
	});

	it("is unsure, not handing off, when nothing it knows follows", async () => {
		tab.onClick.set(confirm.submit, () => tab.show({}));

		const result = await adapter.submit(tab.asPage());

		expect(result).toEqual({ kind: "unsure", screenshot: PNG });
	});

	it("is unsure, not handing off, when only a password field or a card form follows", async () => {
		tab.onClick.set(confirm.submit, () =>
			tab.show({ [blockers.login]: [{}], [blockers.payment]: [{}] }),
		);

		const result = await adapter.submit(tab.asPage());

		expect(result).toEqual({ kind: "unsure", screenshot: PNG });
	});

	it("reads the page anyway when it does not settle after the press", async () => {
		tab.loadTimesOut = true;

		const result = await adapter.submit(tab.asPage());

		expect(result).toMatchObject({ kind: "booked" });
	});

	it("is unsure, not handing off, when the page neither settles nor shows a result", async () => {
		tab.loadTimesOut = true;
		tab.onClick.set(confirm.submit, () => tab.show({ [blockers.login]: [{}] }));

		const result = await adapter.submit(tab.asPage());

		expect(result).toEqual({ kind: "unsure", screenshot: PNG });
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

	it("books when the completion page also offers to make an account", async () => {
		tab.onClick.set(code.submit, () =>
			tab.show({ ...DONE_PAGE, [blockers.login]: [{}] }),
		);

		const result = await adapter.enterCode(tab.asPage(), "1234");

		expect(result).toMatchObject({ kind: "booked" });
	});

	it("is unsure, not handing off, when the page after the code shows no result", async () => {
		tab.loadTimesOut = true;
		tab.onClick.set(code.submit, () => tab.show({ [blockers.login]: [{}] }));

		const result = await adapter.enterCode(tab.asPage(), "1234");

		expect(result).toEqual({ kind: "unsure", screenshot: PNG });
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
