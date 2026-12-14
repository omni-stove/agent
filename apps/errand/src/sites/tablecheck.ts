import type {
	Booking,
	BookingDetails,
	Slot,
	SlotQuery,
} from "@agent/errand-contract";
import { capture, captureQuietly } from "../capture";
import { localParts } from "../local-parts";
import { errandWords, LocalizedError } from "../messages";
import {
	type TableCheckElement,
	type TableCheckStep,
	type TableCheckWords,
	tableCheckWords,
} from "./tablecheck-messages";
import type {
	SiteAdapter,
	SiteCancelResult,
	SiteFillResult,
	SiteHandoff,
	SitePage,
	SiteSearchResult,
	SiteSubmitResult,
} from "./types";

/**
 * Every selector the TableCheck adapter uses. When TableCheck changes its pages, this is the one place to update.
 *
 * Each `blockers` entry is a sign that the page needs a person, keyed by the `HandoffReason` it hands off with.
 * They are looked for first on each page up to the button that books, so that nothing is pressed past them, and
 * not after it, where the booking may already be made.
 *
 * `reserve`, `availability` and `guest` are the English booking page (`/en/shops/<slug>/reserve`), which holds
 * the date, time, party size, guest details and the button to the confirmation page on one page.
 * `tablecheck.fixture.test.ts` checks them against copies of the real page in `fixtures/tablecheck`, saved with
 * `make capture-tablecheck`. `confirm`, `code`, `done` and `cancel` have not been checked against real pages:
 * reaching them takes a real booking.
 */
export const SELECTORS = {
	blockers: {
		captcha: [
			'iframe[src*="recaptcha"]',
			'iframe[src*="hcaptcha"]',
			'iframe[src*="challenges.cloudflare.com"]',
			".g-recaptcha",
			".h-captcha",
			".cf-turnstile",
		].join(", "),
		payment: [
			'iframe[src*="js.stripe.com"]',
			'iframe[name^="__privateStripeFrame"]',
			'input[autocomplete="cc-number"]',
			'input[name*="card_number"]',
		].join(", "),
		login: 'input[type="password"]',
	},
	reserve: {
		partySize: 'select[name="reservation[num_people_adult]"]',
		date: 'input[name="reservation[start_date]"]',
		time: 'select[name="reservation[start_at_epoch]"]',
		timeOptions: 'select[name="reservation[start_at_epoch]"] option',
	},
	/**
	 * What the page says once a time is chosen. The time select lists the shop's hours, open or not; choosing one
	 * asks the site and shows the answer here.
	 */
	availability: {
		open: "#availability.tam-success",
		/** The shop wants a course or a seat category chosen before it tells whether the time is open. */
		choice: "#availability.tam-warning .vs-cutlery",
		/** The time is taken; on a full day the site offers other days instead. */
		full: "#availability.tam-danger, #availability.tam-warning:has(.reservation-change)",
	},
	guest: {
		lastName: 'input[name="reservation[customer][last_name]"]',
		firstName: 'input[name="reservation[customer][first_name]"]',
		/** The page's phone widget keeps the number with the country code in a hidden input of the same name. */
		phone: 'input[type="tel"][name="reservation[customer][phone]"]',
		email: 'input[name="reservation[customer][email]"]',
		/** The page has a second, disabled box of the same name for waiting-list requests. */
		requests: "textarea#reservation_customer_request",
		toConfirm:
			'form#new_reservation .reservation-only input[type="submit"][name="commit"]',
		/** Leaves out the box that says the chosen time is unavailable, which `availability` reads instead. */
		error: ".alert-danger:not(#menu-item-placeholder)",
	},
	confirm: {
		submit: 'form[action*="/confirm"] button[type="submit"]',
		error: ".alert-danger",
	},
	code: {
		input: 'input[autocomplete="one-time-code"]',
		destination: '[data-testid="verification-destination"]',
		submit:
			'form:has(input[autocomplete="one-time-code"]) button[type="submit"]',
		error: ".alert-danger",
	},
	done: {
		number: '[data-testid="reservation-code"]',
		reservationLink: 'a[href*="/reservations/"]',
	},
	cancel: {
		number: '[data-testid="reservation-code"]',
		open: 'a[href*="/cancel"], button[data-action="cancel"]',
		confirm: 'form[action*="/cancel"] button[type="submit"]',
		done: '[data-status="cancelled"]',
	},
} as const;

/** What a step did not find on a page: an element it looks for, or a text written from the site's own values. */
export type MissingOnPage =
	| TableCheckElement
	| ((words: TableCheckWords) => string);

/**
 * Thrown when a page lacks what a step needs, i.e. TableCheck changed the page. Its message names the step and
 * becomes the `reason` of the `failed` result, in the caller's language.
 */
export class SiteChangedError extends LocalizedError {
	/**
	 * @param step The step that was looking.
	 * @param missing What was not found on the page.
	 */
	constructor(step: TableCheckStep, missing: MissingOnPage) {
		super((locale) => {
			const words = tableCheckWords(locale);
			return words.siteChanged(
				words.steps[step],
				typeof missing === "function"
					? missing(words)
					: words.elements[missing],
			);
		});
		this.name = "SiteChangedError";
	}
}

/**
 * Thrown when the shop wants a course or a seat category chosen before it tells whether a time is open. errand
 * does not choose them, since they set the price and `BookingDetails` names neither. Its message names the booking
 * page a person can choose them on and becomes the `reason` of the `failed` result, in the caller's language.
 */
export class ChoiceRequiredError extends LocalizedError {
	/**
	 * @param slug From {@link shopSlug}.
	 * @param at The conditions to fill into the booking page's URL.
	 */
	constructor(
		slug: string,
		at: { date: string; partySize: number; time?: string },
	) {
		const url = reservePageUrl(slug, at);
		super((locale) => tableCheckWords(locale).choiceRequired(url));
		this.name = "ChoiceRequiredError";
	}
}

/** An error whose message `text` writes from the words of the caller's language. */
function siteError(text: (words: TableCheckWords) => string): LocalizedError {
	return new LocalizedError((locale) => text(tableCheckWords(locale)));
}

const ORIGIN = "https://www.tablecheck.com";
const HOSTS = new Set(["tablecheck.com", "www.tablecheck.com"]);
const SHOP_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?shops\/([^/?#]+)/i;
const TIME_LABEL = /(\d{1,2}):(\d{2})(?:\s*([AP]M)\b)?/i;
const EPOCH_SECONDS = /^\d{9,11}$/;
const CONFIRMATION_NUMBER = /[A-Za-z0-9][A-Za-z0-9-]{3,}/;
const MINUTES_PER_DAY = 24 * 60;

type Blocker = keyof typeof SELECTORS.blockers;

/**
 * Reads the shop's slug from a TableCheck URL such as `https://www.tablecheck.com/ja/shops/sushi-sato/reserve`.
 *
 * @returns The slug as it appears in the path, or `null` when `url` is not a TableCheck shop page.
 */
export function shopSlug(url: URL): string | null {
	if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) {
		return null;
	}
	return SHOP_PATH.exec(url.pathname)?.[1] ?? null;
}

/**
 * The URL of the shop's booking page with the party size, date and (if given) time chosen. Opened with a time,
 * the page also checks whether that time is open.
 *
 * @param slug From {@link shopSlug}.
 * @param language `ja` for a page a person opens; the adapter drives `en`, whose name fields take the name as
 *   written (the Japanese page requires it in furigana) and whose time labels and messages {@link SELECTORS} and
 *   {@link startsAtOf} read.
 */
export function reservePageUrl(
	slug: string,
	at: { date: string; partySize: number; time?: string },
	language: "ja" | "en" = "ja",
): string {
	const url = new URL(`/${language}/shops/${slug}/reserve`, ORIGIN);
	url.searchParams.set("num_people", String(at.partySize));
	url.searchParams.set("start_date", at.date);
	if (at.time !== undefined) {
		url.searchParams.set("start_time", at.time);
	}
	return url.toString();
}

/** One `<option>` of the booking form's time select, as read from the page. */
export interface TimeOption {
	value: string | null;
	label: string;
	disabled: boolean;
}

/**
 * Works out the start of a time option as a `LocalDateTime` in the shop's time zone. The option's value is the
 * start in epoch seconds and its label the shop's local time (「19:30」 or 「7:30 PM」), so their difference gives
 * the shop's offset.
 *
 * @returns The start, or `null` when the option is not of that shape.
 */
export function startsAtOf(option: TimeOption): string | null {
	const time = TIME_LABEL.exec(option.label);
	if (
		option.value === null ||
		!EPOCH_SECONDS.test(option.value) ||
		time === null
	) {
		return null;
	}
	const instant = Number(option.value) * 1000;
	const at = new Date(instant);
	const meridiem = time[3]?.toUpperCase();
	const hour =
		meridiem === undefined
			? Number(time[1])
			: (Number(time[1]) % 12) + (meridiem === "PM" ? 12 : 0);
	const local = hour * 60 + Number(time[2]);
	const utc = at.getUTCHours() * 60 + at.getUTCMinutes();
	const ahead =
		(((local - utc) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
	// A label gives the time of day only, so −10:00 and +14:00 look alike; this keeps −11:00 to +13:00.
	const offset = ahead > 13 * 60 ? ahead - MINUTES_PER_DAY : ahead;
	if (offset % 15 !== 0) {
		return null;
	}
	const wall = new Date(instant + offset * 60_000).toISOString().slice(0, 16);
	const sign = offset < 0 ? "-" : "+";
	const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
	const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
	return `${wall}:00${sign}${hours}:${minutes}`;
}

/**
 * The seat type a time option's label names after its time (「19:30（カウンター）」 gives 「カウンター」).
 *
 * @returns The seat type, or `null` when the label names none.
 */
export function seatTypeOf(label: string): string | null {
	const rest = label
		.replace(TIME_LABEL, "")
		.trim()
		.replace(/^[-–—~〜・:：]\s*/, "")
		.replace(/^[（(]\s*(.*?)\s*[）)]$/, "$1")
		.trim();
	return rest === "" ? null : rest;
}

/**
 * Turns the time options of the booking form into its open slots, leaving out disabled options and the
 * placeholder (no value).
 *
 * @param step The step reading them, for the error.
 * @throws {SiteChangedError} When an open option is not a time with an epoch value.
 */
export function slotsFromOptions(
	options: readonly TimeOption[],
	slug: string,
	partySize: number,
	step: TableCheckStep,
): Slot[] {
	const slots: Slot[] = [];
	for (const option of options) {
		if (option.disabled || !option.value) {
			continue;
		}
		const startsAt = startsAtOf(option);
		const parts = startsAt === null ? null : localParts(startsAt);
		if (startsAt === null || parts === null) {
			const label = option.label.trim();
			throw new SiteChangedError(step, (words) => words.timeOfOption(label));
		}
		slots.push({
			startsAt,
			seatType: seatTypeOf(option.label),
			bookingUrl: reservePageUrl(slug, { partySize, ...parts }),
		});
	}
	return slots;
}

/**
 * Splits 氏名 into family and given name at the first run of spaces (half- or full-width).
 *
 * @returns `first` is `""` when `name` has no space.
 */
export function splitName(name: string): { last: string; first: string } {
	const [last = "", ...rest] = name.trim().split(/[\s　]+/);
	return { last, first: rest.join(" ") };
}

/** The selector of the party-size option for `partySize`. */
export function partyOption(partySize: number): string {
	return `${SELECTORS.reserve.partySize} option[value="${partySize}"]`;
}

/** How long the TableCheck adapter waits for a page. Tests shorten it. */
export interface TableCheckTiming {
	/** How long a step waits for the page it expects before taking the page as changed. */
	timeoutMs: number;
	/** How often it looks while waiting. */
	pollMs: number;
}

const DEFAULT_TIMING: TableCheckTiming = { timeoutMs: 15_000, pollMs: 250 };

/**
 * The {@link SiteAdapter} for TableCheck's guest booking (no login) from a shop's page on `www.tablecheck.com`.
 *
 * `searchSlots` chooses each time in range on the shop's booking page and keeps those the site says are open.
 * `fill` chooses the time, enters the guest's details and stops on the confirmation page; `submit` presses the
 * button that books and reads the reservation number, or gives `unsure` when the page after it shows neither the
 * booking done nor it refused. A CAPTCHA, a card field or a login form on a page before that button hands off
 * before anything more is pressed. A shop that wants a course or a seat category chosen fails with
 * {@link ChoiceRequiredError}, since `BookingDetails` names neither. Selectors are in {@link SELECTORS}; a page
 * without the one a step needs throws a {@link SiteChangedError}.
 */
export class TableCheckAdapter implements SiteAdapter {
	readonly site = "tablecheck" as const;
	readonly #timing: TableCheckTiming;

	/** @param timing Defaults to waiting 15 seconds for each page. */
	constructor(timing: TableCheckTiming = DEFAULT_TIMING) {
		this.#timing = timing;
	}

	matches(url: URL): boolean {
		return shopSlug(url) !== null;
	}

	bookingPageUrl(details: BookingDetails): string {
		const slug = slugOf(details.storeUrl);
		const parts = localParts(details.startsAt);
		if (slug === null || parts === null) {
			return details.storeUrl;
		}
		return reservePageUrl(slug, { partySize: details.partySize, ...parts });
	}

	async searchSlots(
		page: SitePage,
		query: SlotQuery,
	): Promise<SiteSearchResult> {
		const slug = requireSlug(query.storeUrl);
		const { date, partySize, timeRange } = query;
		const opened = await this.#openForm(page, slug, date, partySize);
		if (opened.kind === "handoff") {
			return opened;
		}
		if (opened.kind === "too_many") {
			return { kind: "slots", slots: [] };
		}
		const step = "searchSlots";
		const inRange = slotsFromOptions(
			opened.options,
			slug,
			partySize,
			step,
		).filter((slot) => {
			const parts = localParts(slot.startsAt);
			return (
				parts !== null &&
				parts.date === date &&
				parts.time >= timeRange.from &&
				parts.time <= timeRange.to
			);
		});
		const slots: Slot[] = [];
		for (const slot of inRange) {
			const value = String(Date.parse(slot.startsAt) / 1000);
			const shown = await this.#choose(page, value, step);
			if (shown === "choice") {
				throw new ChoiceRequiredError(slug, { date, partySize });
			}
			if (shown === "open") {
				slots.push(slot);
			} else if (shown !== "full") {
				return await handoff(page, shown);
			}
		}
		return { kind: "slots", slots };
	}

	async fill(page: SitePage, details: BookingDetails): Promise<SiteFillResult> {
		const slug = requireSlug(details.storeUrl);
		const parts = localParts(details.startsAt);
		if (parts === null) {
			throw new LocalizedError((locale) =>
				errandWords(locale).startsAtUnreadable(details.startsAt),
			);
		}
		const { date, time } = parts;
		const { partySize } = details;
		const missingSlot = () =>
			siteError((words) => words.slotMissing(date, time, partySize));
		const opened = await this.#openForm(page, slug, date, partySize);
		if (opened.kind === "handoff") {
			return opened;
		}
		if (opened.kind === "too_many") {
			throw missingSlot();
		}
		const wanted = Date.parse(details.startsAt);
		const option = opened.options.find((candidate) => {
			const startsAt = candidate.disabled ? null : startsAtOf(candidate);
			return startsAt !== null && Date.parse(startsAt) === wanted;
		});
		const value = option?.value;
		if (value === undefined || value === null) {
			throw missingSlot();
		}

		let step: TableCheckStep = "chooseTime";
		const shown = await this.#choose(page, value, step);
		if (shown === "choice") {
			throw new ChoiceRequiredError(slug, { date, partySize, time });
		}
		if (shown === "full") {
			throw missingSlot();
		}
		if (shown !== "open") {
			return await handoff(page, shown);
		}

		step = "guestDetails";
		const { guest } = SELECTORS;
		const { last, first } = splitName(details.name);
		await this.#fill(page, guest.lastName, last, step, "lastNameField");
		if (first !== "") {
			await this.#fill(page, guest.firstName, first, step, "firstNameField");
		}
		await this.#fill(page, guest.phone, details.phone, step, "phoneField");
		await this.#fill(page, guest.email, details.email, step, "emailField");
		const requests = details.requests?.trim() ?? "";
		if (requests !== "") {
			// Booking without the requests (an allergy, say) would book something else, so a missing field fails.
			await this.#fill(page, guest.requests, requests, step, "requestsField");
		}
		await this.#click(page, guest.toConfirm, step, "toConfirmButton");

		step = "confirmPage";
		const confirmed = await this.#waitFor(
			page,
			{
				...SELECTORS.blockers,
				invalid: guest.error,
				confirm: SELECTORS.confirm.submit,
			},
			step,
			"bookButton",
		);
		if (confirmed === "invalid") {
			const message = await textOf(page, guest.error);
			throw siteError((words) => words.detailsRejected(message));
		}
		if (confirmed !== "confirm") {
			return await handoff(page, confirmed);
		}
		return { kind: "filled", screenshot: await capture(page) };
	}

	async submit(page: SitePage): Promise<SiteSubmitResult> {
		const step = "submit";
		const blocker = await findBlocker(page);
		if (blocker !== null) {
			return await handoff(page, blocker);
		}
		const { confirm, done, code } = SELECTORS;
		await this.#click(page, confirm.submit, step, "bookButton");
		await settleQuietly(page);
		// The blockers are not looked for here: a completion page may offer to make an account (a password field)
		// or show a card form, and reading that as a handoff would send the person to book a second time.
		const shown = await this.#poll(page, {
			done: done.number,
			code: code.input,
			rejected: confirm.error,
		});
		switch (shown) {
			case "done":
				return await booked(page, step);
			case "code":
				return await codePage(page);
			case "rejected": {
				const message = await textOf(page, confirm.error);
				throw siteError((words) => words.bookingRejected(message));
			}
			case null:
				return await unsure(page);
		}
	}

	async enterCode(page: SitePage, code: string): Promise<SiteSubmitResult> {
		const step = "enterCode";
		const selectors = SELECTORS.code;
		// An error left by an earlier wrong code would read as this code's result before the submit lands.
		const staleError = await visible(page, selectors.error);
		await this.#fill(page, selectors.input, code, step, "codeField");
		await this.#click(page, selectors.submit, step, "codeSubmitButton");
		await settleQuietly(page);
		// As in submit, the blockers are not looked for once the code is sent.
		const outcomes = { done: SELECTORS.done.number };
		const shown: keyof typeof outcomes | "wrong" | null = staleError
			? await this.#poll(page, outcomes)
			: await this.#poll(page, { ...outcomes, wrong: selectors.error });
		if (shown === "done") {
			return await booked(page, step);
		}
		if (shown === "wrong") {
			return await codePage(page);
		}
		// A wrong code may leave the code page as it was, with no message.
		if (await visible(page, selectors.input)) {
			return await codePage(page);
		}
		return await unsure(page);
	}

	async cancel(
		page: SitePage,
		booking: Booking,
		reservationUrl: string | null,
	): Promise<SiteCancelResult> {
		const step = "cancel";
		if (reservationUrl === null) {
			throw siteError((words) => words.noReservationUrl);
		}
		const selectors = SELECTORS.cancel;
		await page.goto(reservationUrl, { waitUntil: "domcontentloaded" });
		const shown = await this.#waitFor(
			page,
			{
				...SELECTORS.blockers,
				cancelled: selectors.done,
				open: selectors.open,
			},
			step,
			"cancelButton",
		);
		if (shown === "cancelled") {
			return { kind: "cancelled", screenshot: await capture(page) };
		}
		if (shown !== "open") {
			return await handoff(page, shown);
		}
		const expected = booking.confirmationNumber;
		const shownNumber = await textOf(page, selectors.number);
		if (expected === null || !shownNumber.includes(expected)) {
			throw siteError((words) => words.numberMismatch(shownNumber, expected));
		}
		// The site may ask with window.confirm, which Playwright dismisses (keeping the booking) unless accepted.
		page.once("dialog", (dialog) => {
			void dialog.accept();
		});
		await this.#click(page, selectors.open, step, "cancelButton");
		const next = await this.#waitFor(
			page,
			{
				...SELECTORS.blockers,
				cancelled: selectors.done,
				confirm: selectors.confirm,
			},
			step,
			"cancelConfirmation",
		);
		if (next === "confirm") {
			await this.#click(page, selectors.confirm, step, "cancelConfirmButton");
			await this.#required(page, selectors.done, step, "cancelledMark");
		} else if (next !== "cancelled") {
			return await handoff(page, next);
		}
		return { kind: "cancelled", screenshot: await capture(page) };
	}

	/**
	 * Opens the shop's English booking page for `date` and `partySize` and reads its times.
	 *
	 * @returns `open` with the time options (the shop's hours, open or not); `too_many` when the form does not
	 *   offer `partySize`; or a handoff.
	 * @throws {SiteChangedError} When the page did not take the date from the URL: its date field only opens a
	 *   calendar, so the date cannot be typed in.
	 */
	async #openForm(
		page: SitePage,
		slug: string,
		date: string,
		partySize: number,
	): Promise<
		{ kind: "open"; options: TimeOption[] } | { kind: "too_many" } | SiteHandoff
	> {
		const step = "openForm";
		const { reserve } = SELECTORS;
		await page.goto(reservePageUrl(slug, { date, partySize }, "en"), {
			waitUntil: "domcontentloaded",
		});
		const shown = await this.#waitFor(
			page,
			{ ...SELECTORS.blockers, form: reserve.partySize },
			step,
			"partySizeSelect",
		);
		if (shown !== "form") {
			return await handoff(page, shown);
		}
		if ((await page.locator(partyOption(partySize)).count()) === 0) {
			return { kind: "too_many" };
		}
		const party = page.locator(reserve.partySize).first();
		if ((await party.inputValue()) !== String(partySize)) {
			await party.selectOption(String(partySize));
		}
		const dateField = await this.#required(
			page,
			reserve.date,
			step,
			"dateField",
		);
		const shownDate = await dateField.inputValue();
		if (shownDate !== date) {
			throw new SiteChangedError(step, (words) =>
				words.dateOfField(date, shownDate),
			);
		}
		return { kind: "open", options: await readTimeOptions(page) };
	}

	/**
	 * Chooses the time option `value` and waits for the page to say whether it is open.
	 *
	 * The page marks its answer as loading in the same change event that the choice fires, so the answer
	 * for the time chosen before is gone by the time this looks.
	 *
	 * @returns What the page shows: a key of {@link SELECTORS.availability} or of the blockers.
	 * @throws {SiteChangedError} When the page shows neither within the timeout.
	 */
	async #choose(
		page: SitePage,
		value: string,
		step: TableCheckStep,
	): Promise<keyof typeof SELECTORS.availability | Blocker> {
		const select = await this.#required(
			page,
			SELECTORS.reserve.time,
			step,
			"timeSelect",
		);
		await select.selectOption(value);
		return await this.#waitFor(
			page,
			{ ...SELECTORS.blockers, ...SELECTORS.availability },
			step,
			"availability",
		);
	}

	/**
	 * Waits for the first of `selectors`, looked at in their order, to show.
	 *
	 * @returns Its key, or `null` when none shows within the timeout.
	 */
	async #poll<K extends string>(
		page: SitePage,
		selectors: Record<K, string>,
	): Promise<K | null> {
		const deadline = Date.now() + this.#timing.timeoutMs;
		const entries = Object.entries(selectors) as [K, string][];
		for (;;) {
			for (const [key, selector] of entries) {
				if (await visible(page, selector)) {
					return key;
				}
			}
			if (Date.now() >= deadline) {
				return null;
			}
			await new Promise((resolve) => setTimeout(resolve, this.#timing.pollMs));
		}
	}

	/**
	 * {@link #poll}, taking a page where none shows as changed.
	 *
	 * @param expected What the step was waiting for, for the error.
	 * @throws {SiteChangedError}
	 */
	async #waitFor<K extends string>(
		page: SitePage,
		selectors: Record<K, string>,
		step: TableCheckStep,
		expected: TableCheckElement,
	): Promise<K> {
		const shown = await this.#poll(page, selectors);
		if (shown === null) {
			throw new SiteChangedError(step, expected);
		}
		return shown;
	}

	/**
	 * The first element `selector` finds, once it shows.
	 *
	 * @param what The element, for the error.
	 * @throws {SiteChangedError} When it does not show within the timeout.
	 */
	async #required(
		page: SitePage,
		selector: string,
		step: TableCheckStep,
		what: TableCheckElement,
	) {
		const target = page.locator(selector).first();
		try {
			await target.waitFor({
				state: "visible",
				timeout: this.#timing.timeoutMs,
			});
		} catch {
			throw new SiteChangedError(step, what);
		}
		return target;
	}

	/** Clicks the element {@link #required} finds. */
	async #click(
		page: SitePage,
		selector: string,
		step: TableCheckStep,
		what: TableCheckElement,
	) {
		await (await this.#required(page, selector, step, what)).click();
	}

	/** Types `value` into the field {@link #required} finds. */
	async #fill(
		page: SitePage,
		selector: string,
		value: string,
		step: TableCheckStep,
		what: TableCheckElement,
	) {
		await (await this.#required(page, selector, step, what)).fill(value);
	}
}

function slugOf(storeUrl: string): string | null {
	try {
		return shopSlug(new URL(storeUrl));
	} catch {
		return null;
	}
}

function requireSlug(storeUrl: string): string {
	const slug = slugOf(storeUrl);
	if (slug === null) {
		throw siteError((words) => words.notTableCheck(storeUrl));
	}
	return slug;
}

async function visible(page: SitePage, selector: string): Promise<boolean> {
	return await page.locator(selector).first().isVisible();
}

async function findBlocker(page: SitePage): Promise<Blocker | null> {
	for (const [key, selector] of Object.entries(SELECTORS.blockers)) {
		if (await visible(page, selector)) {
			return key as Blocker;
		}
	}
	return null;
}

async function handoff(page: SitePage, reason: Blocker): Promise<SiteHandoff> {
	return { kind: "handoff", reason, screenshot: await captureQuietly(page) };
}

async function unsure(page: SitePage): Promise<SiteSubmitResult> {
	return { kind: "unsure", screenshot: await captureQuietly(page) };
}

/**
 * Waits for the page to stop loading after a press that may have booked. A page that keeps loading (a tracker,
 * a long poll) times out here, and that alone tells nothing about the booking, so the page is read regardless.
 */
async function settleQuietly(page: SitePage): Promise<void> {
	try {
		await page.waitForLoadState("networkidle");
	} catch (error) {
		console.warn("errand: the page did not settle after the press", error);
	}
}

/** The text of the first element `selector` finds, with spaces collapsed; `""` when there is none. */
async function textOf(page: SitePage, selector: string): Promise<string> {
	const target = page.locator(selector).first();
	if ((await target.count()) === 0) {
		return "";
	}
	const text = (await target.textContent()) ?? "";
	return text.replace(/\s+/g, " ").trim();
}

async function readTimeOptions(page: SitePage): Promise<TimeOption[]> {
	const options: TimeOption[] = [];
	const found = await page.locator(SELECTORS.reserve.timeOptions).all();
	for (const option of found) {
		options.push({
			value: await option.getAttribute("value"),
			label: (await option.textContent()) ?? "",
			disabled: (await option.getAttribute("disabled")) !== null,
		});
	}
	return options;
}

async function booked(
	page: SitePage,
	step: TableCheckStep,
): Promise<SiteSubmitResult> {
	const text = await textOf(page, SELECTORS.done.number);
	const number = CONFIRMATION_NUMBER.exec(text)?.[0];
	if (number === undefined) {
		throw new SiteChangedError(step, "confirmationNumber");
	}
	return {
		kind: "booked",
		confirmationNumber: number,
		reservationUrl: await reservationUrlOf(page),
		screenshot: await capture(page),
	};
}

/** The booking's own page: where the completion page links to it, or the completion page if it is that page. */
async function reservationUrlOf(page: SitePage): Promise<string | null> {
	const link = page.locator(SELECTORS.done.reservationLink).first();
	const href =
		(await link.count()) === 0 ? null : await link.getAttribute("href");
	if (href !== null) {
		try {
			return new URL(href, page.url()).toString();
		} catch {
			return null;
		}
	}
	return /\/reservations\//.test(page.url()) ? page.url() : null;
}

async function codePage(page: SitePage): Promise<SiteSubmitResult> {
	const destination = await textOf(page, SELECTORS.code.destination);
	return {
		kind: "needs_code",
		channel: destination.includes("@") ? "email" : "sms",
		destination,
		screenshot: await capture(page),
	};
}
