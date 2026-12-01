/**
 * Answers of ホットペッパーグルメ's グルメサーチ shaped as its reference documents them (`format=json`), trimmed to
 * two shops. Shared by the client's and `search_restaurants`' tests.
 */

/** A グルメサーチ answer with two shops in 新宿, out of 42. */
export const GOURMET_SHOPS = {
	results: {
		api_version: "1.30",
		results_available: 42,
		results_returned: "2",
		results_start: 1,
		shop: [
			{
				id: "J001234567",
				name: "炭火焼鳥 とりまる 新宿東口店",
				name_kana: "すみびやきとり とりまる しんじゅくひがしぐちてん",
				address: "東京都新宿区新宿３-1-1",
				station_name: "新宿",
				lat: 35.6917,
				lng: 139.7036,
				genre: { code: "G001", name: "居酒屋", catch: "炭火焼き鳥と日本酒" },
				budget: { code: "B003", name: "3001～4000円", average: "3500円" },
				catch: "個室あり 飲み放題付きコース",
				access: "JR新宿駅東口徒歩3分",
				urls: { pc: "https://www.hotpepper.jp/strJ001234567/" },
				open: "月～日: 17:00～翌0:00",
				close: "無休",
				capacity: 60,
				private_room: "あり ：2名から利用できる個室",
				non_smoking: "全面禁煙",
				lunch: "なし",
			},
			{
				id: "J007654321",
				name: "ビストロ ルミエール",
				address: "東京都新宿区西新宿１-2-3",
				station_name: "",
				genre: { code: "G006", name: "イタリアン・フレンチ", catch: "" },
				budget: { code: "B004", name: "4001～5000円" },
				catch: "",
				access: "",
				urls: { pc: "https://www.hotpepper.jp/strJ007654321/" },
				open: "",
				close: "",
				capacity: "",
				private_room: "なし",
				non_smoking: "一部禁煙",
			},
		],
	},
};

/** A グルメサーチ error body, answered with 200 as the API does. */
export function hotPepperError(code: number, message: string): Response {
	return Response.json({
		results: { api_version: "1.30", error: [{ code, message }] },
	});
}

/** A fake グルメサーチ that records the URLs it was called with and answers with `shops`. */
export function fakeHotPepper(
	shops: () => Response = () => Response.json(GOURMET_SHOPS),
) {
	const urls: URL[] = [];
	const fetcher = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		urls.push(url);
		if (url.pathname.startsWith("/hotpepper/gourmet/v1")) {
			return shops();
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	return { fetch: fetcher, urls };
}
