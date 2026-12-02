import { dictionary, type Locale } from "../../i18n/locale";

/** The two dates of a stay that `search_hotels` checks. */
export type StayDate = "checkin" | "checkout";

const NUMBER_LOCALES: Record<Locale, string> = { ja: "ja-JP", en: "en-US" };

/**
 * The words `search_hotels` shows: the reasons a search is refused or failed (`ToolError`), and the list of
 * hotels in its `reply` and each plan's `meals`.
 *
 * @example
 *   searchHotelsWords(locale).hotelLine({ ... });
 */
export const searchHotelsWords = dictionary({
	ja: {
		notConfigured:
			"楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
		badDate: (date: StayDate, value: string) =>
			`${date === "checkin" ? "チェックイン日" : "チェックアウト日"}は YYYY-MM-DD で指定してください: ${value}`,
		noSuchDate: (text: string) => `${text} という日付はありません`,
		checkinPast: (checkin: string) =>
			`チェックイン日（${checkin}）はもう過ぎています`,
		checkoutNotAfter: (checkout: string, checkin: string) =>
			`チェックアウト日（${checkout}）はチェックイン日（${checkin}）より後にしてください`,
		rateLimited:
			"楽天トラベルへの問い合わせが短い間に重なったため、楽天に止められました。1分ほどおいてからやり直してください",
		unauthorized:
			"楽天ウェブサービスがアプリ ID かアクセスキーを受け付けませんでした。管理者に楽天の設定を確かめるよう頼んでください",
		badRequest: (description: string | null) =>
			`楽天トラベルが検索の条件を受け付けませんでした${description === null ? "" : `（${description}）`}。日付・人数・場所を見直してください`,
		unavailable:
			"楽天トラベルから答えが得られず、空室を調べられませんでした。しばらくしてからやり直してください",
		hotelLine: (hotel: {
			name: string;
			plan: string;
			meals: string;
			totalYen: number | null;
			url: string;
		}) =>
			`- **${hotel.name}** ${hotel.plan}（${hotel.meals}）${
				hotel.totalYen === null
					? "料金は予約ページで"
					: `合計 ${hotel.totalYen.toLocaleString(NUMBER_LOCALES.ja)}円`
			} [予約ページ](${hotel.url})`,
		noVacancy:
			"空室のある宿は見つかりませんでした。日程・場所・予算を変えて探せます",
		meals: {
			both: "朝食・夕食付き",
			breakfast: "朝食付き",
			dinner: "夕食付き",
			none: "食事なし",
		},
		rooms: (max: number) =>
			`部屋数は 1 から ${max} の整数で指定してください`,
		adults: "大人の人数は 1 以上の整数で指定してください",
		adultsNotSplit: (adults: number, rooms: number) =>
			`楽天トラベルは1部屋あたりの人数で探すため、大人 ${adults} 人を ${rooms} 部屋に同じ人数ずつ分けられる組み合わせにしてください`,
		maxCharge: "上限の料金は 1 円以上の整数で指定してください",
		placeAndPoint: "場所は地名か緯度・経度のどちらか一方で指定してください",
		noPlace: "場所（地名、または緯度・経度）を指定してください",
		badPoint: "緯度・経度は両方とも度の数値（世界測地系）で指定してください",
		radius: (min: number, max: number) =>
			`半径は ${min} から ${max} km の間で指定してください`,
	},
	en: {
		notConfigured:
			"Rakuten isn't set up, so hotels can't be searched. Ask an administrator to set the Rakuten Web Service application ID and access key",
		badDate: (date: StayDate, value: string) =>
			`Give the ${date === "checkin" ? "check-in" : "check-out"} date as YYYY-MM-DD: ${value}`,
		noSuchDate: (text: string) => `There is no such date as ${text}`,
		checkinPast: (checkin: string) =>
			`The check-in date (${checkin}) has already passed`,
		checkoutNotAfter: (checkout: string, checkin: string) =>
			`Make the check-out date (${checkout}) later than the check-in date (${checkin})`,
		rateLimited:
			"Too many requests reached Rakuten Travel in a short time, so Rakuten stopped them. Wait about a minute and try again",
		unauthorized:
			"The Rakuten Web Service didn't accept the application ID or access key. Ask an administrator to check the Rakuten settings",
		badRequest: (description: string | null) =>
			`Rakuten Travel didn't accept the search conditions${description === null ? "" : ` (${description})`}. Check the dates, number of guests and place`,
		unavailable:
			"No answer came from Rakuten Travel, so vacancies couldn't be checked. Try again in a while",
		hotelLine: (hotel: {
			name: string;
			plan: string;
			meals: string;
			totalYen: number | null;
			url: string;
		}) =>
			`- **${hotel.name}** ${hotel.plan} (${hotel.meals}) ${
				hotel.totalYen === null
					? "price on the booking page"
					: `¥${hotel.totalYen.toLocaleString(NUMBER_LOCALES.en)} total`
			} [Booking page](${hotel.url})`,
		noVacancy:
			"No hotels with a vacancy were found. You can search again with other dates, places or budgets",
		meals: {
			both: "breakfast and dinner",
			breakfast: "breakfast",
			dinner: "dinner",
			none: "no meals",
		},
		rooms: (max: number) =>
			`Give the number of rooms as a whole number from 1 to ${max}`,
		adults: "Give the number of adults as a whole number of 1 or more",
		adultsNotSplit: (adults: number, rooms: number) =>
			`Rakuten Travel searches by the number of guests per room, so ${adults === 1 ? "1 adult" : `${adults} adults`} must split evenly across ${rooms} rooms. Change the number of adults or rooms`,
		maxCharge:
			"Give the maximum charge as a whole number of 1 yen or more",
		placeAndPoint:
			"Give the place either as a place name or as a latitude and longitude, not both",
		noPlace: "Give the place (a place name, or a latitude and longitude)",
		badPoint:
			"Give both the latitude and the longitude as numbers of degrees (WGS84)",
		radius: (min: number, max: number) =>
			`Give the radius between ${min} and ${max} km`,
	},
});
