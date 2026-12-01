import {
	type GourmetShop,
	HOTPEPPER_CREDIT,
	HotPepperError,
	type HotPepperGourmet,
	SEARCH_RADII,
	type SearchRadius,
} from "../../hotpepper/gourmet";
import type { ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import { requireRegistered } from "./booking-input";

/** The input of `search_restaurants`, as the model sends it. */
export interface SearchRestaurantsInput {
	/** Space-separated words that must all match, e.g. `新宿 焼き鳥`. */
	keyword?: string;
	latitude?: number;
	longitude?: number;
	/** One of {@link SEARCH_RADII}; {@link DEFAULT_RADIUS_M} when omitted. */
	radius_m?: number;
	private_room?: boolean;
	non_smoking?: boolean;
	lunch?: boolean;
}

/** A shop as `search_restaurants` returns it to the model. */
export interface FoundRestaurant {
	name: string;
	genre: string | null;
	catch_copy: string | null;
	budget: string | null;
	budget_average: string | null;
	address: string;
	access: string | null;
	open: string | null;
	close: string | null;
	private_room: string | null;
	non_smoking: string | null;
	/** The shop's page on ホットペッパーグルメ. */
	url: string;
}

/**
 * What `search_restaurants` returns to the model: the shops that match (possibly none). `reply` lists the first
 * {@link LISTED_SHOPS} and ends with Hot Pepper's credit, as its guideline requires. `total_shops` counts every
 * shop Hot Pepper found, beyond those in `shops`.
 */
export interface SearchRestaurantsOutput {
	status: "found";
	reply: string;
	shops: FoundRestaurant[];
	total_shops: number;
}

const SHOPS = 10;
const LISTED_SHOPS = 5;
const DEFAULT_RADIUS_M: SearchRadius = 1000;

/**
 * Builds the conversation tool `search_restaurants`, with which a registered user looks up restaurants on
 * ホットペッパーグルメ by words and a place, with each shop's budget, hours and page. Nothing is booked.
 *
 * It takes no budget limit: グルメサーチ's `budget` takes at most two budget-band codes, which cannot express
 * "up to N yen". The budget is returned for the model to choose by.
 *
 * @param deps `gourmet` is `null` when the Hot Pepper API key is not set (`hotPepperGourmetFrom`), which every
 *   call reports.
 */
export function searchRestaurantsTool(deps: {
	users: UserRegistry;
	gourmet: Pick<HotPepperGourmet, "searchShops"> | null;
}): ConversationTool<SearchRestaurantsInput, SearchRestaurantsOutput> {
	return {
		name: "search_restaurants",
		description: [
			"Look up restaurants in Japan on Hot Pepper Gourmet (ホットペッパーグルメ) by words and/or a point with a",
			"radius, when the user asks for somewhere to eat. It does not know which slots are free. Each shop's `url`",
			"is its Hot Pepper page, where the user books it themselves; never pass it to search_booking_slots.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				keyword: {
					type: "string",
					description:
						"Words in Japanese separated by spaces, all of which must match a shop's name, address, station, genre or catch copy.",
				},
				latitude: {
					type: "number",
					description: "The latitude of the centre, WGS84 degrees.",
				},
				longitude: {
					type: "number",
					description: "The longitude of the centre, WGS84 degrees.",
				},
				radius_m: {
					type: "integer",
					enum: SEARCH_RADII,
					description: `The radius around the centre in metres. ${DEFAULT_RADIUS_M} when omitted.`,
				},
				private_room: {
					type: "boolean",
					description: "Only shops with private rooms.",
				},
				non_smoking: {
					type: "boolean",
					description: "Only shops that are all non-smoking.",
				},
				lunch: {
					type: "boolean",
					description: "Only shops open for lunch.",
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
			await requireRegistered(deps.users, context.user);
			const gourmet = deps.gourmet;
			if (gourmet === null) {
				throw new ToolError(
					"ホットペッパーの設定がないため、店を探せません。管理者にホットペッパーグルメ Webサービスの API キーの設定を頼んでください",
				);
			}
			const keyword =
				typeof input.keyword === "string" ? input.keyword.trim() : "";
			const point = requirePoint(input);
			if (keyword === "" && point === null) {
				throw new ToolError(
					"探す場所か条件（地名や駅名とジャンル、または緯度・経度）を指定してください",
				);
			}
			let result: Awaited<ReturnType<HotPepperGourmet["searchShops"]>>;
			try {
				result = await gourmet.searchShops({
					keyword: keyword === "" ? null : keyword,
					point,
					privateRoom: input.private_room === true,
					nonSmoking: input.non_smoking === true,
					lunch: input.lunch === true,
					count: SHOPS,
				});
			} catch (error) {
				throw toolError(error);
			}
			const shops = result.shops.map(foundShop);
			return {
				status: "found",
				reply: shopsReply(shops),
				shops,
				total_shops: result.available,
			};
		},
	};
}

/** Lists the first {@link LISTED_SHOPS} of `shops` with their Hot Pepper page, and Hot Pepper's credit. */
function shopsReply(shops: readonly FoundRestaurant[]): string {
	const lines = shops.slice(0, LISTED_SHOPS).map((shop) => {
		const genre = shop.genre === null ? "" : `（${shop.genre}）`;
		const budget = shop.budget_average ?? shop.budget;
		return `- **${shop.name}**${genre}${budget === null ? "" : ` 予算 ${budget}`} [ホットペッパー](${shop.url})`;
	});
	const body =
		lines.length === 0
			? "条件に合う店は見つかりませんでした。場所や条件を変えて探せます"
			: lines.join("\n");
	return `${body}\n${HOTPEPPER_CREDIT}`;
}

/** Turns a failed search into what the user can do about it. */
function toolError(error: unknown): unknown {
	if (!(error instanceof HotPepperError)) {
		return error;
	}
	switch (error.kind) {
		case "unauthorized":
			return new ToolError(
				"ホットペッパーグルメ Webサービスが API キーを受け付けませんでした。管理者にホットペッパーの設定を確かめるよう頼んでください",
			);
		case "bad_request":
			return new ToolError(
				`ホットペッパーグルメが検索の条件を受け付けませんでした${error.description === null ? "" : `（${error.description}）`}。場所と条件を見直してください`,
			);
		case "unavailable":
		case "unreachable":
		case "invalid_response":
			console.error("searching Hot Pepper Gourmet failed", error);
			return new ToolError(
				"ホットペッパーグルメから答えが得られず、店を調べられませんでした。しばらくしてからやり直してください",
			);
	}
}

function foundShop(shop: GourmetShop): FoundRestaurant {
	return {
		name: shop.name,
		genre: shop.genre,
		catch_copy: shop.catchCopy ?? shop.genreCatch,
		budget: shop.budget,
		budget_average: shop.budgetAverage,
		address: shop.address,
		access: shop.access,
		open: shop.open,
		close: shop.close,
		private_room: shop.privateRoom,
		non_smoking: shop.nonSmoking,
		url: shop.url,
	};
}

function requirePoint(
	input: SearchRestaurantsInput,
): { latitude: number; longitude: number; radius: SearchRadius } | null {
	const { latitude, longitude, radius_m: radius } = input;
	if (
		latitude === undefined &&
		longitude === undefined &&
		radius === undefined
	) {
		return null;
	}
	if (
		typeof latitude !== "number" ||
		!Number.isFinite(latitude) ||
		latitude < -90 ||
		latitude > 90 ||
		typeof longitude !== "number" ||
		!Number.isFinite(longitude) ||
		longitude < -180 ||
		longitude > 180
	) {
		throw new ToolError(
			"緯度・経度は両方とも度の数値（世界測地系）で指定してください",
		);
	}
	if (radius === undefined) {
		return { latitude, longitude, radius: DEFAULT_RADIUS_M };
	}
	if (!SEARCH_RADII.includes(radius as SearchRadius)) {
		throw new ToolError(
			`半径は ${SEARCH_RADII.join("・")} m のどれかで指定してください`,
		);
	}
	return { latitude, longitude, radius: radius as SearchRadius };
}
