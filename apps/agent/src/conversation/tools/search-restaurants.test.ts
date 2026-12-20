import { afterEach, describe, expect, it, vi } from "vitest";
import { HOTPEPPER_CREDIT, HotPepperGourmet } from "../../hotpepper/gourmet";
import {
	fakeHotPepper,
	hotPepperError,
} from "../../hotpepper/gourmet.test-helper";
import type { Locale } from "../../i18n/locale";
import { alice, mallory } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	type SearchRestaurantsInput,
	searchRestaurantsTool,
} from "./search-restaurants";

function setup(answer?: Parameters<typeof fakeHotPepper>[0]) {
	const hotpepper = fakeHotPepper(answer);
	const tool = searchRestaurantsTool({
		gourmet: new HotPepperGourmet({ apiKey: "hp-key", fetch: hotpepper.fetch }),
	});
	return {
		hotpepper,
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

function input(
	overrides: Partial<SearchRestaurantsInput> = {},
): SearchRestaurantsInput {
	return { keyword: "新宿 焼き鳥", ...overrides };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("search_restaurants の定義", () => {
	it("登録でき、条件はどれも省略できる", () => {
		const [definition] = new ToolRegistry()
			.register(searchRestaurantsTool({ gourmet: null }))
			.definitions();

		expect(definition.name).toBe("search_restaurants");
		expect(definition.input_schema.required).toBeUndefined();
		expect(Object.keys(definition.input_schema.properties as object)).toEqual([
			"keyword",
			"latitude",
			"longitude",
			"radius_m",
			"private_room",
			"non_smoking",
			"lunch",
		]);
	});
});

describe("search_restaurants", () => {
	it("キーワードで探し、店・予算・営業時間・ページの URL・クレジットを返す", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ private_room: true }),
			env.context(),
		);

		expect(output.status).toBe("found");
		expect(output.total_shops).toBe(42);
		expect(output.credit).toBe(HOTPEPPER_CREDIT);
		expect(output.shops[0]).toEqual({
			name: "炭火焼鳥 とりまる 新宿東口店",
			genre: "居酒屋",
			catch_copy: "個室あり 飲み放題付きコース",
			budget: "3001～4000円",
			budget_average: "3500円",
			address: "東京都新宿区新宿３-1-1",
			access: "JR新宿駅東口徒歩3分",
			open: "月～日: 17:00～翌0:00",
			close: "無休",
			private_room: "あり ：2名から利用できる個室",
			non_smoking: "全面禁煙",
			url: "https://www.hotpepper.jp/strJ001234567/",
		});
		const params = env.hotpepper.urls[0].searchParams;
		expect(params.get("keyword")).toBe("新宿 焼き鳥");
		expect(params.get("private_room")).toBe("1");
		expect(params.get("count")).toBe("10");
	});

	it("緯度・経度だけで探すときは半径 1000 m にする", async () => {
		const env = setup();

		await env.tool.run({ latitude: 35.69, longitude: 139.7 }, env.context());

		const params = env.hotpepper.urls[0].searchParams;
		expect(params.has("keyword")).toBe(false);
		expect(params.get("range")).toBe("3");
	});

	it("キーワードも緯度・経度も無ければ、問い合わせずに聞き返させる", async () => {
		const env = setup();

		await expect(
			env.tool.run({ keyword: "  " }, env.context()),
		).rejects.toThrow("探す場所か条件");
		expect(env.hotpepper.urls).toHaveLength(0);
	});

	it("緯度か経度の片方だけ、または決まった値でない半径は受け付けない", async () => {
		const env = setup();

		await expect(
			env.tool.run(input({ latitude: 35.69 }), env.context()),
		).rejects.toThrow("緯度・経度は両方とも");
		await expect(
			env.tool.run(
				input({ latitude: 35.69, longitude: 139.7, radius_m: 800 }),
				env.context(),
			),
		).rejects.toThrow("半径は 300・500・1000・2000・3000 m");
	});

	it("ホットペッパーが条件を受け付けなければ、その理由を添えて返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup(() => hotPepperError(3000, "パラメータが不正です"));

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"ホットペッパーグルメが検索の条件を受け付けませんでした（パラメータが不正です）。場所と条件を見直してください",
			expected: true,
			final: false,
		});
	});

	it("API キーが通らなければ、管理者に確かめてもらうよう、そのまま投稿する文で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup(() => hotPepperError(2000, "認証エラー"));

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"ホットペッパーグルメ Webサービスが API キーを受け付けませんでした。管理者にホットペッパーの設定を確かめるよう頼んでください",
			expected: true,
			final: true,
		});
	});

	it("ホットペッパーから答えが得られなければ、時間をおくよう、そのまま投稿する文で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const env = setup(() => new Response(null, { status: 503 }));

		const error = await env.tool
			.run(input(), env.context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"ホットペッパーグルメから答えが得られず、店を調べられませんでした。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
	});

	it("ホットペッパーの設定がなければ、そのまま投稿する文でそう返す", async () => {
		const tool = searchRestaurantsTool({ gourmet: null });

		const error = await tool
			.run(input(), setup().context())
			.catch((thrown: unknown) => thrown);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"ホットペッパーの設定がないため、店を探せません。管理者にホットペッパーグルメ Webサービスの API キーの設定を頼んでください",
			expected: true,
			final: true,
		});
	});

	it("英語のスレッドでは断る理由を英語で返し、半径の候補を or でつなぐ", async () => {
		const env = setup();

		await expect(
			env.tool.run({ keyword: "  " }, env.context(alice, "en")),
		).rejects.toThrow(
			new ToolError(
				"Give where or what to search (a place or station name and a genre, or a latitude and longitude)",
			),
		);
		await expect(
			env.tool.run(
				input({ latitude: 35.69, longitude: 139.7, radius_m: 800 }),
				env.context(alice, "en"),
			),
		).rejects.toThrow(
			new ToolError(
				"Give the radius as one of 300, 500, 1000, 2000, or 3000 m",
			),
		);
	});

	it("登録していない人も探せる", async () => {
		const env = setup();

		await env.tool.run(input(), env.context(mallory));
		expect(env.hotpepper.urls).toHaveLength(1);
	});
});
