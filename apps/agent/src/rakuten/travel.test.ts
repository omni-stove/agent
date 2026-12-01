import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AreaClassCache,
	GET_AREA_CLASS_API,
	parseAreaClasses,
	RakutenTravel,
	RakutenTravelError,
	rakutenTravelFrom,
	VACANT_HOTEL_SEARCH_API,
	type VacantHotelQuery,
} from "./travel";
import { AREA_CLASSES, fakeRakuten, rakutenError } from "./travel.test-helper";

function client(fake: ReturnType<typeof fakeRakuten>, now = () => 0) {
	return new RakutenTravel({
		applicationId: "app-id",
		accessKey: "pk_access",
		fetch: fake.fetch,
		areaCache: new AreaClassCache(),
		now,
	});
}

const shinjuku = () =>
	parseAreaClasses(AREA_CLASSES).find(
		(area) => area.name === "新宿・中野・荻窪・四谷",
	);

function query(overrides: Partial<VacantHotelQuery> = {}): VacantHotelQuery {
	const area = shinjuku();
	if (area === undefined) {
		throw new Error("the fixture has no 新宿");
	}
	return {
		checkinDate: "2026-12-11",
		checkoutDate: "2026-12-12",
		adults: 2,
		rooms: 1,
		location: { kind: "area", area },
		maxCharge: null,
		hits: 10,
		...overrides,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("parseAreaClasses", () => {
	it("大の下の中・小・詳細を、上の地区のコードと名前の並びを付けて平らにする", () => {
		const areas = parseAreaClasses(AREA_CLASSES);

		expect(areas.find((area) => area.code === "F")).toEqual({
			level: "detail",
			code: "F",
			name: "新宿・中野・荻窪・四谷",
			names: ["東京都", "東京23区内", "新宿・中野・荻窪・四谷"],
			largeClassCode: "japan",
			middleClassCode: "tokyo",
			smallClassCode: "tokyo",
			detailClassCode: "F",
			leaf: true,
		});
		expect(areas.map((area) => [area.names.join("/"), area.leaf])).toEqual([
			["北海道", false],
			["北海道/札幌", false],
			["北海道/札幌/札幌駅・大通公園・すすきの", true],
			["北海道/札幌/定山渓", true],
			["東京都", false],
			["東京都/東京23区内", false],
			["東京都/東京23区内/東京駅・銀座・秋葉原・東陽町・葛西", true],
			["東京都/東京23区内/新宿・中野・荻窪・四谷", true],
			["東京都/府中・調布・町田", true],
			["広島県", false],
			["広島県/府中・三次・庄原", true],
			["沖縄県", false],
			["沖縄県/那覇", true],
		]);
	});

	it("同じコードの小地区でも、中地区が違えば別の地区として扱う", () => {
		const fuchu = parseAreaClasses(AREA_CLASSES).filter(
			(area) => area.code === "fuchu",
		);

		expect(fuchu.map((area) => area.middleClassCode)).toEqual([
			"tokyo",
			"hiroshima",
		]);
	});
});

describe("RakutenTravel.areas", () => {
	it("アプリ ID とアクセスキーを付けて GetAreaClass を呼び、isolate の中では2回目から呼ばない", async () => {
		const fake = fakeRakuten({});
		const travel = client(fake);

		const first = await travel.areas();
		const second = await travel.areas();

		expect(second).toBe(first);
		expect(fake.urls).toHaveLength(1);
		const url = fake.urls[0];
		expect(`${url.origin}${url.pathname}`).toBe(GET_AREA_CLASS_API);
		expect(url.searchParams.get("applicationId")).toBe("app-id");
		expect(url.searchParams.get("accessKey")).toBe("pk_access");
		expect(url.searchParams.get("format")).toBe("json");
	});

	it("1日たつと取り直す", async () => {
		const fake = fakeRakuten({});
		let now = 0;
		const travel = client(fake, () => now);

		await travel.areas();
		now = 24 * 60 * 60 * 1000;
		await travel.areas();

		expect(fake.urls).toHaveLength(2);
	});

	it("取れなかったときは覚えず、次の呼び出しで取り直す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		let calls = 0;
		const fake = fakeRakuten({
			areas: () =>
				++calls === 1
					? rakutenError(503, "service_unavailable", "maintenance")
					: Response.json(AREA_CLASSES),
		});
		const travel = client(fake);

		await expect(travel.areas()).rejects.toMatchObject({
			kind: "unavailable",
		});
		await expect(travel.areas()).resolves.toHaveLength(13);
		expect(fake.urls).toHaveLength(2);
	});
});

describe("RakutenTravel.searchVacantHotels", () => {
	it("地区コードで探し、宿とプランを読む", async () => {
		const fake = fakeRakuten({});

		const result = await client(fake).searchVacantHotels(
			query({ maxCharge: 20000 }),
		);

		const url = fake.urls[0];
		expect(`${url.origin}${url.pathname}`).toBe(VACANT_HOTEL_SEARCH_API);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			applicationId: "app-id",
			accessKey: "pk_access",
			format: "json",
			checkinDate: "2026-12-11",
			checkoutDate: "2026-12-12",
			adultNum: "2",
			roomNum: "1",
			hits: "10",
			maxCharge: "20000",
			largeClassCode: "japan",
			middleClassCode: "tokyo",
			smallClassCode: "tokyo",
			detailClassCode: "F",
		});
		expect(result.recordCount).toBe(42);
		expect(result.hotels).toEqual([
			{
				hotelNo: "74944",
				name: "ホテル西新宿",
				address: "東京都新宿区西新宿1-1-1",
				nearestStation: "新宿",
				access: "JR新宿駅西口より徒歩5分",
				reviewAverage: 4.21,
				reviewCount: 1234,
				informationUrl:
					"https://img.travel.rakuten.co.jp/image/tr/api/hs/Ksc1K/?f_no=74944",
				plans: [
					{
						planId: "5123456",
						planName: "【朝食付き】ゆったりステイ",
						roomName: "デラックスツイン",
						withBreakfast: true,
						withDinner: false,
						total: 30000,
						reserveUrl:
							"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123456&f_syu=dtw",
					},
					{
						planId: "5123457",
						planName: "【素泊まり】シンプルステイ",
						roomName: "スタンダードツイン",
						withBreakfast: false,
						withDinner: false,
						total: 22000,
						reserveUrl:
							"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123457&f_syu=stw",
					},
				],
			},
			{
				hotelNo: "180001",
				name: "新宿ゲストハウス",
				address: "東京都新宿区百人町2-2-2",
				nearestStation: "新大久保",
				access: null,
				reviewAverage: null,
				reviewCount: 0,
				informationUrl: null,
				plans: [
					{
						planId: "77",
						planName: "2食付きプラン",
						roomName: "和室",
						withBreakfast: true,
						withDinner: true,
						total: 26000,
						reserveUrl:
							"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=180001&f_flg=PLAN&f_camp_id=77",
					},
				],
			},
		]);
	});

	it("緯度・経度は世界測地系の度として送る", async () => {
		const fake = fakeRakuten({});

		await client(fake).searchVacantHotels(
			query({
				location: {
					kind: "point",
					latitude: 35.6896,
					longitude: 139.7006,
					radiusKm: 1.5,
				},
			}),
		);

		const params = fake.urls[0].searchParams;
		expect(params.get("latitude")).toBe("35.6896");
		expect(params.get("longitude")).toBe("139.7006");
		expect(params.get("searchRadius")).toBe("1.5");
		expect(params.get("datumType")).toBe("1");
		expect(params.has("largeClassCode")).toBe(false);
		expect(params.has("maxCharge")).toBe(false);
	});

	it("referer を渡すと Referer に付ける", async () => {
		const fake = fakeRakuten({});
		const travel = new RakutenTravel({
			applicationId: "app-id",
			accessKey: "pk_access",
			referer: "https://agent.example.com/",
			fetch: fake.fetch,
		});

		await travel.searchVacantHotels(query());

		expect(fake.headers[0].get("Referer")).toBe("https://agent.example.com/");
	});

	it("該当なし（404 not_found）は空の結果にする", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const fake = fakeRakuten({
			vacant: () =>
				rakutenError(404, "not_found", "データが見つかりませんでした"),
		});

		await expect(client(fake).searchVacantHotels(query())).resolves.toEqual({
			recordCount: 0,
			hotels: [],
		});
	});

	it.each([
		[
			"429",
			() => new Response("Too Many Requests", { status: 429 }),
			"rate_limited",
		],
		[
			"too_many_requests",
			() => rakutenError(403, "too_many_requests", "requests are too many"),
			"rate_limited",
		],
		[
			"知らないアプリ ID",
			() => rakutenError(400, "wrong_parameter", "specify valid applicationId"),
			"unauthorized",
		],
		[
			"アクセスキーの拒否",
			() =>
				Response.json(
					{ errors: { errorCode: 403, errorMessage: "Invalid access key" } },
					{ status: 403 },
				),
			"unauthorized",
		],
		[
			"条件の誤り",
			() => rakutenError(400, "wrong_parameter", "checkinDate is invalid"),
			"bad_request",
		],
		[
			"メンテナンス",
			() => rakutenError(503, "service_unavailable", "maintenance"),
			"unavailable",
		],
		[
			"JSON でない 502",
			() => new Response("<html>Bad Gateway</html>", { status: 502 }),
			"unavailable",
		],
		[
			"JSON でない 200",
			() => new Response("<html>ok</html>", { status: 200 }),
			"invalid_response",
		],
		[
			"hotels のない 200",
			() => Response.json({ pagingInfo: {} }),
			"invalid_response",
		],
	])(
		"%s は投げ直さずに RakutenTravelError にする",
		async (_label, answer, kind) => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			vi.spyOn(console, "error").mockImplementation(() => {});
			const fake = fakeRakuten({ vacant: answer });

			const error = await client(fake)
				.searchVacantHotels(query())
				.catch((thrown: unknown) => thrown);

			expect(error).toBeInstanceOf(RakutenTravelError);
			expect((error as RakutenTravelError).kind).toBe(kind);
			expect(fake.urls).toHaveLength(1);
		},
	);

	it("つながらなければ unreachable にし、アクセスキーをログに出さない", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const travel = new RakutenTravel({
			applicationId: "app-id",
			accessKey: "pk_access",
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});

		await expect(travel.searchVacantHotels(query())).rejects.toMatchObject({
			kind: "unreachable",
			status: null,
		});
		expect(JSON.stringify(logged.mock.calls)).not.toContain("pk_access");
	});
});

describe("rakutenTravelFrom", () => {
	it.each([
		[undefined, "pk_access"],
		["app-id", undefined],
		["  ", "pk_access"],
	])(
		"アプリ ID かアクセスキーがなければ null を返す（%j, %j）",
		(applicationId, accessKey) => {
			expect(rakutenTravelFrom({ applicationId, accessKey })).toBeNull();
		},
	);

	it("両方あれば client を返す", () => {
		expect(
			rakutenTravelFrom({ applicationId: "app-id", accessKey: "pk_access" }),
		).toBeInstanceOf(RakutenTravel);
	});
});
