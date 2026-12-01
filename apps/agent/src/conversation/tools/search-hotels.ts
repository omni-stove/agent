import {
	type AreaClass,
	type HotelLocation,
	RAKUTEN_CREDIT,
	type RakutenTravel,
	RakutenTravelError,
	type VacantHotel,
	type VacantHotelResult,
} from "../../rakuten/travel";
import type { ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import { requireRegistered } from "./booking-input";

/** The part of {@link RakutenTravel} that `search_hotels` calls. */
export type HotelSearch = Pick<RakutenTravel, "areas" | "searchVacantHotels">;

/** The input of `search_hotels`, as the model sends it. */
export interface SearchHotelsInput {
	/** `YYYY-MM-DD`, Japan time. */
	checkin_date: string;
	checkout_date: string;
	/** Adults over every room. */
	adults: number;
	/** Defaults to 1. */
	rooms?: number;
	/** A place name, or a path of 楽天トラベル area names as `search_hotels` returns in `candidates`. */
	place?: string;
	latitude?: number;
	longitude?: number;
	/** Defaults to {@link DEFAULT_RADIUS_KM}. */
	radius_km?: number;
	/** The upper limit of the charge per night, in yen. */
	max_charge_yen?: number;
}

/** A plan as `search_hotels` returns it to the model. */
export interface FoundPlan {
	name: string;
	room: string;
	meals: string;
	/** Rakuten's total for the stay, in yen; `null` when it gave none. */
	total_yen: number | null;
	booking_url: string;
}

/** A hotel as `search_hotels` returns it to the model. */
export interface FoundHotel {
	name: string;
	address: string;
	nearest_station: string | null;
	access: string | null;
	/** Out of 5; `null` when it has no review. */
	review_average: number | null;
	review_count: number;
	/** The cheapest plans, at most {@link PLANS_PER_HOTEL}. */
	plans: FoundPlan[];
	/** How many plans were left out of `plans`. */
	more_plans: number;
}

/**
 * What `search_hotels` returns to the model.
 *
 * - `found`: the hotels with a vacancy (possibly none). `reply` lists the first {@link LISTED_HOTELS} with their
 *   cheapest plan and ends with Rakuten's credit, as its terms require. `total_hotels` counts every hotel Rakuten
 *   found, beyond those in `hotels`.
 * - `ask_place`: `place` did not name one searchable area. `reason` is `no_match` (no area has that name),
 *   `ambiguous` (several do) or `too_broad` (the area is split further); `candidates` are paths to send back as
 *   `place` once the user has chosen.
 */
export type SearchHotelsOutput =
	| {
			status: "found";
			reply: string;
			area: string | null;
			hotels: FoundHotel[];
			total_hotels: number;
	  }
	| {
			status: "ask_place";
			reason: "no_match" | "ambiguous" | "too_broad";
			place: string;
			candidates: string[];
	  };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOTELS = 10;
const LISTED_HOTELS = 5;
const PLANS_PER_HOTEL = 5;
const MAX_CANDIDATES = 20;
const MAX_ROOMS = 10;
const MIN_RADIUS_KM = 0.1;
const MAX_RADIUS_KM = 3;
const DEFAULT_RADIUS_KM = 1;
const PATH_SEPARATOR = " > ";

/**
 * Builds the conversation tool `search_hotels`, with which a registered user looks up 楽天トラベル's hotels with
 * a vacancy for dates, a party and a place, with each plan's total and booking page. Nothing is booked.
 *
 * @param deps `travel` is `null` when Rakuten's application ID or access key is not set (`rakutenTravelFrom`),
 *   which every call reports. `now` defaults to `Date.now`, to refuse a check-in already past.
 */
export function searchHotelsTool(deps: {
	users: UserRegistry;
	travel: HotelSearch | null;
	now?: () => number;
}): ConversationTool<SearchHotelsInput, SearchHotelsOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "search_hotels",
		description: [
			"Look up hotels in Japan with a vacancy on Rakuten Travel (楽天トラベル) for check-in and check-out dates,",
			"a number of adults and rooms, and a place. It books nothing: the user books on the plan's `booking_url`.",
			"Give the place either as `place` or as `latitude` and `longitude` with `radius_km`. When `status` is",
			"`ask_place`, show the user `candidates`, ask which one they mean, and call again with it as `place`",
			"exactly as written.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				checkin_date: {
					type: "string",
					description: "The check-in date, YYYY-MM-DD, Japan time.",
				},
				checkout_date: {
					type: "string",
					description:
						"The check-out date, YYYY-MM-DD, Japan time. After `checkin_date`.",
				},
				adults: {
					type: "integer",
					minimum: 1,
					description: "How many adults in total, over every room.",
				},
				rooms: {
					type: "integer",
					minimum: 1,
					maximum: MAX_ROOMS,
					description: "How many rooms. 1 when the user does not say.",
				},
				place: {
					type: "string",
					description:
						"A place name in Japanese (a prefecture, a city, a district, a station area), or one of the `candidates` a previous call returned.",
				},
				latitude: {
					type: "number",
					description: "The latitude of the centre, WGS84 degrees.",
				},
				longitude: {
					type: "number",
					description: "The longitude of the centre, WGS84 degrees.",
				},
				radius_km: {
					type: "number",
					minimum: MIN_RADIUS_KM,
					maximum: MAX_RADIUS_KM,
					description: `The radius around the centre in km, ${MIN_RADIUS_KM} to ${MAX_RADIUS_KM}. ${DEFAULT_RADIUS_KM} when omitted.`,
				},
				max_charge_yen: {
					type: "integer",
					minimum: 1,
					description:
						"The upper limit of the charge per night, in yen. Omit when the user gives none.",
				},
			},
			required: ["checkin_date", "checkout_date", "adults"],
			additionalProperties: false,
		},
		async run(input, context) {
			await requireRegistered(deps.users, context.user);
			const travel = deps.travel;
			if (travel === null) {
				throw new ToolError(
					"楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
				);
			}
			const checkin = requireDate(input.checkin_date, "チェックイン日");
			const checkout = requireDate(input.checkout_date, "チェックアウト日");
			if (checkin.epochDay < japanToday(now())) {
				throw new ToolError(
					`チェックイン日（${checkin.text}）はもう過ぎています`,
				);
			}
			if (checkout.epochDay <= checkin.epochDay) {
				throw new ToolError(
					`チェックアウト日（${checkout.text}）はチェックイン日（${checkin.text}）より後にしてください`,
				);
			}
			const rooms = requireRooms(input.rooms);
			const adultsPerRoom = requireAdultsPerRoom(input.adults, rooms);
			const maxCharge = requireMaxCharge(input.max_charge_yen);
			const where = requireWhere(input);

			let location: HotelLocation;
			let areaLabel: string | null = null;
			if (where.kind === "place") {
				const areas = await call(() => travel.areas());
				const resolved = resolvePlace(areas, where.place);
				if (resolved.kind !== "found") {
					return {
						status: "ask_place",
						reason: resolved.kind,
						place: where.place,
						candidates: resolved.candidates,
					};
				}
				location = { kind: "area", area: resolved.area };
				areaLabel = label(resolved.area);
			} else {
				location = where;
			}
			const result = await call(() =>
				travel.searchVacantHotels({
					checkinDate: checkin.text,
					checkoutDate: checkout.text,
					adults: adultsPerRoom,
					rooms,
					location,
					maxCharge,
					hits: HOTELS,
				}),
			);
			return found(result, areaLabel);
		},
	};
}

/** Runs a Rakuten call, turning its failure into what the user can do about it. */
async function call<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof RakutenTravelError)) {
			throw error;
		}
		switch (error.kind) {
			case "rate_limited":
				throw new ToolError(
					"楽天トラベルへの問い合わせが短い間に重なったため、楽天に止められました。1分ほどおいてからやり直してください",
				);
			case "unauthorized":
				throw new ToolError(
					"楽天ウェブサービスがアプリ ID かアクセスキーを受け付けませんでした。管理者に楽天の設定を確かめるよう頼んでください",
				);
			case "bad_request":
				throw new ToolError(
					`楽天トラベルが検索の条件を受け付けませんでした${error.description === null ? "" : `（${error.description}）`}。日付・人数・場所を見直してください`,
				);
			case "unavailable":
			case "unreachable":
			case "invalid_response":
				console.error("searching Rakuten Travel failed", error);
				throw new ToolError(
					"楽天トラベルから答えが得られず、空室を調べられませんでした。しばらくしてからやり直してください",
				);
		}
	}
}

function found(
	result: VacantHotelResult,
	area: string | null,
): SearchHotelsOutput {
	const hotels = result.hotels.map(foundHotel);
	return {
		status: "found",
		reply: hotelsReply(hotels),
		area,
		hotels,
		total_hotels: Math.max(result.recordCount, result.hotels.length),
	};
}

/** Lists the first {@link LISTED_HOTELS} of `hotels`, each with its cheapest plan, and Rakuten's credit. */
function hotelsReply(hotels: readonly FoundHotel[]): string {
	const lines = hotels.slice(0, LISTED_HOTELS).flatMap((hotel) => {
		const plan = hotel.plans[0];
		if (plan === undefined) {
			return [];
		}
		const price =
			plan.total_yen === null
				? "料金は予約ページで"
				: `合計 ${plan.total_yen.toLocaleString("ja-JP")}円`;
		return [
			`- **${hotel.name}** ${plan.name}（${plan.meals}）${price} [予約ページ](${plan.booking_url})`,
		];
	});
	const body =
		lines.length === 0
			? "空室のある宿は見つかりませんでした。日程・場所・予算を変えて探せます"
			: lines.join("\n");
	return `${body}\n${RAKUTEN_CREDIT}`;
}

function foundHotel(hotel: VacantHotel): FoundHotel {
	const plans = [...hotel.plans].sort(
		(a, b) =>
			(a.total ?? Number.POSITIVE_INFINITY) -
			(b.total ?? Number.POSITIVE_INFINITY),
	);
	return {
		name: hotel.name,
		address: hotel.address,
		nearest_station: hotel.nearestStation,
		access: hotel.access,
		review_average: hotel.reviewAverage,
		review_count: hotel.reviewCount,
		plans: plans.slice(0, PLANS_PER_HOTEL).map((plan) => ({
			name: plan.planName,
			room: plan.roomName,
			meals: mealsText(plan.withBreakfast, plan.withDinner),
			total_yen: plan.total,
			booking_url: plan.reserveUrl,
		})),
		more_plans: Math.max(0, plans.length - PLANS_PER_HOTEL),
	};
}

function mealsText(breakfast: boolean, dinner: boolean): string {
	if (breakfast && dinner) {
		return "朝食・夕食付き";
	}
	if (breakfast) {
		return "朝食付き";
	}
	if (dinner) {
		return "夕食付き";
	}
	return "食事なし";
}

type PlaceResolution =
	| { kind: "found"; area: AreaClass }
	| { kind: "no_match" | "ambiguous" | "too_broad"; candidates: string[] };

/**
 * Finds the one leaf area `place` names. The last term of `place` is matched against the area's own name: whole,
 * then one of its `・`-separated parts (楽天 names a 詳細 after several stations, as 新宿・中野・荻窪・四谷), then
 * a part of it; the first way that matches anything decides. The terms before it (a path from `candidates`, or
 * words such as 東京 新宿) must each be part of a name above the area.
 */
export function resolvePlace(
	areas: AreaClass[],
	place: string,
): PlaceResolution {
	const terms = normalize(place)
		.split(/[>/\s]+/)
		.filter((term) => term !== "");
	const last = terms.at(-1);
	if (last === undefined) {
		return { kind: "no_match", candidates: prefectures(areas) };
	}
	const above = terms.slice(0, -1);
	const scoped = areas.filter((area) =>
		above.every((term) =>
			area.names.slice(0, -1).some((name) => looselyMatches(name, term)),
		),
	);
	const tiers: ((name: string) => boolean)[] = [
		(name) => name === last,
		(name) => name.split(/[・、,]/).includes(last),
		(name) => name.includes(last),
	];
	for (const tier of tiers) {
		const matches = broadest(
			scoped.filter((area) => tier(normalize(area.name))),
		);
		if (matches.length === 0) {
			continue;
		}
		if (matches.length > 1) {
			return {
				kind: "ambiguous",
				candidates: matches.slice(0, MAX_CANDIDATES).map(label),
			};
		}
		const area = matches[0];
		if (area.leaf) {
			return { kind: "found", area };
		}
		return {
			kind: "too_broad",
			candidates: childrenOf(areas, area).slice(0, MAX_CANDIDATES).map(label),
		};
	}
	return {
		kind: "no_match",
		candidates:
			above.length > 0 && scoped.length > 0
				? scoped
						.filter((area) => area.leaf)
						.slice(0, MAX_CANDIDATES)
						.map(label)
				: prefectures(areas),
	};
}

/** Drops the areas that lie under another of `areas`, so that a match on a prefecture is not split by its towns. */
function broadest(areas: AreaClass[]): AreaClass[] {
	return areas.filter(
		(area) => !areas.some((other) => other !== area && isUnder(area, other)),
	);
}

function isUnder(area: AreaClass, ancestor: AreaClass): boolean {
	if (area.middleClassCode !== ancestor.middleClassCode) {
		return false;
	}
	switch (ancestor.level) {
		case "middle":
			return area.level !== "middle";
		case "small":
			return (
				area.level === "detail" &&
				area.smallClassCode === ancestor.smallClassCode
			);
		case "detail":
			return false;
	}
}

function childrenOf(areas: AreaClass[], parent: AreaClass): AreaClass[] {
	const depth = parent.names.length + 1;
	return areas.filter(
		(area) => area.names.length === depth && isUnder(area, parent),
	);
}

function prefectures(areas: AreaClass[]): string[] {
	return areas.filter((area) => area.level === "middle").map(label);
}

function label(area: AreaClass): string {
	return area.names.join(PATH_SEPARATOR);
}

function looselyMatches(name: string, term: string): boolean {
	const normalized = normalize(name);
	return normalized.includes(term) || term.includes(normalized);
}

function normalize(text: string): string {
	return text.normalize("NFKC").trim().toLowerCase();
}

/** The day of a `YYYY-MM-DD` date, counted from 1970-01-01. */
interface CalendarDate {
	text: string;
	epochDay: number;
}

function requireDate(value: unknown, label: string): CalendarDate {
	const text = typeof value === "string" ? value.trim() : "";
	const match = DATE.exec(text);
	if (match === null) {
		throw new ToolError(
			`${label}は YYYY-MM-DD で指定してください: ${JSON.stringify(value)}`,
		);
	}
	const [, year, month, day] = match.map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new ToolError(`${text} という日付はありません`);
	}
	return { text, epochDay: parsed.getTime() / DAY_MS };
}

function japanToday(now: number): number {
	return Math.floor((now + JST_OFFSET_MS) / DAY_MS);
}

function requireRooms(value: unknown): number {
	if (value === undefined || value === null) {
		return 1;
	}
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > MAX_ROOMS
	) {
		throw new ToolError(
			`部屋数は 1 から ${MAX_ROOMS} の整数で指定してください`,
		);
	}
	return value;
}

/**
 * Returns the adults per room, which VacantHotelSearch's `adultNum` counts.
 *
 * @throws {ToolError} When `adults` is not a positive integer, or cannot be split evenly over the rooms.
 */
function requireAdultsPerRoom(value: unknown, rooms: number): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new ToolError("大人の人数は 1 以上の整数で指定してください");
	}
	if (value % rooms !== 0) {
		throw new ToolError(
			`楽天トラベルは1部屋あたりの人数で探すため、大人 ${value} 人を ${rooms} 部屋に同じ人数ずつ分けられる組み合わせにしてください`,
		);
	}
	return value / rooms;
}

function requireMaxCharge(value: unknown): number | null {
	if (value === undefined || value === null) {
		return null;
	}
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new ToolError("上限の料金は 1 円以上の整数で指定してください");
	}
	return value;
}

type Where =
	| { kind: "place"; place: string }
	| { kind: "point"; latitude: number; longitude: number; radiusKm: number };

function requireWhere(input: SearchHotelsInput): Where {
	const place = typeof input.place === "string" ? input.place.trim() : "";
	const hasPoint =
		input.latitude !== undefined ||
		input.longitude !== undefined ||
		input.radius_km !== undefined;
	if (place !== "" && hasPoint) {
		throw new ToolError(
			"場所は地名か緯度・経度のどちらか一方で指定してください",
		);
	}
	if (place !== "") {
		return { kind: "place", place };
	}
	if (!hasPoint) {
		throw new ToolError("場所（地名、または緯度・経度）を指定してください");
	}
	const { latitude, longitude } = input;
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
	const radius = input.radius_km ?? DEFAULT_RADIUS_KM;
	if (
		typeof radius !== "number" ||
		!Number.isFinite(radius) ||
		radius < MIN_RADIUS_KM ||
		radius > MAX_RADIUS_KM
	) {
		throw new ToolError(
			`半径は ${MIN_RADIUS_KM} から ${MAX_RADIUS_KM} km の間で指定してください`,
		);
	}
	return {
		kind: "point",
		latitude,
		longitude,
		radiusKm: Math.round(radius * 10) / 10,
	};
}
