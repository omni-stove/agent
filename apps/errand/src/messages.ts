import type { ErrandLocale, HandoffReason } from "@agent/errand-contract";

/** The language of a call that names none, and of a booking stored before bookings kept their language. */
export const DEFAULT_LOCALE: ErrandLocale = "ja";

/**
 * Reads the language a caller passed over RPC.
 *
 * @returns `value` when it is an {@link ErrandLocale}; `null` when it is missing or anything else, which the
 *   caller replaces with the booking's language or {@link DEFAULT_LOCALE}.
 */
export function parseLocale(value: unknown): ErrandLocale | null {
	return value === "ja" || value === "en" ? value : null;
}

/**
 * Defines one part's words in every {@link ErrandLocale}, and returns the lookup of a locale's words.
 *
 * The type of the words is taken from `ja` alone, so an `en` that lacks an entry, or whose entry has another
 * shape, fails to compile.
 */
export function dictionary<Words>(entries: {
	ja: Words;
	en: NoInfer<Words>;
}): (locale: ErrandLocale) => Words {
	return (locale) => entries[locale];
}

/**
 * An error whose message a person reads in a `reason`, written in every {@link ErrandLocale}. `message` is the
 * Japanese text, for the logs and for code that reads it without a language.
 */
export class LocalizedError extends Error {
	readonly #text: (locale: ErrandLocale) => string;

	/** @param text Writes the message in a locale. */
	constructor(text: (locale: ErrandLocale) => string) {
		super(text(DEFAULT_LOCALE));
		this.name = "LocalizedError";
		this.#text = text;
	}

	/** The message in `locale`. */
	textIn(locale: ErrandLocale): string {
		return this.#text(locale);
	}
}

/** The words of errand's own `reason` and `change` texts, apart from those a site adapter writes. */
export interface ErrandWords {
	/** The `reason` a `handed_off` booking carries, for each {@link HandoffReason}. */
	handoffReason: Record<HandoffReason, string>;
	/** The `reason` of a booking whose code did not come within `CODE_WAIT_MS`. */
	codeExpired: string;
	/** The `reason` of a booking the alarm found left `confirming`. */
	interrupted: string;
	/** The `reason` of a booking whose kept code page closed before the code came. */
	sessionGone: string;
	/** For a second `prepareBooking` of the booking `id`. */
	alreadyPrepared(id: string): string;
	/** For an operation on a booking ID with no booking. */
	notFound: string;
	launchFailed(detail: string): string;
	fillFailed(detail: string): string;
	operateFailed(detail: string): string;
	/** For a failure after the button that books was pressed, when the site may have booked anyway. */
	unsure(detail: string): string;
	/** For a page after the button that books (or the code) that shows neither the booking done nor it refused. */
	outcomeUnread: string;
	/** For a booked booking the site did not cancel. */
	cancelFailed(detail: string): string;
	searchFailed(detail: string): string;
	startsAtMalformed(startsAt: string): string;
	startsAtUnreadable(startsAt: string): string;
	partySizeMalformed(partySize: number): string;
	/** For a guest field left empty, named by `field`. */
	guestFieldEmpty(field: "name" | "phone" | "email"): string;
	dateMalformed(date: string): string;
	timeRangeMalformed(from: string, to: string): string;
	timeRangeReversed(from: string, to: string): string;
	/** The `change` for a slot that is not open, with `others` from {@link otherSlots} or {@link noOtherSlots}. */
	slotNotOpen(
		date: string,
		time: string,
		partySize: number,
		others: string,
	): string;
	/**
	 * The `change` for a slot whose seat type changed. A seat type is the site's own wording, or
	 * {@link noSeatType}.
	 */
	seatChanged(time: string, was: string, now: string, others: string): string;
	otherSlots(times: readonly string[]): string;
	noOtherSlots: string;
	/** Stands for a slot whose seat type the site does not name. */
	noSeatType: string;
}

/** {@link ErrandWords} in `locale`. */
export const errandWords = dictionary<ErrandWords>({
	ja: {
		handoffReason: {
			captcha: "CAPTCHA を解く必要がある",
			payment: "カード情報の入力か事前決済が要る",
			login: "サイトへのログインが要る",
			phone_only: "電話でしか予約を受け付けていない",
			unsupported_site: "未対応のサイト",
		},
		codeExpired: "確認コードの期限切れ（10 分以内に入力されなかった）",
		interrupted:
			"確定の操作が途中で止まった。予約が通ったかはサイトか確認メールで確かめる必要がある",
		sessionGone:
			"確認コードの画面を開いていたブラウザが閉じていた。予約ページからやり直す必要がある",
		alreadyPrepared: (id) => `予約 ${id} は既に作られている`,
		notFound: "予約が見つからない",
		launchFailed: (detail) => `ブラウザを起動できなかった: ${detail}`,
		fillFailed: (detail) => `予約ページに入力できなかった: ${detail}`,
		operateFailed: (detail) => `予約ページを操作できなかった: ${detail}`,
		unsure: (detail) =>
			`確定の操作の途中で失敗した。予約が通ったかはサイトか確認メールで確かめる必要がある: ${detail}`,
		outcomeUnread:
			"予約できたか画面から読み取れなかった。確認メールが届いているかを見て確かめる必要がある",
		cancelFailed: (detail) =>
			`予約を取り消せなかった（予約は残っている）: ${detail}`,
		searchFailed: (detail) => `空きを調べられなかった: ${detail}`,
		startsAtMalformed: (startsAt) =>
			`来店日時 ${startsAt} がオフセット付きの ISO 8601 になっていない`,
		startsAtUnreadable: (startsAt) => `来店日時 ${startsAt} を読めない`,
		partySizeMalformed: (partySize) =>
			`人数 ${partySize} が 1 以上の整数になっていない`,
		guestFieldEmpty: (field) =>
			`予約者の${{ name: "氏名", phone: "電話番号", email: "メールアドレス" }[field]}が空になっている`,
		dateMalformed: (date) => `日付 ${date} が YYYY-MM-DD になっていない`,
		timeRangeMalformed: (from, to) =>
			`時間帯 ${from}〜${to} が HH:MM になっていない`,
		timeRangeReversed: (from, to) =>
			`時間帯の始まり ${from} が終わり ${to} より後になっている`,
		slotNotOpen: (date, time, partySize, others) =>
			`${date} ${time} の ${partySize} 名の枠が空いていない（${others}）`,
		seatChanged: (time, was, now, others) =>
			`${time} の枠の席が「${was}」から「${now}」に変わった（${others}）`,
		otherSlots: (times) => `空いている枠: ${times.join("、")}`,
		noOtherSlots: "同じ日に空いている枠は無い",
		noSeatType: "指定なし",
	},
	en: {
		handoffReason: {
			captcha: "A CAPTCHA has to be solved",
			payment: "Card details or a prepayment are required",
			login: "The site requires logging in",
			phone_only: "The venue takes bookings by phone only",
			unsupported_site: "The site is not supported",
		},
		codeExpired:
			"The confirmation code expired (it was not entered within 10 minutes)",
		interrupted:
			"The booking stopped partway through confirming. Check the site or the confirmation email to see whether it went through",
		sessionGone:
			"The browser holding the confirmation code page had closed. The booking has to be made again from the booking page",
		alreadyPrepared: (id) => `Booking ${id} has already been made`,
		notFound: "The booking was not found",
		launchFailed: (detail) => `Could not start a browser: ${detail}`,
		fillFailed: (detail) => `Could not fill in the booking page: ${detail}`,
		operateFailed: (detail) => `Could not operate the booking page: ${detail}`,
		unsure: (detail) =>
			`Failed partway through confirming. Check the site or the confirmation email to see whether the booking went through: ${detail}`,
		outcomeUnread:
			"Could not tell from the page whether the booking went through. Check whether a confirmation email has arrived",
		cancelFailed: (detail) =>
			`Could not cancel the booking (it is still booked): ${detail}`,
		searchFailed: (detail) => `Could not look up open slots: ${detail}`,
		startsAtMalformed: (startsAt) =>
			`The visit time ${startsAt} is not ISO 8601 with a UTC offset`,
		startsAtUnreadable: (startsAt) =>
			`Could not read the visit time ${startsAt}`,
		partySizeMalformed: (partySize) =>
			`The party size ${partySize} is not a whole number of 1 or more`,
		guestFieldEmpty: (field) =>
			`The guest's ${{ name: "name", phone: "phone number", email: "email address" }[field]} is empty`,
		dateMalformed: (date) => `The date ${date} is not YYYY-MM-DD`,
		timeRangeMalformed: (from, to) =>
			`The time range ${from}–${to} is not HH:MM`,
		timeRangeReversed: (from, to) =>
			`The time range starts at ${from}, after it ends at ${to}`,
		slotNotOpen: (date, time, partySize, others) =>
			`The ${time} slot on ${date} for ${partySize} ${partySize === 1 ? "person" : "people"} is not open (${others})`,
		seatChanged: (time, was, now, others) =>
			`The seating of the ${time} slot changed from "${was}" to "${now}" (${others})`,
		otherSlots: (times) => `open slots: ${times.join(", ")}`,
		noOtherSlots: "no other slots are open that day",
		noSeatType: "unspecified",
	},
});
