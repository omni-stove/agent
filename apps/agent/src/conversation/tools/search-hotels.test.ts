import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "../../i18n/locale";
import { alice } from "../../questions/thread.test-helper";
import {
	AreaClassCache,
	RAKUTEN_CREDIT,
	RakutenTravel,
} from "../../rakuten/travel";
import { fakeRakuten, rakutenError } from "../../rakuten/travel.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import { type SearchHotelsInput, searchHotelsTool } from "./search-hotels";

const NOW = Date.parse("2026-12-01T10:00:00+09:00");

function setup(answers: Parameters<typeof fakeRakuten>[0] = {}) {
	const rakuten = fakeRakuten(answers);
	const travel = new RakutenTravel({
		applicationId: "app-id",
		accessKey: "pk_access",
		fetch: rakuten.fetch,
		areaCache: new AreaClassCache(),
		now: () => NOW,
	});
	const tool = searchHotelsTool({
		travel,
		now: () => NOW,
	});
	return {
		rakuten,
		tool,
		context: (user: ChatUser = alice, locale: Locale = "ja") =>
			({
				threadId: "slack:C0DEV:1.0",
				user,
				locale,
				timeZone: "Asia/Tokyo",
			}) as unknown as ToolContext,
	};
}

function input(overrides: Partial<SearchHotelsInput> = {}): SearchHotelsInput {
	return {
		checkin_date: "2026-12-11",
		checkout_date: "2026-12-12",
		adults: 2,
		place: "新宿",
		...overrides,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("search_hotels の定義", () => {
	it("登録でき、場所は地名か緯度・経度で受ける", () => {
		const [definition] = new ToolRegistry()
			.register(searchHotelsTool({ travel: null }))
			.definitions();

		expect(definition.name).toBe("search_hotels");
		expect(definition.input_schema.required).toEqual([
			"checkin_date",
			"checkout_date",
			"adults",
		]);
		expect(Object.keys(definition.input_schema.properties as object)).toEqual([
			"checkin_date",
			"checkout_date",
			"adults",
			"rooms",
			"place",
			"latitude",
			"longitude",
			"radius_km",
			"max_charge_yen",
		]);
	});
});

describe("search_hotels", () => {
	it("地名を地区コードにして空室を探し、宿・安い順のプラン・予約 URL・クレジットを返す", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ max_charge_yen: 20000 }),
			env.context(),
		);

		const params = env.rakuten.calls("VacantHotelSearch")[0].searchParams;
		expect(params.get("largeClassCode")).toBe("japan");
		expect(params.get("middleClassCode")).toBe("tokyo");
		expect(params.get("smallClassCode")).toBe("tokyo");
		expect(params.get("detailClassCode")).toBe("F");
		expect(params.get("checkinDate")).toBe("2026-12-11");
		expect(params.get("checkoutDate")).toBe("2026-12-12");
		expect(params.get("adultNum")).toBe("2");
		expect(params.get("roomNum")).toBe("1");
		expect(params.get("maxCharge")).toBe("20000");
		expect(output).toEqual({
			status: "found",
			area: "東京都 > 東京23区内 > 新宿・中野・荻窪・四谷",
			total_hotels: 42,
			reply: [
				"- **ホテル西新宿** 【素泊まり】シンプルステイ（食事なし）合計 22,000円 [予約ページ](https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123457&f_syu=stw)",
				"- **新宿ゲストハウス** 2食付きプラン（朝食・夕食付き）合計 26,000円 [予約ページ](https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=180001&f_flg=PLAN&f_camp_id=77)",
				RAKUTEN_CREDIT,
			].join("\n"),
			hotels: [
				{
					name: "ホテル西新宿",
					address: "東京都新宿区西新宿1-1-1",
					nearest_station: "新宿",
					access: "JR新宿駅西口より徒歩5分",
					review_average: 4.21,
					review_count: 1234,
					plans: [
						{
							name: "【素泊まり】シンプルステイ",
							room: "スタンダードツイン",
							meals: "食事なし",
							total_yen: 22000,
							booking_url:
								"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123457&f_syu=stw",
						},
						{
							name: "【朝食付き】ゆったりステイ",
							room: "デラックスツイン",
							meals: "朝食付き",
							total_yen: 30000,
							booking_url:
								"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123456&f_syu=dtw",
						},
					],
					more_plans: 0,
				},
				{
					name: "新宿ゲストハウス",
					address: "東京都新宿区百人町2-2-2",
					nearest_station: "新大久保",
					access: null,
					review_average: null,
					review_count: 0,
					plans: [
						{
							name: "2食付きプラン",
							room: "和室",
							meals: "朝食・夕食付き",
							total_yen: 26000,
							booking_url:
								"https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=180001&f_flg=PLAN&f_camp_id=77",
						},
					],
					more_plans: 0,
				},
			],
		});
	});

	it("地区コードの一覧は2回目の検索では取り直さない", async () => {
		const env = setup();

		await env.tool.run(input(), env.context());
		await env.tool.run(input({ place: "那覇" }), env.context());

		expect(env.rakuten.calls("GetAreaClass")).toHaveLength(1);
		expect(
			env.rakuten
				.calls("VacantHotelSearch")[1]
				.searchParams.get("smallClassCode"),
		).toBe("nahashi");
	});

	it("複数の地区に当たる地名は、候補を返して聞き直させる", async () => {
		const env = setup();

		const output = await env.tool.run(input({ place: "府中" }), env.context());

		expect(output).toEqual({
			status: "ask_place",
			reason: "ambiguous",
			place: "府中",
			candidates: ["東京都 > 府中・調布・町田", "広島県 > 府中・三次・庄原"],
		});
		expect(env.rakuten.calls("VacantHotelSearch")).toHaveLength(0);
	});

	it.each([
		["東京都 > 府中・調布・町田", "tokyo"],
		["東京 府中", "tokyo"],
		["広島／府中", "hiroshima"],
	])("上の地区の名前を添えた「%s」は1つに決まる", async (place, middle) => {
		const env = setup();

		const output = await env.tool.run(input({ place }), env.context());

		expect(output.status).toBe("found");
		const params = env.rakuten.calls("VacantHotelSearch")[0].searchParams;
		expect(params.get("middleClassCode")).toBe(middle);
		expect(params.get("smallClassCode")).toBe("fuchu");
	});

	it("詳細に分かれる地区は、その下の候補を返して聞き直させる", async () => {
		const env = setup();

		const prefecture = await env.tool.run(
			input({ place: "東京" }),
			env.context(),
		);
		const ward = await env.tool.run(
			input({ place: "東京都 > 東京23区内" }),
			env.context(),
		);

		expect(prefecture).toEqual({
			status: "ask_place",
			reason: "too_broad",
			place: "東京",
			candidates: ["東京都 > 東京23区内", "東京都 > 府中・調布・町田"],
		});
		expect(ward).toMatchObject({
			reason: "too_broad",
			candidates: [
				"東京都 > 東京23区内 > 東京駅・銀座・秋葉原・東陽町・葛西",
				"東京都 > 東京23区内 > 新宿・中野・荻窪・四谷",
			],
		});
		expect(env.rakuten.calls("VacantHotelSearch")).toHaveLength(0);
	});

	it("どの地区にも合わない地名は、都道府県を候補にして聞き直させる", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ place: "アトランティス" }),
			env.context(),
		);

		expect(output).toEqual({
			status: "ask_place",
			reason: "no_match",
			place: "アトランティス",
			candidates: ["北海道", "東京都", "広島県", "沖縄県"],
		});
	});

	it("緯度・経度で探すときは地区コードの一覧を取らない", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({
				place: undefined,
				latitude: 35.6896,
				longitude: 139.7006,
				radius_km: 2.25,
			}),
			env.context(),
		);

		expect(output).toMatchObject({ status: "found", area: null });
		expect(env.rakuten.calls("GetAreaClass")).toHaveLength(0);
		const params = env.rakuten.calls("VacantHotelSearch")[0].searchParams;
		expect(params.get("latitude")).toBe("35.6896");
		expect(params.get("longitude")).toBe("139.7006");
		expect(params.get("searchRadius")).toBe("2.3");
		expect(params.get("datumType")).toBe("1");
	});

	it("部屋数で割った1部屋あたりの人数で探す", async () => {
		const env = setup();

		await env.tool.run(input({ adults: 4, rooms: 2 }), env.context());

		const params = env.rakuten.calls("VacantHotelSearch")[0].searchParams;
		expect(params.get("adultNum")).toBe("2");
		expect(params.get("roomNum")).toBe("2");
	});

	it("該当なしは宿のない結果にする", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			vacant: () =>
				rakutenError(404, "not_found", "データが見つかりませんでした"),
		});

		await expect(env.tool.run(input(), env.context())).resolves.toEqual({
			status: "found",
			area: "東京都 > 東京23区内 > 新宿・中野・荻窪・四谷",
			hotels: [],
			total_hotels: 0,
			reply: `空室のある宿は見つかりませんでした。日程・場所・予算を変えて探せます\n${RAKUTEN_CREDIT}`,
		});
	});

	it("利用制限に当たったら投げ直さず、時間をおくよう、そのまま投稿する文で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			vacant: () => new Response("Too Many Requests", { status: 429 }),
		});

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"楽天トラベルへの問い合わせが短い間に重なったため、楽天に止められました。1分ほどおいてからやり直してください",
			expected: true,
			final: true,
		});
		expect(env.rakuten.calls("VacantHotelSearch")).toHaveLength(1);
	});

	it("地区コードの一覧が取れなければ、空室を調べられないと、そのまま投稿する文で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const env = setup({
			areas: () => rakutenError(503, "service_unavailable", "maintenance"),
		});

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"楽天トラベルから答えが得られず、空室を調べられませんでした。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
	});

	it("楽天がアプリ ID かアクセスキーを受け付けなければ、管理者に頼むよう、そのまま投稿する文で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			vacant: () => rakutenError(401, "not_authorized", "access denied"),
		});

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"楽天ウェブサービスがアプリ ID かアクセスキーを受け付けませんでした。管理者に楽天の設定を確かめるよう頼んでください",
			expected: true,
			final: true,
		});
	});

	it("楽天が条件を受け付けなければ、その理由を添えて、条件を直せるようモデルに返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			vacant: () =>
				rakutenError(400, "wrong_parameter", "checkinDate is out of range"),
		});

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"楽天トラベルが検索の条件を受け付けませんでした（checkinDate is out of range）。日付・人数・場所を見直してください",
			expected: true,
			final: false,
		});
	});

	it("楽天の設定がなければ、そのまま投稿する文でそう返す", async () => {
		const tool = searchHotelsTool({ travel: null });

		const error = await tool
			.run(input(), {
				threadId: "slack:C0DEV:1.0",
				user: alice,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as unknown as ToolContext)
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
			expected: true,
			final: true,
		});
	});

	it("英語のスレッドでは一覧・食事・断る理由を英語にし、金額を英語の書き方にする", async () => {
		const env = setup();

		const output = await env.tool.run(input(), env.context(alice, "en"));

		expect(output).toMatchObject({
			status: "found",
			reply: [
				"- **ホテル西新宿** 【素泊まり】シンプルステイ (no meals) ¥22,000 total [Booking page](https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=74944&f_flg=PLAN&f_camp_id=5123457&f_syu=stw)",
				"- **新宿ゲストハウス** 2食付きプラン (breakfast and dinner) ¥26,000 total [Booking page](https://img.travel.rakuten.co.jp/image/tr/api/re/pvonD/?f_no=180001&f_flg=PLAN&f_camp_id=77)",
				RAKUTEN_CREDIT,
			].join("\n"),
			hotels: [
				{ plans: [{ meals: "no meals" }, { meals: "breakfast" }] },
				{ plans: [{ meals: "breakfast and dinner" }] },
			],
		});
		await expect(
			env.tool.run(input({ adults: 3, rooms: 2 }), env.context(alice, "en")),
		).rejects.toThrow(
			new ToolError(
				"Rakuten Travel searches by the number of guests per room, so 3 adults must split evenly across 2 rooms. Change the number of adults or rooms",
			),
		);
		await expect(
			env.tool.run(input({ checkin_date: "12/11" }), env.context(alice, "en")),
		).rejects.toThrow(
			new ToolError('Give the check-in date as YYYY-MM-DD: "12/11"'),
		);
	});

	it.each<[string, Partial<SearchHotelsInput>, string]>([
		[
			"日付の形",
			{ checkin_date: "12/11" },
			"チェックイン日は YYYY-MM-DD で指定してください",
		],
		[
			"ない日付",
			{ checkout_date: "2026-02-30" },
			"2026-02-30 という日付はありません",
		],
		[
			"過ぎたチェックイン日",
			{ checkin_date: "2026-11-30", checkout_date: "2026-12-02" },
			"チェックイン日（2026-11-30）はもう過ぎています",
		],
		[
			"チェックアウトがチェックイン以前",
			{ checkout_date: "2026-12-11" },
			"チェックアウト日（2026-12-11）はチェックイン日（2026-12-11）より後にしてください",
		],
		["0 人", { adults: 0 }, "大人の人数は 1 以上の整数で指定してください"],
		[
			"部屋数の上限",
			{ rooms: 11 },
			"部屋数は 1 から 10 の整数で指定してください",
		],
		[
			"部屋に分けられない人数",
			{ adults: 3, rooms: 2 },
			"大人 3 人を 2 部屋に同じ人数ずつ分けられる組み合わせにしてください",
		],
		[
			"上限料金",
			{ max_charge_yen: -1 },
			"上限の料金は 1 円以上の整数で指定してください",
		],
		[
			"地名と緯度・経度の両方",
			{ latitude: 35.6, longitude: 139.7 },
			"場所は地名か緯度・経度のどちらか一方で指定してください",
		],
		[
			"場所なし",
			{ place: " " },
			"場所（地名、または緯度・経度）を指定してください",
		],
		[
			"経度なし",
			{ place: undefined, latitude: 35.6 },
			"緯度・経度は両方とも度の数値（世界測地系）で指定してください",
		],
		[
			"3km を超える半径",
			{ place: undefined, latitude: 35.6, longitude: 139.7, radius_km: 5 },
			"半径は 0.1 から 3 km の間で指定してください",
		],
	])(
		"入力の誤り（%s）は楽天を呼ばずに断る",
		async (_label, overrides, message) => {
			const env = setup();

			const error = await env.tool
				.run(input(overrides), env.context())
				.catch((thrown: unknown) => thrown);

			expect(error).toBeInstanceOf(ToolError);
			expect((error as ToolError).message).toContain(message);
			expect((error as ToolError).final).toBe(false);
			expect(env.rakuten.urls).toHaveLength(0);
		},
	);
});
