import { dictionary } from "../../i18n/locale";

/**
 * The reasons `search_restaurants` refuses or fails a search (`ToolError`).
 *
 * @example
 *   searchRestaurantsWords(locale).radius(SEARCH_RADII);
 */
export const searchRestaurantsWords = dictionary({
	ja: {
		notConfigured:
			"ホットペッパーの設定がないため、店を探せません。管理者にホットペッパーグルメ Webサービスの API キーの設定を頼んでください",
		noCondition:
			"探す場所か条件（地名や駅名とジャンル、または緯度・経度）を指定してください",
		unauthorized:
			"ホットペッパーグルメ Webサービスが API キーを受け付けませんでした。管理者にホットペッパーの設定を確かめるよう頼んでください",
		badRequest: (description: string | null) =>
			`ホットペッパーグルメが検索の条件を受け付けませんでした${description === null ? "" : `（${description}）`}。場所と条件を見直してください`,
		unavailable:
			"ホットペッパーグルメから答えが得られず、店を調べられませんでした。しばらくしてからやり直してください",
		badPoint: "緯度・経度は両方とも度の数値（世界測地系）で指定してください",
		radius: (radii: readonly number[]) =>
			`半径は ${radii.join("・")} m のどれかで指定してください`,
	},
	en: {
		notConfigured:
			"Hot Pepper isn't set up, so restaurants can't be searched. Ask an administrator to set the Hot Pepper Gourmet Web Service API key",
		noCondition:
			"Give where or what to search (a place or station name and a genre, or a latitude and longitude)",
		unauthorized:
			"The Hot Pepper Gourmet Web Service didn't accept the API key. Ask an administrator to check the Hot Pepper settings",
		badRequest: (description: string | null) =>
			`Hot Pepper Gourmet didn't accept the search conditions${description === null ? "" : ` (${description})`}. Check the place and conditions`,
		unavailable:
			"No answer came from Hot Pepper Gourmet, so restaurants couldn't be searched. Try again in a while",
		badPoint:
			"Give both the latitude and the longitude as numbers of degrees (WGS84)",
		radius: (radii: readonly number[]) =>
			`Give the radius as one of ${new Intl.ListFormat("en", { type: "disjunction" }).format(radii.map(String))} m`,
	},
});
