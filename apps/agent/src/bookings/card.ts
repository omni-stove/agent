import type { HandoffReason } from "@agent/errand-contract";
import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
	Image,
} from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { BookingRecord, BookingStatus } from "./store";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>
	| ReturnType<typeof Image>;

/**
 * Every action ID on a booking card starts with this, so the action handler can tell its buttons apart from a
 * question card's (`question:`) and a decision card's (`decision:`).
 */
export const BOOKING_ACTION_PREFIX = "booking:";

/**
 * What a booking card's button asks for, carried in the button's value as JSON: `confirm` (「予約する」) or
 * `abort` (「やめる」) errand's booking `bookingId`.
 */
export interface BookingActionPayload {
	kind: "confirm" | "abort";
	bookingId: string;
}

/**
 * Builds the card of a booking, and the card that replaces it as the booking moves on.
 *
 * Every card shows the venue, date and time, party size, name, contact, requests and the latest screenshot of the
 * booking page. Then, by status: while awaiting approval, 「予約する」 and 「やめる」 for the requester (with why it
 * is asked again, when the slot changed); once booked, the booking number and whether the confirmation mail was
 * found and the event added to the calendar; while the site waits for a code, where it was sent and that the
 * requester is to reply it in the thread; when handed off, why and the booking page's link; when failed, why.
 *
 * Button action IDs start with {@link BOOKING_ACTION_PREFIX}; the value is a {@link BookingActionPayload} (read it
 * with {@link parseBookingAction}).
 *
 * @param locale The thread's language, which the card's own words are in.
 */
export function bookingCard(
	booking: BookingRecord,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const children: CardPart[] = [];
	if (booking.status === "awaiting_approval" && booking.notice !== null) {
		children.push(
			CardText(`⚠️ ${booking.notice}。新しい条件で確かめてください`),
		);
	}
	children.push(CardText(detailLines(booking, locale).join("\n")));
	if (booking.screenshotUrl !== null) {
		children.push(
			Image({ url: booking.screenshotUrl, alt: "予約ページの画面" }),
		);
	}
	children.push(Divider(), ...statusParts(booking));
	const title =
		booking.status === "cancelled" && wasBooked(booking)
			? "予約を取り消しました"
			: TITLES[booking.status];
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title, children }) as CardElement;
}

/**
 * A booking's card to post to the thread, as a conversation's booking tools return it in `posts`. Build the card
 * with {@link bookingCard}, and remember the posted message as the booking's card.
 */
export interface BookingPost {
	kind: "booking";
	booking: BookingRecord;
}

// The follow-up (mail and calendar) is recorded right after a booking is booked, and only then.
function wasBooked(booking: BookingRecord): boolean {
	return booking.mail !== null || booking.confirmationNumber !== null;
}

/**
 * Reads the payload of a booking card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a booking card's button or its value is malformed (a card
 *   from an older version, or a forged request).
 */
export function parseBookingAction(
	actionId: string,
	value: string | undefined,
): BookingActionPayload | null {
	if (!actionId.startsWith(BOOKING_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { kind, bookingId } = parsed as Record<string, unknown>;
	if (
		(kind !== "confirm" && kind !== "abort") ||
		typeof bookingId !== "string" ||
		bookingId === ""
	) {
		return null;
	}
	return { kind, bookingId };
}

/**
 * Formats a `LocalDateTime` as the venue's local date and time, e.g. 「2026-12-24（木）19:30」. A value that is
 * not `YYYY-MM-DDTHH:MM…` is returned as it is. The weekday is written in `locale`.
 */
export function formatStartsAt(
	startsAt: string,
	locale: Locale = DEFAULT_LOCALE,
): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(startsAt);
	if (match === null) {
		return startsAt;
	}
	const [, year, month, day, hour, minute] = match;
	// The weekday of the venue's local date, which is what the digits are; the offset does not move it.
	const weekday = new Date(
		Date.UTC(Number(year), Number(month) - 1, Number(day)),
	).getUTCDay();
	return `${year}-${month}-${day}（${WEEKDAYS[weekday]}）${hour}:${minute}`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

const TITLES: Record<BookingStatus, string> = {
	awaiting_approval: "この内容で予約しますか？",
	confirming: "予約しています",
	cancelling: "予約をやめています",
	awaiting_code: "確認コードが必要です",
	booked: "予約しました",
	handed_off: "予約ページで続きをお願いします",
	failed: "予約できませんでした",
	cancelled: "予約をやめました",
	replaced: "条件が変わりました",
};

/** Why errand handed a booking over, as a sentence for the requester. */
export const HANDOFF_REASON_TEXT: Record<HandoffReason, string> = {
	captcha: "予約サイトが画像認証（CAPTCHA）を求めています",
	payment: "予約にカード情報の入力か事前決済が要ります",
	login: "この店はゲスト予約ができず、予約サイトへのログインが要ります",
	phone_only: "この店は Web では予約できず、電話でだけ受け付けています",
	unsupported_site: "この予約サイトにはまだ対応していません",
};

function detailLines(booking: BookingRecord, locale: Locale): string[] {
	const { details } = booking;
	return [
		`店: ${booking.venue} ${details.storeUrl}`,
		`日時: ${formatStartsAt(details.startsAt, locale)}`,
		`人数: ${details.partySize}名`,
		`氏名: ${details.name}`,
		`連絡先: ${details.phone} / ${details.email}`,
		`要望: ${details.requests === null || details.requests.trim() === "" ? "なし" : details.requests}`,
	];
}

function statusParts(booking: BookingRecord): CardPart[] {
	const requester = mention(booking.requestedBy);
	switch (booking.status) {
		case "awaiting_approval":
			return [
				Actions([
					button("confirm", "予約する", booking.bookingId, "primary"),
					button("abort", "やめる", booking.bookingId),
				]),
				CardText(`※ 押せるのは依頼した ${requester} だけです`),
			];
		case "confirming":
			return [CardText("⏳ 予約サイトで確定しています…")];
		case "cancelling":
			return [CardText("⏳ 予約をやめています…")];
		case "awaiting_code":
			return [CardText(codeText(booking, requester))];
		case "booked":
			return [CardText(bookedLines(booking).join("\n"))];
		case "handed_off":
			return [CardText(handoffLines(booking).join("\n"))];
		case "failed":
			return [CardText(`❌ ${booking.reason ?? "理由は分かりません"}`)];
		case "cancelled":
			return [CardText(cancelledText(booking, requester))];
		case "replaced":
			return [
				CardText(
					"空きが変わったため、この内容では予約していません。新しい条件のカードで確かめてください",
				),
			];
	}
}

function codeText(booking: BookingRecord, requester: string): string {
	const where =
		booking.code === null
			? "予約サイトから届いた"
			: `${booking.code.channel === "sms" ? "SMS" : "メール"}（${booking.code.destination}）に届いた`;
	return `🔑 ${requester} ${where}確認コードを、このスレッドに返信してください。20分ほどで予約ページが閉じます`;
}

function cancelledText(booking: BookingRecord, requester: string): string {
	if (!wasBooked(booking)) {
		return `予約はしていません（${requester} がやめました）`;
	}
	return booking.confirmationNumber === null
		? `予約を取り消しました（${requester} が取り消しました）`
		: `予約を取り消しました（${requester} が取り消しました。予約番号: ${booking.confirmationNumber}）`;
}

/**
 * The message posted to the thread once a booking is booked, by a press of 「予約する」 or a confirmation code:
 * who asked, the venue, date and time and party size, the booking number, and what came of the confirmation mail
 * and the calendar event, with the event's link. When the requester's Google link lacked a scope for either, it
 * asks them to link Google again.
 *
 * @param locale The thread's language, which the message is written in.
 */
export function bookedReport(
	booking: BookingRecord,
	locale: Locale = DEFAULT_LOCALE,
): string {
	const { details } = booking;
	return [
		`✅ ${mention(booking.requestedBy)} ${booking.venue} ${formatStartsAt(details.startsAt, locale)} ${details.partySize}名の予約が確定しました`,
		booking.confirmationNumber === null
			? "予約番号: 予約サイトに表示されませんでした"
			: `予約番号: ${booking.confirmationNumber}`,
		...followUpLines(booking),
	].join("\n");
}

/** Asked of a requester whose Google link could not search the mail or write the calendar. */
export const RELINK_GOOGLE_TEXT =
	"🔗 Google の連携に Gmail を読む権限かカレンダーに書く権限がありません。「Google と連携して」と頼んで連携をやり直すと、次の予約から確認メールの照合と予定の登録もします";

function bookedLines(booking: BookingRecord): string[] {
	return [
		booking.confirmationNumber === null
			? "✅ 予約が確定しました（予約番号は表示されませんでした）"
			: `✅ 予約が確定しました。予約番号: ${booking.confirmationNumber}`,
		...followUpLines(booking),
	];
}

function followUpLines(booking: BookingRecord): string[] {
	const lines: string[] = [];
	switch (booking.mail) {
		case "matched":
			lines.push("📧 確認メールが届いていることを確かめました");
			break;
		case "not_found":
			lines.push(
				"📧 確認メールはまだ見つかりませんでした。届かなければ予約サイトで確かめてください",
			);
			break;
		case "unavailable":
			lines.push(
				"📧 Gmail を読める Google 連携が無いため、確認メールは照合していません",
			);
			break;
		case "failed":
			lines.push("📧 確認メールを探せませんでした");
			break;
		case null:
			break;
	}
	const { calendar } = booking;
	if (calendar !== null) {
		switch (calendar.state) {
			case "added":
				lines.push(
					calendar.url === null
						? "📅 カレンダーに予定を入れました"
						: `📅 カレンダーに予定を入れました ${calendar.url}`,
				);
				break;
			case "unavailable":
				lines.push(
					"📅 カレンダーに書ける Google 連携が無いため、予定は入れていません",
				);
				break;
			case "failed":
				lines.push(
					"📅 カレンダーに予定を入れられませんでした。手で入れてください",
				);
				break;
		}
	}
	if (booking.mail === "unavailable" || calendar?.state === "unavailable") {
		lines.push(RELINK_GOOGLE_TEXT);
	}
	return lines;
}

function handoffLines(booking: BookingRecord): string[] {
	const { handoff } = booking;
	if (handoff === null) {
		return [`🙋 ${booking.reason ?? "予約ページで続きを操作してください"}`];
	}
	const lines = [`🙋 ${HANDOFF_REASON_TEXT[handoff.reason]}`];
	if (booking.reason !== null && booking.reason.trim() !== "") {
		lines.push(booking.reason);
	}
	lines.push(`入力済みの予約ページで続きを操作してください: ${handoff.url}`);
	return lines;
}

function button(
	kind: BookingActionPayload["kind"],
	label: string,
	bookingId: string,
	style?: "primary",
) {
	const payload: BookingActionPayload = { kind, bookingId };
	return Button({
		id: `${BOOKING_ACTION_PREFIX}${kind}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
