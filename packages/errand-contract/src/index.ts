/**
 * agent 本体と予約用 Worker `apps/errand` が Service Binding の RPC で
 * やり取りする型。実装は持たない。
 *
 * errand は LLM を使わず、サイトごとに決まった手順でブラウザを操作する。
 * スクリーンショットは PNG の `Uint8Array` で返し、agent 側が `SNAPSHOTS` に置く
 * （errand は R2 を持たない）。
 */

/**
 * errand が操作できる予約サイト。
 * 今は TableCheck のゲスト予約だけで、ログインや ID・cookie の保存は扱わない。
 */
export type ErrandSite = "tablecheck";

/**
 * errand が人の読む文（`Booking.reason`・`ErrandFailed.reason`・`ErrandSlotChanged.change`）を書く言語。
 * RPC の各メソッドに任意で渡す。渡さない呼び出しと、言語を知らない値は `ja` として扱うので、
 * agent と errand のどちらを先にデプロイしても動く。
 * 席の種類・サイトのエラー表示・ブラウザのエラーなど、サイトや外から来た表記は訳さずそのまま載せる。
 */
export type ErrandLocale = "ja" | "en";

/** 時刻。24 時間制の `HH:MM`（例: `"19:30"`）。店の現地時刻として扱う。 */
export type TimeOfDay = string;

/** 日付。`YYYY-MM-DD`（例: `"2026-12-24"`）。店の現地日付として扱う。 */
export type LocalDate = string;

/**
 * 日時。タイムゾーンのオフセット付き ISO 8601（例: `"2026-12-24T19:30:00+09:00"`）。
 * 店の現地時刻とオフセットをそのまま載せ、UTC には直さない。
 */
export type LocalDateTime = string;

/** PNG で符号化したスクリーンショットのバイト列。 */
export type PngBytes = Uint8Array;

/**
 * 空き枠の検索条件。`searchSlots` に渡す。
 */
export interface SlotQuery {
	/** 予約サイト。`storeUrl` をどの手順で操作するかを決める。 */
	site: ErrandSite;
	/** 予約サイト上の店のページの URL。 */
	storeUrl: string;
	/** 来店する日付。 */
	date: LocalDate;
	/** 来店したい時間帯。開始時刻がこの範囲（両端を含む）に入る枠だけを返す。 */
	timeRange: {
		/** 時間帯の始まり。 */
		from: TimeOfDay;
		/** 時間帯の終わり。 */
		to: TimeOfDay;
	};
	/** 人数。1 以上の整数。 */
	partySize: number;
}

/**
 * 予約できる空き枠。`searchSlots` が返す。
 */
export interface Slot {
	/** 来店の開始日時。 */
	startsAt: LocalDateTime;
	/** 席の種類（例: `"カウンター"`、`"個室"`）。サイトの表記をそのまま載せる。種類が示されていなければ `null`。 */
	seatType: string | null;
	/** この枠を選んだ状態の予約ページの URL。人に引き継ぐときや承認カードのリンクに使う。 */
	bookingUrl: string;
}

/**
 * 予約に入力する内容。`prepareBooking` に渡し、`Booking.details` にそのまま残る。
 */
export interface BookingDetails {
	/** 予約サイト上の店のページの URL。サイトは URL から判別する。 */
	storeUrl: string;
	/** 来店の開始日時。 */
	startsAt: LocalDateTime;
	/** 人数。1 以上の整数。 */
	partySize: number;
	/** 予約者の氏名。 */
	name: string;
	/** 予約者の電話番号。サイトの入力欄にそのまま入れる。 */
	phone: string;
	/** 予約者のメールアドレス。確認コードや予約確認が届く先にもなる。 */
	email: string;
	/** 店への要望（アレルギー、記念日など）。無ければ `null`。 */
	requests: string | null;
}

/**
 * 予約の状態。
 *
 * - `prepared`: 入力を済ませ、確定ボタンを押す手前で止めている。人の承認を待つ。
 * - `confirming`: 承認を受けて確定の操作をしている最中。
 * - `awaiting_code`: サイトが確認コードを求めている。`submitCode` を待つ。
 * - `booked`: 予約が確定した。
 * - `failed`: errand の手順では進められず終わった。`Booking.reason` に理由がある。
 * - `handed_off`: 人が予約ページで続きを操作する必要がある。`Booking.reason` に理由がある。
 * - `cancelled`: 確定前に取りやめたか、確定した予約を取り消した。
 */
export type BookingStatus =
	| "prepared"
	| "confirming"
	| "awaiting_code"
	| "booked"
	| "failed"
	| "handed_off"
	| "cancelled";

/**
 * errand が持つ予約 1 件。`prepareBooking` で作られ、以降の操作は `id` で指す。
 * 予約者の情報を持ち続けないよう、終わった予約（`failed`・`handed_off`・`cancelled` になったもの、来店日を過ぎた
 * `booked`、`slot_changed` で残った `prepared`）は 7 日たつと消え、以降の操作では見つからない予約として扱う。
 */
export interface Booking {
	/** errand が採番する予約の ID。予約サイトの予約番号とは別物。 */
	id: string;
	/** 今の状態。 */
	status: BookingStatus;
	/** 予約に入力した内容。 */
	details: BookingDetails;
	/** 予約サイトが確定時に発行した予約番号。`booked` と、確定後に取り消した `cancelled` でだけ値がある。 */
	confirmationNumber: string | null;
	/**
	 * `failed` または `handed_off` になった理由を人が読める文で書いたもの。それ以外の状態では `null`。
	 * その状態にした呼び出しの言語で書き、期限切れなど呼び出しの無い場面では予約の言語で書く。
	 */
	reason: string | null;
}

/**
 * 人に引き継ぐ理由。
 *
 * - `captcha`: CAPTCHA を解く必要がある。
 * - `payment`: カード情報の入力や事前決済が要る。
 * - `login`: ゲスト予約ができず、サイトへのログインが要る。
 * - `phone_only`: Web では予約できず、電話でしか受け付けていない。
 * - `unsupported_site`: errand がそのサイトの手順を持っていない。`url` は渡された店のページの URL のまま。
 */
export type HandoffReason =
	| "captcha"
	| "payment"
	| "login"
	| "phone_only"
	| "unsupported_site";

/**
 * 確認コードの送り先の種類。
 */
export type CodeChannel = "sms" | "email";

/**
 * 操作が成功した結果。`T` は操作ごとの中身。
 */
export type ErrandOk<T> = { kind: "ok" } & T;

/**
 * サイトが確認コードを求めて止まった結果。予約は `awaiting_code` になる。
 * 人にコードを聞き、`submitCode` で渡す。
 */
export interface ErrandNeedsCode {
	kind: "needs_code";
	/** `awaiting_code` になった予約。 */
	booking: Booking;
	/** コードが届いた経路。 */
	channel: CodeChannel;
	/** コードが届いた先。サイトの表示どおり（伏せ字のこともある）の電話番号かメールアドレス。 */
	destination: string;
	/** コード入力欄を表示している画面。 */
	screenshot: PngBytes;
}

/**
 * 承認を受けたときから枠や条件が変わっていた結果。errand は確定せずに止まる。
 * 予約は `prepared` のまま残るが、その予約の内容は差し替えられない。
 * `cancelBooking` で取りやめ、`alternatives` から選んだ枠の `BookingDetails` で `prepareBooking` をやり直し、
 * 新しい予約について人の承認を取ってから `confirmBooking` を呼ぶ。同じ ID で `confirmBooking` を呼び直してはいけない。
 */
export interface ErrandSlotChanged {
	kind: "slot_changed";
	/** `prepared` のままの予約。内容は差し替えられないので、取り消してから作り直す。 */
	booking: Booking;
	/** 何が変わったかを人が読める文で書いたもの（例: 「19:30 の枠が埋まり 20:00 のみ空いている」）。 */
	change: string;
	/** 同じ日付と人数で今空いている枠。取り直す承認の候補に使う。見つからなければ空。 */
	alternatives: Slot[];
	/** 変わったことが分かる画面。 */
	screenshot: PngBytes;
}

/**
 * errand の手順では進められず、人に予約ページを開いてもらう結果。
 * 予約がある操作では、その予約は `handed_off` になる。
 */
export interface ErrandHandoff {
	kind: "handoff";
	/** 引き継ぐ理由。 */
	reason: HandoffReason;
	/** 分かっている条件（日時・人数・連絡先など）を埋めた状態の予約ページの URL。 */
	url: string;
	/** `handed_off` になった予約。予約を作る前に止まったときは `null`。 */
	booking: Booking | null;
	/** 止まったときの画面。撮れなかったときは `null`。 */
	screenshot: PngBytes | null;
}

/**
 * 操作が失敗して終わった結果。予約がある操作では、その予約は `failed` になる。
 * ただし確定済みの予約の取り消しに失敗したときは、予約はサイトに残っているので `booked` のままにする。
 */
export interface ErrandFailed {
	kind: "failed";
	/** 失敗の理由を人が読める文で書いたもの。 */
	reason: string;
	/** `failed` になった予約（取り消しに失敗したときは `booked` のまま）。予約を作る前に止まったときや、対象の予約が無いときは `null`。 */
	booking: Booking | null;
	/** 失敗したときの画面。撮れなかったときは `null`。 */
	screenshot: PngBytes | null;
}

/**
 * 予約の今の状態ではその操作を受け付けず、何もしなかった結果。
 * 確定・確認コードの入力・取り消しの最中に同じ予約へ操作が重なったときや、
 * `confirmBooking` を `prepared` 以外の予約に、`submitCode` を `awaiting_code` 以外の予約に、
 * `cancelBooking` を確定の最中か既に終わった（`failed`・`handed_off`・`cancelled`）予約に呼んだときに返す。
 * 重なった操作で二重に確定しないためのもので、呼んだ側は `booking.status` を見て先の操作の結果を待つ。
 */
export interface ErrandUnchanged {
	kind: "unchanged";
	/** 今の状態の予約。 */
	booking: Booking;
}

/** `searchSlots` の結果。成功なら条件に合う空き枠を開始日時の順に返す（空のこともある）。 */
export type SearchSlotsResult =
	| ErrandOk<{ slots: Slot[] }>
	| ErrandHandoff
	| ErrandFailed;

/**
 * `prepareBooking` の結果。成功なら `prepared` の予約と、確定ボタンの手前の画面を返す。
 * 画面は承認カードに載せる。
 */
export type PrepareBookingResult =
	| ErrandOk<{ booking: Booking; screenshot: PngBytes }>
	| ErrandSlotChanged
	| ErrandHandoff
	| ErrandFailed;

/**
 * `confirmBooking` と `submitCode` の結果。成功なら `booked` の予約と、予約完了の画面を返す。
 * 画面は報告に載せる。`submitCode` でコードが違っていたときは `needs_code` を返し直す。
 */
export type CompleteBookingResult =
	| ErrandOk<{ booking: Booking; screenshot: PngBytes }>
	| ErrandNeedsCode
	| ErrandSlotChanged
	| ErrandUnchanged
	| ErrandHandoff
	| ErrandFailed;

/**
 * `cancelBooking` の結果。成功なら `cancelled` の予約を返す。
 * 確定前の予約はサイトを操作せずに取りやめるので `screenshot` は `null`、
 * 確定済みの予約はサイトで取り消した後の画面を返す。
 */
export type CancelBookingResult =
	| ErrandOk<{ booking: Booking; screenshot: PngBytes | null }>
	| ErrandUnchanged
	| ErrandHandoff
	| ErrandFailed;

/**
 * errand が `WorkerEntrypoint` として公開する RPC。
 * agent は Service Binding 越しにこのメソッドを呼ぶ。
 * サイトでの失敗は例外にせず結果の `kind` で返し、例外は errand 自体の不具合か通信の失敗に限る。
 */
export interface ErrandService {
	/**
	 * 条件に合う空き枠を予約サイトで探す。予約は作らない。
	 *
	 * @param locale 失敗の理由を書く言語。省略時は `ja`。
	 */
	searchSlots(
		query: SlotQuery,
		locale?: ErrandLocale,
	): Promise<SearchSlotsResult>;

	/**
	 * 予約ページに内容を入力し、確定ボタンを押す手前で止める。
	 * 成功すると `prepared` の予約を作る。人の承認を得てから `confirmBooking` を呼ぶ。
	 *
	 * @param locale 結果の文を書く言語。省略時は `ja`。予約の言語として残し、以降の呼び出しで言語を省いたときと、
	 *   確認コードの期限切れなど呼び出しの無い場面の文に使う。
	 */
	prepareBooking(
		details: BookingDetails,
		locale?: ErrandLocale,
	): Promise<PrepareBookingResult>;

	/**
	 * `prepared` の予約を確定する。人の承認を受けた後にだけ呼ぶ。
	 * 確認コードを求められたら `needs_code` で止まる。
	 *
	 * @param locale 結果の文を書く言語。省略時は予約の言語。
	 */
	confirmBooking(
		bookingId: string,
		locale?: ErrandLocale,
	): Promise<CompleteBookingResult>;

	/**
	 * `awaiting_code` の予約に、人から受け取った確認コードを入力して確定を続ける。
	 *
	 * @param locale 結果の文を書く言語。省略時は予約の言語。
	 */
	submitCode(
		bookingId: string,
		code: string,
		locale?: ErrandLocale,
	): Promise<CompleteBookingResult>;

	/**
	 * 予約を取りやめる。確定前ならその場で止め、確定済みならサイトで取り消す。
	 *
	 * @param locale 結果の文を書く言語。省略時は予約の言語。
	 */
	cancelBooking(
		bookingId: string,
		locale?: ErrandLocale,
	): Promise<CancelBookingResult>;

	/** 予約の今の状態を返す。その ID の予約が無ければ `null`。`reason` は書いたときの言語のまま返す。 */
	getBooking(bookingId: string): Promise<Booking | null>;
}
