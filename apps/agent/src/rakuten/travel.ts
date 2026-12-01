/** 楽天トラベル空室検索 API (VacantHotelSearch). */
export const VACANT_HOTEL_SEARCH_API =
	"https://openapi.rakuten.co.jp/engine/api/Travel/VacantHotelSearch/20170426";
/** 楽天トラベル地区コード API (GetAreaClass). */
export const GET_AREA_CLASS_API =
	"https://openapi.rakuten.co.jp/engine/api/Travel/GetAreaClass/20140210";

/** The credit Rakuten Web Service's terms require wherever results from its APIs are shown. */
export const RAKUTEN_CREDIT =
	"Supported by Rakuten Developers (https://webservice.rakuten.co.jp/)";

const AREA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LEVELS = ["large", "middle", "small", "detail"] as const;

/** The depth of a 楽天トラベル area: 大 (always `japan`), 中 (a prefecture), 小 and 詳細. */
export type AreaLevel = (typeof LEVELS)[number];

/** An area of 楽天トラベル's area classes below 大 (`japan`), as GetAreaClass lists it. */
export interface AreaClass {
	level: Exclude<AreaLevel, "large">;
	code: string;
	name: string;
	/** The names from 中 down to this area, e.g. `["東京都", "東京23区内", "新宿・中野・荻窪・四谷"]`. */
	names: string[];
	largeClassCode: string;
	middleClassCode: string;
	smallClassCode: string | null;
	detailClassCode: string | null;
	/**
	 * Whether no area lies below this one. VacantHotelSearch only takes an area down to its leaf: a 小 with
	 * 詳細 under it needs one of them.
	 */
	leaf: boolean;
}

/** Where to look for hotels: a leaf {@link AreaClass}, or a circle around a point (WGS84 degrees, radius 0.1–3 km). */
export type HotelLocation =
	| { kind: "area"; area: AreaClass }
	| { kind: "point"; latitude: number; longitude: number; radiusKm: number };

/** A VacantHotelSearch query. Dates are `YYYY-MM-DD` in Japan time. */
export interface VacantHotelQuery {
	checkinDate: string;
	checkoutDate: string;
	adults: number;
	rooms: number;
	location: HotelLocation;
	/** The upper limit of the charge in yen, sent as `maxCharge`; `null` for none. */
	maxCharge: number | null;
	/** How many hotels to return, 1–30. */
	hits: number;
}

/** A plan with a vacancy, as VacantHotelSearch lists it under a hotel. */
export interface VacantPlan {
	planId: string;
	planName: string;
	roomName: string;
	withBreakfast: boolean;
	withDinner: boolean;
	/** `dailyCharge.total`, in yen; `null` when Rakuten did not give one. */
	total: number | null;
	/** The plan's booking page on 楽天トラベル. */
	reserveUrl: string;
}

/** A hotel with a vacancy, as VacantHotelSearch lists it. */
export interface VacantHotel {
	hotelNo: string;
	name: string;
	address: string;
	nearestStation: string | null;
	access: string | null;
	/** The average of the reviews, out of 5; `null` when it has none. */
	reviewAverage: number | null;
	reviewCount: number;
	informationUrl: string | null;
	plans: VacantPlan[];
}

/** What VacantHotelSearch found: `recordCount` is the number of hotels over every page. */
export interface VacantHotelResult {
	recordCount: number;
	hotels: VacantHotel[];
}

/**
 * Why a 楽天 API call gave no answer:
 *
 * - `rate_limited`: 429 or `too_many_requests`, for calls too close together. Not retried, since retrying is
 *   what Rakuten throttles.
 * - `unauthorized`: the application ID or access key was refused.
 * - `bad_request`: the query was refused (`wrong_parameter`); `description` is Rakuten's own, in English.
 * - `unavailable`: Rakuten answered 5xx (`system_error`, `service_unavailable`).
 * - `unreachable`: no response at all.
 * - `invalid_response`: an answer that is not the JSON documented.
 */
export type RakutenTravelErrorKind =
	| "rate_limited"
	| "unauthorized"
	| "bad_request"
	| "unavailable"
	| "unreachable"
	| "invalid_response";

/** A 楽天 API call that gave no usable answer; see {@link RakutenTravelErrorKind}. */
export class RakutenTravelError extends Error {
	override readonly name = "RakutenTravelError";
	readonly kind: RakutenTravelErrorKind;
	/** The HTTP status, or `null` when there was no response. */
	readonly status: number | null;
	/** Rakuten's `error_description` (or the like), when it gave one. */
	readonly description: string | null;

	constructor(
		kind: RakutenTravelErrorKind,
		status: number | null,
		description: string | null,
		options?: ErrorOptions,
	) {
		super(
			`Rakuten Travel ${kind}${status === null ? "" : ` (${status})`}${description === null ? "" : `: ${description}`}`,
			options,
		);
		this.kind = kind;
		this.status = status;
		this.description = description;
	}
}

/**
 * Holds GetAreaClass's list for a day. The list barely changes and is large, so one isolate fetches it once
 * rather than on every search.
 */
export class AreaClassCache {
	#areas: Promise<AreaClass[]> | null = null;
	#expiresAt = 0;

	/**
	 * Returns the cached list, or the one `load` gives when none is cached or it is older than a day. A failed
	 * `load` is not kept, so the next call loads again.
	 */
	get(load: () => Promise<AreaClass[]>, now: number): Promise<AreaClass[]> {
		if (this.#areas !== null && now < this.#expiresAt) {
			return this.#areas;
		}
		const areas = load();
		this.#areas = areas;
		this.#expiresAt = now + AREA_CACHE_TTL_MS;
		areas.catch(() => {
			if (this.#areas === areas) {
				this.#areas = null;
			}
		});
		return areas;
	}
}

const ISOLATE_AREA_CACHE = new AreaClassCache();

/** What {@link RakutenTravel} needs. */
export interface RakutenTravelOptions {
	/** The application ID of the app registered on Rakuten Developers. */
	applicationId: string;
	/** The app's access key. */
	accessKey: string;
	/**
	 * Sent as `Referer`, for an app whose allowed websites Rakuten checks against it; omitted when `null` or
	 * absent.
	 */
	referer?: string | null;
	/** Defaults to the global `fetch`; tests pass a fake Rakuten API. */
	fetch?: typeof fetch;
	/** Defaults to the one cache of the isolate; tests pass their own. */
	areaCache?: AreaClassCache;
	now?: () => number;
}

/**
 * Builds a {@link RakutenTravel}, or returns `null` when the application ID or the access key is missing, which
 * the caller reports as Rakuten not being set up.
 */
export function rakutenTravelFrom(
	options: Omit<RakutenTravelOptions, "applicationId" | "accessKey"> & {
		applicationId: string | undefined;
		accessKey: string | undefined;
	},
): RakutenTravel | null {
	const applicationId = options.applicationId?.trim() ?? "";
	const accessKey = options.accessKey?.trim() ?? "";
	if (applicationId === "" || accessKey === "") {
		return null;
	}
	return new RakutenTravel({ ...options, applicationId, accessKey });
}

/** Calls 楽天トラベル's VacantHotelSearch and GetAreaClass with one Rakuten app's credentials. */
export class RakutenTravel {
	readonly #applicationId: string;
	readonly #accessKey: string;
	readonly #referer: string | null;
	readonly #fetch: typeof fetch;
	readonly #areaCache: AreaClassCache;
	readonly #now: () => number;

	constructor(options: RakutenTravelOptions) {
		this.#applicationId = options.applicationId;
		this.#accessKey = options.accessKey;
		this.#referer = options.referer ?? null;
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
		this.#areaCache = options.areaCache ?? ISOLATE_AREA_CACHE;
		this.#now = options.now ?? Date.now;
	}

	/**
	 * Returns every area of 楽天トラベル below 大, from the isolate's cache when it has them.
	 *
	 * @throws {RakutenTravelError} When GetAreaClass gives no usable answer.
	 */
	areas(): Promise<AreaClass[]> {
		return this.#areaCache.get(async () => {
			const json = await this.#get(GET_AREA_CLASS_API, "GetAreaClass", {});
			if (json === null) {
				throw new RakutenTravelError(
					"invalid_response",
					404,
					"GetAreaClass found no area",
				);
			}
			const areas = parseAreaClasses(json);
			if (areas.length === 0) {
				throw new RakutenTravelError(
					"invalid_response",
					200,
					"GetAreaClass answered without areas",
				);
			}
			return areas;
		}, this.#now());
	}

	/**
	 * Returns the hotels with a vacancy for `query`, with their plans; none when Rakuten answers `not_found`.
	 *
	 * @throws {RakutenTravelError} When VacantHotelSearch gives no usable answer.
	 */
	async searchVacantHotels(
		query: VacantHotelQuery,
	): Promise<VacantHotelResult> {
		const params: Record<string, string> = {
			checkinDate: query.checkinDate,
			checkoutDate: query.checkoutDate,
			adultNum: String(query.adults),
			roomNum: String(query.rooms),
			hits: String(query.hits),
		};
		if (query.maxCharge !== null) {
			params.maxCharge = String(query.maxCharge);
		}
		const location = query.location;
		if (location.kind === "area") {
			const area = location.area;
			params.largeClassCode = area.largeClassCode;
			params.middleClassCode = area.middleClassCode;
			if (area.smallClassCode !== null) {
				params.smallClassCode = area.smallClassCode;
			}
			if (area.detailClassCode !== null) {
				params.detailClassCode = area.detailClassCode;
			}
		} else {
			params.latitude = String(location.latitude);
			params.longitude = String(location.longitude);
			params.searchRadius = String(location.radiusKm);
			// Without it, Rakuten reads the point as Tokyo Datum in seconds.
			params.datumType = "1";
		}
		const json = await this.#get(
			VACANT_HOTEL_SEARCH_API,
			"VacantHotelSearch",
			params,
		);
		if (json === null) {
			return { recordCount: 0, hotels: [] };
		}
		return parseVacantHotels(json);
	}

	/** Returns the JSON answer, or `null` for Rakuten's `not_found`. */
	async #get(
		endpoint: string,
		label: string,
		params: Record<string, string>,
	): Promise<unknown> {
		const url = new URL(endpoint);
		url.searchParams.set("applicationId", this.#applicationId);
		url.searchParams.set("accessKey", this.#accessKey);
		url.searchParams.set("format", "json");
		for (const [key, value] of Object.entries(params)) {
			url.searchParams.set(key, value);
		}
		const headers: Record<string, string> = { Accept: "application/json" };
		if (this.#referer !== null) {
			headers.Referer = this.#referer;
		}
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), { method: "GET", headers });
		} catch (error) {
			// The URL carries the access key, so only the API's name is logged.
			console.error(`Rakuten ${label} could not be called`, error);
			throw new RakutenTravelError("unreachable", null, null, {
				cause: error,
			});
		}
		if (response.status === 429) {
			await response.body?.cancel();
			console.warn(`Rakuten ${label} is rate limited`);
			throw new RakutenTravelError("rate_limited", 429, null);
		}
		let json: unknown;
		try {
			json = await response.json();
		} catch {
			console.error(
				`Rakuten ${label} answered ${response.status} without JSON`,
			);
			throw new RakutenTravelError(
				response.ok || response.status < 500
					? "invalid_response"
					: "unavailable",
				response.status,
				null,
			);
		}
		if (response.ok) {
			return json;
		}
		const { code, description } = errorOf(json);
		console.warn(
			`Rakuten ${label} failed: ${response.status} ${code ?? ""} ${description ?? ""}`,
		);
		if (code === "not_found" || (response.status === 404 && code === null)) {
			return null;
		}
		throw new RakutenTravelError(
			errorKind(response.status, code, description),
			response.status,
			description,
		);
	}
}

function errorKind(
	status: number,
	code: string | null,
	description: string | null,
): RakutenTravelErrorKind {
	const normalized = code?.toLowerCase() ?? "";
	if (normalized.includes("too_many_requests")) {
		return "rate_limited";
	}
	if (status === 401 || status === 403) {
		return "unauthorized";
	}
	if (status >= 500) {
		return "unavailable";
	}
	// Rakuten refuses an unknown application ID as a `wrong_parameter` like any other parameter.
	if (description !== null && /applicationid|accesskey/i.test(description)) {
		return "unauthorized";
	}
	return "bad_request";
}

/**
 * Reads Rakuten's error body: `{ error, error_description }`, or `{ errors: { errorCode, errorMessage } }` as
 * the API gateway answers.
 */
function errorOf(json: unknown): {
	code: string | null;
	description: string | null;
} {
	if (!isRecord(json)) {
		return { code: null, description: null };
	}
	if (typeof json.error === "string") {
		return {
			code: json.error,
			description: text(json.error_description),
		};
	}
	if (isRecord(json.errors)) {
		const code = json.errors.errorCode;
		return {
			code:
				typeof code === "string" || typeof code === "number"
					? String(code)
					: null,
			description: text(json.errors.errorMessage),
		};
	}
	return { code: null, description: null };
}

interface ClassInfo {
	level: AreaLevel;
	code: string;
	name: string;
}

type AreaContext = Partial<Record<AreaLevel, ClassInfo>>;

/**
 * Returns the areas in a GetAreaClass answer. Each area is told by its `<level>ClassCode` and
 * `<level>ClassName`, wherever it sits: the answer nests them in arrays and wrapper objects whose shape differs
 * between format versions, and an area's children sit next to its code in the same array.
 */
export function parseAreaClasses(json: unknown): AreaClass[] {
	const found = new Map<string, AreaContext>();
	const record = (context: AreaContext) => {
		const key = LEVELS.map((level) => context[level]?.code ?? "").join("/");
		found.set(key, context);
	};
	const visit = (node: unknown, context: AreaContext) => {
		if (Array.isArray(node)) {
			const infos = node.map(classInfo);
			const own = infos.filter((info) => info !== null);
			let inner = context;
			if (own.length === 1) {
				inner = enter(context, own[0]);
				record(inner);
			} else {
				for (const info of own) {
					record(enter(context, info));
				}
			}
			for (const [index, child] of node.entries()) {
				if (infos[index] === null) {
					visit(child, inner);
				}
			}
			return;
		}
		if (!isRecord(node)) {
			return;
		}
		const info = classInfo(node);
		const inner = info === null ? context : enter(context, info);
		if (info !== null) {
			record(inner);
		}
		for (const value of Object.values(node)) {
			if (typeof value === "object" && value !== null) {
				visit(value, inner);
			}
		}
	};
	visit(json, {});

	const areas: AreaClass[] = [];
	const parents = new Set<string>();
	for (const context of found.values()) {
		const deepest = LEVELS.findLastIndex(
			(level) => context[level] !== undefined,
		);
		if (deepest > 1) {
			parents.add(areaKey(context, deepest - 1));
		}
	}
	for (const context of found.values()) {
		const { large, middle, small, detail } = context;
		if (large === undefined || middle === undefined) {
			continue;
		}
		if (detail !== undefined && small === undefined) {
			continue;
		}
		const self = detail ?? small ?? middle;
		const depth = LEVELS.indexOf(self.level);
		areas.push({
			level: self.level as AreaClass["level"],
			code: self.code,
			name: self.name,
			names: [middle, small, detail]
				.filter((info) => info !== undefined)
				.map((info) => info.name),
			largeClassCode: large.code,
			middleClassCode: middle.code,
			smallClassCode: small?.code ?? null,
			detailClassCode: detail?.code ?? null,
			leaf: !parents.has(areaKey(context, depth)),
		});
	}
	return areas;
}

function areaKey(context: AreaContext, depth: number): string {
	return LEVELS.slice(0, depth + 1)
		.map((level) => context[level]?.code ?? "")
		.join("/");
}

function classInfo(node: unknown): ClassInfo | null {
	if (!isRecord(node)) {
		return null;
	}
	for (const level of LEVELS) {
		const code = node[`${level}ClassCode`];
		if (typeof code === "string" && code !== "") {
			return { level, code, name: text(node[`${level}ClassName`]) ?? code };
		}
	}
	return null;
}

function enter(context: AreaContext, info: ClassInfo): AreaContext {
	const inner: AreaContext = {};
	for (const level of LEVELS) {
		if (level === info.level) {
			inner[level] = info;
			return inner;
		}
		inner[level] = context[level];
	}
	return inner;
}

/**
 * Returns the hotels in a VacantHotelSearch answer (format version 1): `hotels[].hotel` is an array of
 * `{ hotelBasicInfo }`, `{ roomInfo: [{ roomBasicInfo }, { dailyCharge }] }` and other sections.
 *
 * @throws {RakutenTravelError} `invalid_response` when it has no `hotels` array.
 */
export function parseVacantHotels(json: unknown): VacantHotelResult {
	if (!isRecord(json) || !Array.isArray(json.hotels)) {
		throw new RakutenTravelError(
			"invalid_response",
			200,
			"VacantHotelSearch answered without hotels",
		);
	}
	const hotels: VacantHotel[] = [];
	for (const entry of json.hotels) {
		const sections = isRecord(entry) ? entry.hotel : undefined;
		const hotel = parseHotel(Array.isArray(sections) ? sections : [entry]);
		if (hotel !== null) {
			hotels.push(hotel);
		}
	}
	const paging = isRecord(json.pagingInfo) ? json.pagingInfo : {};
	const recordCount = numberOf(paging.recordCount);
	return { recordCount: recordCount ?? hotels.length, hotels };
}

function parseHotel(sections: unknown[]): VacantHotel | null {
	let basic: Record<string, unknown> | null = null;
	const plans: VacantPlan[] = [];
	for (const section of sections) {
		if (!isRecord(section)) {
			continue;
		}
		if (isRecord(section.hotelBasicInfo)) {
			basic = section.hotelBasicInfo;
		}
		if (Array.isArray(section.roomInfo)) {
			const plan = parsePlan(section.roomInfo);
			if (plan !== null) {
				plans.push(plan);
			}
		}
	}
	if (basic === null) {
		return null;
	}
	const hotelNo = basic.hotelNo;
	const name = text(basic.hotelName);
	if (
		(typeof hotelNo !== "number" && typeof hotelNo !== "string") ||
		name === null
	) {
		return null;
	}
	const reviewAverage = numberOf(basic.reviewAverage);
	return {
		hotelNo: String(hotelNo),
		name,
		address: [text(basic.address1), text(basic.address2)]
			.filter((part) => part !== null)
			.join(""),
		nearestStation: text(basic.nearestStation),
		access: text(basic.access),
		reviewAverage:
			reviewAverage === null || reviewAverage <= 0 ? null : reviewAverage,
		reviewCount: numberOf(basic.reviewCount) ?? 0,
		informationUrl: text(basic.hotelInformationUrl),
		plans,
	};
}

function parsePlan(parts: unknown[]): VacantPlan | null {
	let room: Record<string, unknown> | null = null;
	let charge: Record<string, unknown> | null = null;
	for (const part of parts) {
		if (!isRecord(part)) {
			continue;
		}
		if (isRecord(part.roomBasicInfo)) {
			room = part.roomBasicInfo;
		}
		if (isRecord(part.dailyCharge)) {
			charge = part.dailyCharge;
		}
	}
	const reserveUrl = text(room?.reserveUrl);
	if (room === null || reserveUrl === null) {
		return null;
	}
	const planId = room.planId;
	return {
		planId:
			typeof planId === "number" || typeof planId === "string"
				? String(planId)
				: "",
		planName: text(room.planName) ?? "",
		roomName: text(room.roomName) ?? "",
		withBreakfast: numberOf(room.withBreakfastFlag) === 1,
		withDinner: numberOf(room.withDinnerFlag) === 1,
		total: numberOf(charge?.total),
		reserveUrl,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function numberOf(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}
