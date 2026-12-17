import type { CodeChannel } from "@agent/errand-contract";
import { dictionary } from "../i18n/locale";

/** How a kind of booking is named, alone and in numbers. */
interface BookingNoun {
	one: string;
	many: string;
}

const MONTHS_EN = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** A venue's local date and time, as read from a `LocalDateTime`; `weekday` is the day's name in the locale. */
export interface VenueDateTime {
	year: string;
	month: string;
	day: string;
	hour: string;
	minute: string;
	weekday: string;
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The words of the booking cards, the booking desk's notices and reasons, and the `booking` tool's replies and
 * refusals, in each locale. Look them up with `bookingWords(locale)`.
 */
export const bookingWords = dictionary({
	ja: {
		/** Sunday first. */
		weekdays: ["日", "月", "火", "水", "木", "金", "土"],
		dateTime: (at: VenueDateTime) =>
			`${at.year}-${at.month}-${at.day}（${at.weekday}）${at.hour}:${at.minute}`,
		partySize: (count: number) => `${count}名`,
		notice: (notice: string) => `⚠️ ${notice}。新しい条件で確かめてください`,
		screenshotAlt: "予約ページの画面",
		titles: {
			awaiting_approval: "この内容で予約しますか？",
			confirming: "予約しています",
			cancelling: "予約をやめています",
			awaiting_code: "確認コードが必要です",
			booked: "予約しました",
			handed_off: "予約ページで続きをお願いします",
			failed: "予約できませんでした",
			cancelled: "予約をやめました",
			replaced: "条件が変わりました",
		},
		cancelledAfterBookedTitle: "予約を取り消しました",
		handoffReason: {
			captcha: "予約サイトが画像認証（CAPTCHA）を求めています",
			payment: "予約にカード情報の入力か事前決済が要ります",
			login: "この店はゲスト予約ができず、予約サイトへのログインが要ります",
			phone_only: "この店は Web では予約できず、電話でだけ受け付けています",
			unsupported_site: "この予約サイトにはまだ対応していません",
		},
		venueLine: (venue: string, url: string) => `店: ${venue} ${url}`,
		dateTimeLine: (at: string) => `日時: ${at}`,
		partySizeLine: (party: string) => `人数: ${party}`,
		nameLine: (name: string) => `氏名: ${name}`,
		contactLine: (phone: string, email: string) =>
			`連絡先: ${phone} / ${email}`,
		requestsLine: (requests: string | null) => `要望: ${requests ?? "なし"}`,
		confirmButton: "予約する",
		abortButton: "やめる",
		onlyRequesterPresses: (requester: string) =>
			`※ 押せるのは依頼した ${requester} だけです`,
		confirming: "⏳ 予約サイトで確定しています…",
		cancelling: "⏳ 予約をやめています…",
		awaitingCode: (
			requester: string,
			code: { channel: CodeChannel; destination: string } | null,
		) => {
			const where =
				code === null
					? "予約サイトから届いた"
					: `${code.channel === "sms" ? "SMS" : "メール"}（${code.destination}）に届いた`;
			return `🔑 ${requester} ${where}確認コードを、このスレッドに返信してください。10分ほどで予約ページが閉じます`;
		},
		failed: (reason: string | null) => `❌ ${reason ?? "理由は分かりません"}`,
		droppedBeforeBooking: (requester: string) =>
			`予約はしていません（${requester} がやめました）`,
		cancelledAfterBooked: (requester: string, number: string | null) =>
			number === null
				? `予約を取り消しました（${requester} が取り消しました）`
				: `予約を取り消しました（${requester} が取り消しました。予約番号: ${number}）`,
		replaced:
			"空きが変わったため、この内容では予約していません。新しい条件のカードで確かめてください",
		bookedReport: (
			requester: string,
			venue: string,
			at: string,
			party: string,
		) => `✅ ${requester} ${venue} ${at} ${party}の予約が確定しました`,
		reminder: (requester: string, venue: string, at: string, party: string) =>
			`🔔 ${requester} 明日は ${venue} の予約の日です（${at} ${party}）`,
		bookingNumber: (number: string | null) =>
			number === null
				? "予約番号: 予約サイトに表示されませんでした"
				: `予約番号: ${number}`,
		bookedLine: (number: string | null) =>
			number === null
				? "✅ 予約が確定しました（予約番号は表示されませんでした）"
				: `✅ 予約が確定しました。予約番号: ${number}`,
		linkMail:
			"🔗 確認メールを探せるメールボックスと連携していません。「メールと連携して」と頼んでメールボックスを連携すると、次の予約から確認メールも照合します",
		relinkGoogle:
			"🔗 Google の連携にカレンダーに書く権限がありません。「Google と連携して」と頼んで連携をやり直すと、次の予約から予定の登録もします",
		mail: {
			matched: "📧 確認メールが届いていることを確かめました",
			not_found:
				"📧 確認メールはまだ見つかりませんでした。届かなければ予約サイトで確かめてください",
			unavailable:
				"📧 メールを探せる連携が無いため、確認メールは照合していません",
			failed: "📧 確認メールを探せませんでした",
		},
		calendarAdded: (url: string | null) =>
			url === null
				? "📅 カレンダーに予定を入れました"
				: `📅 カレンダーに予定を入れました ${url}`,
		calendarUnavailable:
			"📅 カレンダーに書ける Google 連携が無いため、予定は入れていません",
		calendarFailed:
			"📅 カレンダーに予定を入れられませんでした。手で入れてください",
		handoff: (reason: string) => `🙋 ${reason}`,
		handoffWithoutReason: "予約ページで続きを操作してください",
		continueOnPage: (url: string) =>
			`入力済みの予約ページで続きを操作してください: ${url}`,
		closedInProgress: "この予約は今、予約サイトで手続きしています",
		closedReplaced:
			"空きが変わったため、新しい条件で確かめてから押してください",
		closed: "この予約はもう承認を待っていません",
		notInThread: "この予約はこのスレッドにありません",
		onlyRequesterDecides: (requester: string) =>
			`この予約を決められるのは、依頼した ${requester} だけです`,
		onlyRequesterSendsCode: (requester: string) =>
			`この予約の確認コードを送れるのは、依頼した ${requester} だけです`,
		onlyRequesterCancels: (requester: string) =>
			`この予約を取り消せるのは、依頼した ${requester} だけです`,
		codeNotAccepted:
			"予約サイトがコードを受け付けませんでした。届いたコードをもう一度確かめて返信してください",
		cancelLost:
			"予約サイトとのやり取りが途中で切れ、取り消せたかどうか分かりません。予約サイトか確認メールで確かめてください",
		cancelHandedOff: (reason: string) =>
			`予約サイトでの取り消しは手で続ける必要があります（${reason}）`,
		cancelBusy:
			"予約サイトで別の操作が進んでいるため取り消せませんでした。少し待ってからもう一度取り消してください",
		notCompleted: "予約サイトでの操作が完了しなかったため、予約していません",
		connectionLost: "予約サイトとのやり取りが途中で切れました",
		confirmLost:
			"予約サイトとのやり取りが途中で切れ、予約できたかどうか分かりません。予約サイトか確認メールで確かめてください",
		noSlotSameDay: (change: string) =>
			`${change}。同じ日に空いている枠が見つからなかったため、予約していません`,
		rebookFailed: (change: string) =>
			`${change}。新しい枠で予約をやり直せませんでした`,
		rebookFailedBecause: (change: string, reason: string) =>
			`${change}。新しい枠で予約をやり直せませんでした: ${reason}`,
		changedAgain: (change: string, next: string) =>
			`${change}。空きが続けて変わったため、予約していません: ${next}`,
		changedWithSeat: (change: string, seatType: string) =>
			`${change}（新しい枠の席: ${seatType}）`,
		eventTitle: (venue: string, party: string) => `${venue}（${party}）`,
		eventPartyAndName: (party: string, name: string) => `${party}・${name}`,
		eventRequests: (requests: string) => `要望: ${requests}`,
		/** Where a booking stands, for refusals and replies that say so. */
		status: {
			awaiting_approval: "カードの承認を待っています",
			confirming: "予約サイトで確定している最中です",
			cancelling: "取り消している最中です",
			awaiting_code: "確認コードを待っています",
			booked: "予約が確定しています",
			handed_off: "予約ページでの手続きを人に引き継いでいます",
			failed: "予約できずに終わっています",
			cancelled: "取り消し済みです",
			replaced: "条件が変わり、別の予約に置き換わっています",
		},
		/** @param status One of `status`. */
		statusReply: (status: string) => status,
		pickTargets: {
			awaiting_code: {
				one: "確認コードを待っている予約",
				many: "確認コードを待っている予約",
			},
			cancellable: { one: "取り消せる予約", many: "取り消せる予約" },
		},
		describeBooking: (id: string, venue: string, at: string, party: string) =>
			`${id}: ${venue} ${at} ${party}`,
		empty: (label: string) => `${label}が空です`,
		labels: {
			venue: "店の名前",
			storeUrl: "店の予約ページの URL",
			bookerName: "予約者の名前",
			phone: "電話番号",
			timeFrom: "時間帯の始まり",
			timeTo: "時間帯の終わり",
		},
		partySizeInvalid: "人数は 1 以上の整数で指定してください",
		notAStoreUrl: (text: string) =>
			`店の予約ページの URL として読めません: ${text}`,
		namedNotInThread: (id: string) => `予約 ${id} はこのスレッドにありません`,
		/** @param target One of `pickTargets`. */
		noneOfMine: (target: BookingNoun) =>
			`このスレッドにあなたの${target.one}はありません`,
		/** @param target One of `pickTargets`. */
		manyOfMine: (target: BookingNoun, count: number, list: string) =>
			`あなたの${target.many}が ${count} 件あります。どれか確かめて booking_id を指定してください:\n${list}`,
		prepareUnreachable:
			"予約サイトを操作する仕組みにつながらず、予約の準備ができませんでした。しばらくしてからやり直してください",
		prepared:
			"予約ページに入力し、送信の手前で止めました。カードの内容でよければ「予約する」を押してください（押せるのは依頼した人だけです）。まだ予約は確定していません",
		preparedHandedOff: (reason: string, url: string) =>
			`${reason}。カードのリンクから予約ページで続きを操作してください: ${url}`,
		prepareFailed: (reason: string) =>
			`予約の準備ができませんでした: ${reason}`,
		emailInvalid: (email: string) => `メールアドレスとして読めません: ${email}`,
		emailUnknown:
			"予約に使うメールアドレスが分かりません。メールアドレスを聞くか、「Google と連携して」と頼んでもらってください",
		startsAtInvalid: (value: string) =>
			`来店日時は 2026-12-24T19:30:00+09:00 のように、時差つきで指定してください: ${value}`,
		startsAtPast: (text: string) => `来店日時 ${text} は過ぎています`,
		phoneInvalid: (phone: string) => `電話番号として読めません: ${phone}`,
		nameNotSplit: (name: string) =>
			`予約サイトは姓と名を別々に求めるため、「${name}」のどこまでが姓かを聞いて、「山田 太郎」のように姓と名を空白で分けて指定してください`,
		timeRangeReversed: (from: string, to: string) =>
			`時間帯の始まり（${from}）が終わり（${to}）より後になっています`,
		unsupportedSite: (host: string) =>
			`${host} の空きは調べられません。今調べられる予約サイトは TableCheck だけです`,
		searchUnreachable:
			"予約サイトを操作する仕組みにつながらず、空きを調べられませんでした。しばらくしてからやり直してください",
		searchHandedOff: (reason: string, url: string) =>
			`空きを調べられませんでした。${reason}。予約ページで続きを操作してください: ${url}`,
		searchFailed: (reason: string) => `空きを調べられませんでした: ${reason}`,
		dateInvalid: (value: string) =>
			`日付は YYYY-MM-DD で指定してください: ${value}`,
		noSuchDate: (text: string) => `${text} という日付はありません`,
		timeInvalid: (label: string, value: string) =>
			`${label}は 24 時間制の HH:MM で指定してください: ${value}`,
		codeEmpty: "確認コードが空です",
		codeInvalid: (code: string) =>
			`確認コードとして読めません: ${code}。届いたコードをそのまま返信してください`,
		/** @param status One of `status`. */
		notAwaitingCode: (booking: string, status: string) =>
			`予約 ${booking} は確認コードを待っていません（${status}）`,
		codeSlotChanged:
			"空きが変わったため予約していません。新しい条件のカードで確かめて「予約する」を押してください",
		codeHandedOff:
			"予約サイトでの手続きを人にお願いする必要があります。カードのリンクから続きを操作してください",
		codeFailed: (reason: string | null) =>
			`予約できませんでした: ${reason ?? "理由は分かりません"}`,
		/** @param status One of `status`. */
		notCancellable: (booking: string, status: string) =>
			`予約 ${booking} は取り消せません（${status}）`,
		cancelled: (booking: string, number: string | null) =>
			number === null
				? `予約を取り消しました: ${booking}`
				: `予約を取り消しました（予約番号: ${number}）: ${booking}`,
		calendarRemoval: {
			removed: "📅 カレンダーの予定も消しました",
			absent: "📅 カレンダーの予定はもう消えていました",
			unavailable:
				"📅 カレンダーに書ける Google 連携が無いため、予定は消せていません。手で消してください",
			failed: "📅 カレンダーの予定を消せませんでした。手で消してください",
		},
		kept: (reason: string) =>
			`予約を取り消せませんでした。予約はまだ有効です: ${reason}`,
		cancelOnPage: (url: string) => `予約ページで取り消してください: ${url}`,
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`operation は ${allowed.join("・")} のどれかで指定してください: ${given}`,
	},
	en: {
		weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
		dateTime: (at: VenueDateTime) =>
			`${at.weekday}, ${MONTHS_EN[Number(at.month) - 1] ?? at.month} ${Number(at.day)}, ${at.year} at ${at.hour}:${at.minute}`,
		partySize: (count: number) =>
			count === 1 ? "1 person" : `${count} people`,
		notice: (notice: string) => `⚠️ ${notice}. Please check the new details.`,
		screenshotAlt: "The booking page",
		titles: {
			awaiting_approval: "Book with these details?",
			confirming: "Booking",
			cancelling: "Dropping the booking",
			awaiting_code: "Confirmation code needed",
			booked: "Booked",
			handed_off: "Please continue on the booking page",
			failed: "Could not book",
			cancelled: "Booking dropped",
			replaced: "The details have changed",
		},
		cancelledAfterBookedTitle: "Booking cancelled",
		handoffReason: {
			captcha: "The booking site is asking for an image check (CAPTCHA)",
			payment: "The booking needs card details or payment in advance",
			login:
				"This venue takes no guest bookings, so you need to log in to the booking site",
			phone_only: "This venue does not take bookings online, only by phone",
			unsupported_site: "This booking site is not supported yet",
		},
		venueLine: (venue: string, url: string) => `Venue: ${venue} ${url}`,
		dateTimeLine: (at: string) => `When: ${at}`,
		partySizeLine: (party: string) => `Party: ${party}`,
		nameLine: (name: string) => `Name: ${name}`,
		contactLine: (phone: string, email: string) =>
			`Contact: ${phone} / ${email}`,
		requestsLine: (requests: string | null) =>
			`Requests: ${requests ?? "none"}`,
		confirmButton: "Book",
		abortButton: "Don't book",
		onlyRequesterPresses: (requester: string) =>
			`* Only ${requester}, who asked for it, can press these.`,
		confirming: "⏳ Confirming on the booking site…",
		cancelling: "⏳ Dropping the booking…",
		awaitingCode: (
			requester: string,
			code: { channel: "sms" | "email"; destination: string } | null,
		) => {
			const where =
				code === null
					? "the booking site sent you"
					: `sent to you by ${code.channel === "sms" ? "SMS" : "email"} (${code.destination})`;
			return `🔑 ${requester} Please reply in this thread with the confirmation code ${where}. The booking page closes in about 10 minutes.`;
		},
		failed: (reason: string | null) =>
			`❌ ${reason ?? "The reason is not known."}`,
		droppedBeforeBooking: (requester: string) =>
			`Nothing was booked (${requester} dropped it).`,
		cancelledAfterBooked: (requester: string, number: string | null) =>
			number === null
				? `The booking was cancelled (${requester} cancelled it).`
				: `The booking was cancelled (${requester} cancelled it; booking number: ${number}).`,
		replaced:
			"The availability changed, so nothing was booked with these details. Please check the card with the new details.",
		bookedReport: (
			requester: string,
			venue: string,
			at: string,
			party: string,
		) =>
			`✅ ${requester} Your booking at ${venue} on ${at} for ${party} is confirmed.`,
		reminder: (requester: string, venue: string, at: string, party: string) =>
			`🔔 ${requester} Your booking at ${venue} is tomorrow: ${at}, ${party}.`,
		bookingNumber: (number: string | null) =>
			number === null
				? "Booking number: not shown on the booking site"
				: `Booking number: ${number}`,
		bookedLine: (number: string | null) =>
			number === null
				? "✅ The booking is confirmed (no booking number was shown)."
				: `✅ The booking is confirmed. Booking number: ${number}`,
		linkMail:
			'🔗 No mailbox that the confirmation mail can be searched in is connected. Ask me to "connect my mail" to connect one, and from your next booking on I will also check the confirmation mail.',
		relinkGoogle:
			'🔗 Your Google connection cannot write to your calendar. Ask me to "connect Google" to connect it again, and from your next booking on I will also add the event.',
		mail: {
			matched: "📧 The confirmation mail has arrived.",
			not_found:
				"📧 No confirmation mail was found yet. If none arrives, please check on the booking site.",
			unavailable:
				"📧 The confirmation mail was not checked, as no mailbox that can be searched is connected.",
			failed: "📧 Could not search for the confirmation mail.",
		},
		calendarAdded: (url: string | null) =>
			url === null
				? "📅 Added the event to your calendar."
				: `📅 Added the event to your calendar: ${url}`,
		calendarUnavailable:
			"📅 The event was not added, as there is no Google connection that can write to your calendar.",
		calendarFailed:
			"📅 Could not add the event to your calendar. Please add it yourself.",
		handoff: (reason: string) => `🙋 ${reason}`,
		handoffWithoutReason: "Please continue on the booking page.",
		continueOnPage: (url: string) =>
			`Please continue on the booking page, with the details filled in: ${url}`,
		closedInProgress:
			"This booking is being processed on the booking site right now.",
		closedReplaced:
			"The availability changed. Please check the new details before pressing.",
		closed: "This booking is no longer waiting for approval.",
		notInThread: "This booking is not in this thread.",
		onlyRequesterDecides: (requester: string) =>
			`Only ${requester}, who asked for this booking, can decide on it.`,
		onlyRequesterSendsCode: (requester: string) =>
			`Only ${requester}, who asked for this booking, can send its confirmation code.`,
		onlyRequesterCancels: (requester: string) =>
			`Only ${requester}, who asked for this booking, can cancel it.`,
		codeNotAccepted:
			"The booking site did not accept the code. Please check the code you received and reply with it again.",
		cancelLost:
			"The connection to the booking site was cut, so it is not known whether the booking was cancelled. Please check on the booking site or in the confirmation mail.",
		cancelHandedOff: (reason: string) =>
			`The cancellation has to be finished by hand on the booking site (${reason}).`,
		cancelBusy:
			"Could not cancel, as another operation is under way on the booking site. Please wait a little and cancel again.",
		notCompleted:
			"Nothing was booked, as the operation on the booking site did not complete.",
		connectionLost: "The connection to the booking site was cut",
		confirmLost:
			"The connection to the booking site was cut, so it is not known whether the booking went through. Please check on the booking site or in the confirmation mail.",
		noSlotSameDay: (change: string) =>
			`${change}. Nothing was booked, as no free slot was found on the same day.`,
		rebookFailed: (change: string) =>
			`${change}. Could not book again with the new slot.`,
		rebookFailedBecause: (change: string, reason: string) =>
			`${change}. Could not book again with the new slot: ${reason}`,
		changedAgain: (change: string, next: string) =>
			`${change}. Nothing was booked, as the availability changed again: ${next}`,
		changedWithSeat: (change: string, seatType: string) =>
			`${change} (seat in the new slot: ${seatType})`,
		eventTitle: (venue: string, party: string) => `${venue} (${party})`,
		eventPartyAndName: (party: string, name: string) => `${party}, ${name}`,
		eventRequests: (requests: string) => `Requests: ${requests}`,
		status: {
			awaiting_approval: "it is waiting for approval on its card",
			confirming: "it is being confirmed on the booking site",
			cancelling: "it is being cancelled",
			awaiting_code: "it is waiting for a confirmation code",
			booked: "it is booked",
			handed_off:
				"it has been handed over to a person to finish on the booking page",
			failed: "it ended without being booked",
			cancelled: "it has been cancelled",
			replaced: "the details changed and another booking replaced it",
		},
		statusReply: (status: string) => `${capitalize(status)}.`,
		pickTargets: {
			awaiting_code: {
				one: "booking waiting for a confirmation code",
				many: "bookings waiting for a confirmation code",
			},
			cancellable: {
				one: "booking that can be cancelled",
				many: "bookings that can be cancelled",
			},
		},
		describeBooking: (id: string, venue: string, at: string, party: string) =>
			`${id}: ${venue} on ${at} for ${party}`,
		empty: (label: string) => `${capitalize(label)} is empty.`,
		labels: {
			venue: "the venue's name",
			storeUrl: "the URL of the venue's booking page",
			bookerName: "the name to book under",
			phone: "the phone number",
			timeFrom: "the start of the time range",
			timeTo: "the end of the time range",
		},
		partySizeInvalid: "Give the party size as a whole number of 1 or more.",
		notAStoreUrl: (text: string) =>
			`Not readable as the URL of a venue's booking page: ${text}`,
		namedNotInThread: (id: string) => `Booking ${id} is not in this thread.`,
		noneOfMine: (target: BookingNoun) =>
			`You have no ${target.one} in this thread.`,
		manyOfMine: (target: BookingNoun, count: number, list: string) =>
			`You have ${count} ${target.many}. Check which one and give its booking_id:\n${list}`,
		prepareUnreachable:
			"Could not reach the service that operates booking sites, so the booking was not prepared. Please try again later.",
		prepared:
			'I filled in the booking page and stopped just before sending it. If the card looks right, please press "Book" (only the person who asked can press it). Nothing is booked yet.',
		preparedHandedOff: (reason: string, url: string) =>
			`${reason}. Please continue on the booking page from the card's link: ${url}`,
		prepareFailed: (reason: string) =>
			`Could not prepare the booking: ${reason}`,
		emailInvalid: (email: string) =>
			`Not readable as an email address: ${email}`,
		emailUnknown:
			'The email address to book with is not known. Ask for one, or have them ask me to "connect Google".',
		startsAtInvalid: (value: string) =>
			`Give the time of the visit with its UTC offset, like 2026-12-24T19:30:00+09:00: ${value}`,
		startsAtPast: (text: string) =>
			`The time of the visit, ${text}, has already passed.`,
		phoneInvalid: (phone: string) => `Not readable as a phone number: ${phone}`,
		nameNotSplit: (name: string) =>
			`The booking site asks for the family name and the given name separately. Ask which part of "${name}" is the family name, and give it with a space between them, like "山田 太郎".`,
		timeRangeReversed: (from: string, to: string) =>
			`The start of the time range (${from}) is after its end (${to}).`,
		unsupportedSite: (host: string) =>
			`Cannot look up free slots on ${host}. TableCheck is the only booking site that can be searched for now.`,
		searchUnreachable:
			"Could not reach the service that operates booking sites, so no free slots were looked up. Please try again later.",
		searchHandedOff: (reason: string, url: string) =>
			`Could not look up free slots. ${reason}. Please continue on the booking page: ${url}`,
		searchFailed: (reason: string) => `Could not look up free slots: ${reason}`,
		dateInvalid: (value: string) => `Give the date as YYYY-MM-DD: ${value}`,
		noSuchDate: (text: string) => `There is no such date as ${text}.`,
		timeInvalid: (label: string, value: string) =>
			`Give ${label} as HH:MM in 24 hours: ${value}`,
		codeEmpty: "The confirmation code is empty.",
		codeInvalid: (code: string) =>
			`Not readable as a confirmation code: ${code}. Please reply with the code exactly as you received it.`,
		notAwaitingCode: (booking: string, status: string) =>
			`Booking ${booking} is not waiting for a confirmation code: ${status}.`,
		codeSlotChanged:
			'Nothing was booked, as the availability changed. Please check the card with the new details and press "Book".',
		codeHandedOff:
			"A person needs to finish this on the booking site. Please continue from the card's link.",
		codeFailed: (reason: string | null) =>
			`Could not book: ${reason ?? "the reason is not known."}`,
		notCancellable: (booking: string, status: string) =>
			`Booking ${booking} cannot be cancelled: ${status}.`,
		cancelled: (booking: string, number: string | null) =>
			number === null
				? `Cancelled the booking: ${booking}`
				: `Cancelled the booking (booking number: ${number}): ${booking}`,
		calendarRemoval: {
			removed: "📅 Also removed the event from your calendar.",
			absent: "📅 The event was already gone from your calendar.",
			unavailable:
				"📅 The event was not removed, as there is no Google connection that can write to your calendar. Please remove it yourself.",
			failed:
				"📅 Could not remove the event from your calendar. Please remove it yourself.",
		},
		kept: (reason: string) =>
			`Could not cancel the booking. It is still booked: ${reason}`,
		cancelOnPage: (url: string) =>
			`Please cancel it on the booking page: ${url}`,
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`Give the operation as one of ${allowed.join(", ")}: ${given}`,
	},
});

/** The words of one locale; see {@link bookingWords}. */
export type BookingWords = ReturnType<typeof bookingWords>;
