import { afterEach, describe, expect, it, vi } from "vitest";
import {
	GOURMET_SEARCH_API,
	type GourmetQuery,
	HotPepperError,
	HotPepperGourmet,
	hotPepperGourmetFrom,
	parseGourmetResults,
} from "./gourmet";
import {
	fakeHotPepper,
	GOURMET_SHOPS,
	hotPepperError,
} from "./gourmet.test-helper";

function query(overrides: Partial<GourmetQuery> = {}): GourmetQuery {
	return {
		keyword: "新宿 焼き鳥",
		point: null,
		privateRoom: false,
		nonSmoking: false,
		lunch: false,
		count: 10,
		...overrides,
	};
}

function client(fake: ReturnType<typeof fakeHotPepper>) {
	return new HotPepperGourmet({ apiKey: "hp-key", fetch: fake.fetch });
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("hotPepperGourmetFrom", () => {
	it("API キーが無ければ null を返す", () => {
		expect(hotPepperGourmetFrom({ apiKey: undefined })).toBeNull();
		expect(hotPepperGourmetFrom({ apiKey: "  " })).toBeNull();
		expect(hotPepperGourmetFrom({ apiKey: "hp-key" })).toBeInstanceOf(
			HotPepperGourmet,
		);
	});
});

describe("parseGourmetResults", () => {
	it("店ごとに名前・ジャンル・予算・営業時間・個室・ページの URL を読み、空の欄は null にする", () => {
		const result = parseGourmetResults(GOURMET_SHOPS);

		expect(result.available).toBe(42);
		expect(result.shops).toEqual([
			{
				id: "J001234567",
				name: "炭火焼鳥 とりまる 新宿東口店",
				address: "東京都新宿区新宿３-1-1",
				stationName: "新宿",
				access: "JR新宿駅東口徒歩3分",
				genre: "居酒屋",
				genreCatch: "炭火焼き鳥と日本酒",
				catchCopy: "個室あり 飲み放題付きコース",
				budget: "3001～4000円",
				budgetAverage: "3500円",
				open: "月～日: 17:00～翌0:00",
				close: "無休",
				privateRoom: "あり ：2名から利用できる個室",
				nonSmoking: "全面禁煙",
				capacity: 60,
				url: "https://www.hotpepper.jp/strJ001234567/",
			},
			{
				id: "J007654321",
				name: "ビストロ ルミエール",
				address: "東京都新宿区西新宿１-2-3",
				stationName: null,
				access: null,
				genre: "イタリアン・フレンチ",
				genreCatch: null,
				catchCopy: null,
				budget: "4001～5000円",
				budgetAverage: null,
				open: null,
				close: null,
				privateRoom: "なし",
				nonSmoking: "一部禁煙",
				capacity: null,
				url: "https://www.hotpepper.jp/strJ007654321/",
			},
		]);
	});

	it("ID・名前・URL の無い店は飛ばす", () => {
		const result = parseGourmetResults({
			results: {
				results_available: "1",
				shop: [{ id: "J1", name: "名前だけ" }],
			},
		});

		expect(result).toEqual({ available: 1, shops: [] });
	});

	it("shop の配列が無ければ invalid_response で投げる", () => {
		expect(() => parseGourmetResults({ results: {} })).toThrow(
			expect.objectContaining({ kind: "invalid_response" }),
		);
	});
});

describe("HotPepperGourmet.searchShops", () => {
	it("キーワードと絞り込みを付けて JSON で問い合わせる", async () => {
		const fake = fakeHotPepper();

		const result = await client(fake).searchShops(
			query({ privateRoom: true, nonSmoking: true, lunch: true, count: 5 }),
		);

		expect(result.shops).toHaveLength(2);
		const [url] = fake.urls;
		expect(`${url.origin}${url.pathname}`).toBe(GOURMET_SEARCH_API);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			key: "hp-key",
			format: "json",
			count: "5",
			keyword: "新宿 焼き鳥",
			private_room: "1",
			non_smoking: "1",
			lunch: "1",
		});
	});

	it("地点で探すときは半径を range のコードにする", async () => {
		const fake = fakeHotPepper();

		await client(fake).searchShops(
			query({
				keyword: null,
				point: { latitude: 35.69, longitude: 139.7, radius: 500 },
			}),
		);

		const params = fake.urls[0].searchParams;
		expect(params.has("keyword")).toBe(false);
		expect(params.get("lat")).toBe("35.69");
		expect(params.get("lng")).toBe("139.7");
		expect(params.get("range")).toBe("2");
	});

	it("キーワードも地点も無ければ問い合わせずに投げる", async () => {
		const fake = fakeHotPepper();

		await expect(
			client(fake).searchShops(query({ keyword: " ", point: null })),
		).rejects.toThrow(RangeError);
		expect(fake.urls).toHaveLength(0);
	});

	it.each([
		[2000, "unauthorized"],
		[3000, "bad_request"],
		[1000, "unavailable"],
	])("200 で返ったエラー %i を %s にする", async (code, kind) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const fake = fakeHotPepper(() => hotPepperError(code, "エラーです"));

		const error = await client(fake)
			.searchShops(query())
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(HotPepperError);
		expect(error).toMatchObject({ kind, description: "エラーです" });
	});

	it("5xx で JSON でない答えは unavailable にする", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const fake = fakeHotPepper(() => new Response("<html>", { status: 503 }));

		await expect(client(fake).searchShops(query())).rejects.toMatchObject({
			kind: "unavailable",
		});
	});

	it("呼べなければ unreachable にし、API キーの入った URL はログに出さない", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const failing = (async () => {
			throw new TypeError("network down");
		}) as typeof fetch;

		await expect(
			new HotPepperGourmet({ apiKey: "hp-key", fetch: failing }).searchShops(
				query(),
			),
		).rejects.toMatchObject({ kind: "unreachable" });
		expect(JSON.stringify(logged.mock.calls)).not.toContain("hp-key");
	});
});
