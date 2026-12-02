import { dictionary } from "../messages";

/** A step of the TableCheck adapter, named in the `reason` of a page that lacked what it needed. */
export type TableCheckStep =
	| "openForm"
	| "searchSlots"
	| "chooseTime"
	| "guestDetails"
	| "confirmPage"
	| "submit"
	| "enterCode"
	| "cancel";

/** What a step of the TableCheck adapter looks for on a page, named in the `reason` when it is missing. */
export type TableCheckElement =
	| "partySizeSelect"
	| "dateField"
	| "timeSelect"
	| "availability"
	| "lastNameField"
	| "firstNameField"
	| "phoneField"
	| "emailField"
	| "requestsField"
	| "toConfirmButton"
	| "bookButton"
	| "numberOrCodeField"
	| "codeField"
	| "codeSubmitButton"
	| "cancelButton"
	| "cancelConfirmation"
	| "cancelConfirmButton"
	| "cancelledMark"
	| "confirmationNumber";

/**
 * The words of the TableCheck adapter's errors, which become `reason`s. What the site shows (its messages, the
 * reservation number, the labels of its times) is passed in as it is and not translated.
 */
export interface TableCheckWords {
	/** The page lacked `missing`, which `step` needed: TableCheck changed the page. */
	siteChanged(step: string, missing: string): string;
	steps: Record<TableCheckStep, string>;
	elements: Record<TableCheckElement, string>;
	/** The time of a time option, for one whose label (as the site shows it) could not be read. */
	timeOfOption(label: string): string;
	/** The date `date`, for a date field that showed `shown` instead. */
	dateOfField(date: string, shown: string): string;
	/** The shop wants a course or seat category chosen, which a person does on `url`. */
	choiceRequired(url: string): string;
	slotMissing(date: string, time: string, partySize: number): string;
	/** The site rejected the guest's details with `message`, its own text. */
	detailsRejected(message: string): string;
	/** The site rejected the booking with `message`, its own text. */
	bookingRejected(message: string): string;
	noReservationUrl: string;
	/** The booking page shows `shown` (`""` when nothing) as its number, not the booking's `expected`. */
	numberMismatch(shown: string, expected: string | null): string;
	notTableCheck(storeUrl: string): string;
}

/** {@link TableCheckWords} in `locale`. */
export const tableCheckWords = dictionary<TableCheckWords>({
	ja: {
		siteChanged: (step, missing) =>
			`サイトの画面が変わった（手順: ${step}、見つからない: ${missing}）`,
		steps: {
			openForm: "店の予約ページを開く",
			searchSlots: "空き枠の取得",
			chooseTime: "時間の選択",
			guestDetails: "予約者情報の入力",
			confirmPage: "確認画面",
			submit: "予約の送信",
			enterCode: "確認コードの入力",
			cancel: "予約の取り消し",
		},
		elements: {
			partySizeSelect: "人数の選択欄",
			dateField: "日付の入力欄",
			timeSelect: "時間の選択欄",
			availability: "空き状況の表示",
			lastNameField: "姓の入力欄",
			firstNameField: "名の入力欄",
			phoneField: "電話番号の入力欄",
			emailField: "メールの入力欄",
			requestsField: "要望の入力欄",
			toConfirmButton: "確認へのボタン",
			bookButton: "予約を確定するボタン",
			numberOrCodeField: "予約番号か確認コードの入力欄",
			codeField: "確認コードの入力欄",
			codeSubmitButton: "確認コードの送信ボタン",
			cancelButton: "取り消しのボタン",
			cancelConfirmation: "取り消しの確認",
			cancelConfirmButton: "取り消しの確定ボタン",
			cancelledMark: "取り消し済みの表示",
			confirmationNumber: "予約番号",
		},
		timeOfOption: (label) => `時間の選択肢の時刻（「${label}」）`,
		dateOfField: (date, shown) => `${date} の日付（入力欄は「${shown}」）`,
		choiceRequired: (url) =>
			`この店は予約の前にコースか席の種類を選ぶ必要があり、errand では選べない。予約ページから選んで予約する: ${url}`,
		slotMissing: (date, time, partySize) =>
			`${date} ${time} の ${partySize} 名の枠が予約ページに無い`,
		detailsRejected: (message) =>
			`予約者情報が受け付けられなかった: ${message}`,
		bookingRejected: (message) =>
			`サイトが予約を受け付けなかった: ${message}`,
		noReservationUrl:
			"予約のページの URL が残っていない。確認メールのリンクから取り消す必要がある",
		numberMismatch: (shown, expected) =>
			`開いた予約ページの予約番号（${shown || "表示なし"}）が予約の番号（${expected ?? "無し"}）と違う`,
		notTableCheck: (storeUrl) =>
			`${storeUrl} は TableCheck の店のページではない`,
	},
	en: {
		siteChanged: (step, missing) =>
			`The site's page has changed (step: ${step}; not found: ${missing})`,
		steps: {
			openForm: "opening the venue's booking page",
			searchSlots: "reading the open slots",
			chooseTime: "choosing the time",
			guestDetails: "entering the guest's details",
			confirmPage: "the confirmation page",
			submit: "sending the booking",
			enterCode: "entering the confirmation code",
			cancel: "cancelling the booking",
		},
		elements: {
			partySizeSelect: "the party size menu",
			dateField: "the date field",
			timeSelect: "the time menu",
			availability: "the availability message",
			lastNameField: "the last name field",
			firstNameField: "the first name field",
			phoneField: "the phone number field",
			emailField: "the email field",
			requestsField: "the requests field",
			toConfirmButton: "the button to the confirmation page",
			bookButton: "the button that confirms the booking",
			numberOrCodeField:
				"the reservation number or the confirmation code field",
			codeField: "the confirmation code field",
			codeSubmitButton: "the button that sends the confirmation code",
			cancelButton: "the cancel button",
			cancelConfirmation: "the cancellation prompt",
			cancelConfirmButton: "the button that confirms the cancellation",
			cancelledMark: "the cancelled status",
			confirmationNumber: "the reservation number",
		},
		timeOfOption: (label) => `the time of the time option "${label}"`,
		dateOfField: (date, shown) =>
			`the date ${date} (the field shows "${shown}")`,
		choiceRequired: (url) =>
			`This venue requires choosing a course or seating before booking, which errand cannot do. Choose one and book on the booking page: ${url}`,
		slotMissing: (date, time, partySize) =>
			`The booking page has no ${time} slot on ${date} for ${partySize} ${partySize === 1 ? "person" : "people"}`,
		detailsRejected: (message) =>
			`The site did not accept the guest's details: ${message}`,
		bookingRejected: (message) =>
			`The site did not accept the booking: ${message}`,
		noReservationUrl:
			"The booking's page URL was not kept. Cancel it from the link in the confirmation email",
		numberMismatch: (shown, expected) =>
			`The booking page that opened shows reservation number ${shown || "(none)"}, not the booking's ${expected ?? "(none)"}`,
		notTableCheck: (storeUrl) =>
			`${storeUrl} is not a venue page on TableCheck`,
	},
});
