/** ホットペッパーグルメ グルメサーチ API. */
export const GOURMET_SEARCH_API =
	"https://webservice.recruit.co.jp/hotpepper/gourmet/v1/";

/** The credit the Hot Pepper Gourmet Web Service's guideline requires wherever results from its APIs are shown. */
export const HOTPEPPER_CREDIT =
	"Powered by ホットペッパーグルメ Webサービス (http://webservice.recruit.co.jp/)";

/** The radii, in metres, グルメサーチ takes around a point, by its `range` code. */
const RANGE_CODES = { 300: "1", 500: "2", 1000: "3", 2000: "4", 3000: "5" };

/** A radius グルメサーチ takes around a point, in metres. */
export type SearchRadius = keyof typeof RANGE_CODES;

/** The radii グルメサーチ takes, smallest first. */
export const SEARCH_RADII = Object.keys(RANGE_CODES).map(
	Number,
) as SearchRadius[];

/** The most shops グルメサーチ returns in one answer. */
export const MAX_COUNT = 100;

/**
 * A グルメサーチ query. At least one of `keyword` and `point` is set, since the API refuses a search with no
 * condition.
 */
export interface GourmetQuery {
	/** Words that must all appear in a shop's name, address, station, genre or catch copy; `null` for none. */
	keyword: string | null;
	/** A circle around a point (WGS84 degrees); `null` for none. Shops come nearest first when set. */
	point: { latitude: number; longitude: number; radius: SearchRadius } | null;
	/** Only shops with private rooms. */
	privateRoom: boolean;
	/** Only shops that are all non-smoking. */
	nonSmoking: boolean;
	/** Only shops open for lunch. */
	lunch: boolean;
	/** How many shops to return, 1–{@link MAX_COUNT}. */
	count: number;
}

/** A shop as グルメサーチ lists it. Text fields are Hot Pepper's own wording, `null` when it gave none. */
export interface GourmetShop {
	id: string;
	name: string;
	address: string;
	stationName: string | null;
	access: string | null;
	genre: string | null;
	/** The genre's own catch copy, e.g. 「炭火焼き鳥と日本酒」. */
	genreCatch: string | null;
	/** The shop's catch copy. */
	catchCopy: string | null;
	/** The dinner budget band, e.g. 「3001～4000円」. */
	budget: string | null;
	/** The shop's own word on the average spend, e.g. 「3500円（通常平均）」. */
	budgetAverage: string | null;
	/** Opening hours as the shop writes them. */
	open: string | null;
	/** Closing days as the shop writes them. */
	close: string | null;
	/** Whether there are private rooms, as the shop writes it (「あり：…」/「なし」). */
	privateRoom: string | null;
	/** Whether smoking is allowed, as the shop writes it. */
	nonSmoking: string | null;
	/** The number of seats; `null` when not given. */
	capacity: number | null;
	/** The shop's page on ホットペッパーグルメ. */
	url: string;
}

/** What グルメサーチ found: `available` is the number of shops over every page. */
export interface GourmetResult {
	available: number;
	shops: GourmetShop[];
}

/**
 * Why a グルメサーチ call gave no answer:
 *
 * - `unauthorized`: the API key (or the calling IP) was refused (code 2000).
 * - `bad_request`: the query was refused (code 3000); `description` is the API's own message.
 * - `unavailable`: the API reported a server fault (code 1000) or answered 5xx.
 * - `unreachable`: no response at all.
 * - `invalid_response`: an answer that is not the JSON documented.
 */
export type HotPepperErrorKind =
	| "unauthorized"
	| "bad_request"
	| "unavailable"
	| "unreachable"
	| "invalid_response";

/** A グルメサーチ call that gave no usable answer; see {@link HotPepperErrorKind}. */
export class HotPepperError extends Error {
	override readonly name = "HotPepperError";
	readonly kind: HotPepperErrorKind;
	/** The API's message, when it gave one. */
	readonly description: string | null;

	constructor(
		kind: HotPepperErrorKind,
		description: string | null,
		options?: ErrorOptions,
	) {
		super(
			`Hot Pepper Gourmet ${kind}${description === null ? "" : `: ${description}`}`,
			options,
		);
		this.kind = kind;
		this.description = description;
	}
}

/** What {@link HotPepperGourmet} needs. */
export interface HotPepperGourmetOptions {
	/** The API key issued by リクルート WEB サービス. */
	apiKey: string;
	/** Defaults to the global `fetch`; tests pass a fake API. */
	fetch?: typeof fetch;
}

/**
 * Builds a {@link HotPepperGourmet}, or returns `null` when the API key is missing, which the caller reports as
 * Hot Pepper not being set up.
 */
export function hotPepperGourmetFrom(
	options: Omit<HotPepperGourmetOptions, "apiKey"> & {
		apiKey: string | undefined;
	},
): HotPepperGourmet | null {
	const apiKey = options.apiKey?.trim() ?? "";
	if (apiKey === "") {
		return null;
	}
	return new HotPepperGourmet({ ...options, apiKey });
}

/** Calls ホットペッパーグルメ's グルメサーチ with one API key. */
export class HotPepperGourmet {
	readonly #apiKey: string;
	readonly #fetch: typeof fetch;

	constructor(options: HotPepperGourmetOptions) {
		this.#apiKey = options.apiKey;
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the shops that match `query`: nearest first when it has a point, in Hot Pepper's recommended order
	 * otherwise.
	 *
	 * @throws {RangeError} When `query` has neither a keyword nor a point, or `count` is out of range.
	 * @throws {HotPepperError} When グルメサーチ gives no usable answer.
	 */
	async searchShops(query: GourmetQuery): Promise<GourmetResult> {
		const keyword = query.keyword?.trim() ?? "";
		if (keyword === "" && query.point === null) {
			throw new RangeError("a shop search needs a keyword or a point");
		}
		if (
			!Number.isInteger(query.count) ||
			query.count < 1 ||
			query.count > MAX_COUNT
		) {
			throw new RangeError(`count must be 1 to ${MAX_COUNT}: ${query.count}`);
		}
		const url = new URL(GOURMET_SEARCH_API);
		url.searchParams.set("key", this.#apiKey);
		url.searchParams.set("format", "json");
		url.searchParams.set("count", String(query.count));
		if (keyword !== "") {
			url.searchParams.set("keyword", keyword);
		}
		if (query.point !== null) {
			url.searchParams.set("lat", String(query.point.latitude));
			url.searchParams.set("lng", String(query.point.longitude));
			url.searchParams.set("range", RANGE_CODES[query.point.radius]);
		}
		if (query.privateRoom) {
			url.searchParams.set("private_room", "1");
		}
		if (query.nonSmoking) {
			url.searchParams.set("non_smoking", "1");
		}
		if (query.lunch) {
			url.searchParams.set("lunch", "1");
		}
		return parseGourmetResults(await this.#get(url));
	}

	async #get(url: URL): Promise<unknown> {
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), {
				method: "GET",
				headers: { Accept: "application/json" },
			});
		} catch (error) {
			// The URL carries the API key, so it is not logged.
			console.error("Hot Pepper Gourmet could not be called", error);
			throw new HotPepperError("unreachable", null, { cause: error });
		}
		let json: unknown;
		try {
			json = await response.json();
		} catch {
			console.error(
				`Hot Pepper Gourmet answered ${response.status} without JSON`,
			);
			throw new HotPepperError(
				response.status >= 500 ? "unavailable" : "invalid_response",
				null,
			);
		}
		// The API answers 200 even for an error, so the body decides.
		const error = errorOf(json);
		if (error !== null) {
			console.warn(
				`Hot Pepper Gourmet failed: ${error.code ?? ""} ${error.message ?? ""}`,
			);
			throw new HotPepperError(errorKind(error.code), error.message);
		}
		if (!response.ok) {
			console.error(`Hot Pepper Gourmet answered ${response.status}`);
			throw new HotPepperError(
				response.status >= 500 ? "unavailable" : "invalid_response",
				null,
			);
		}
		return json;
	}
}

function errorKind(code: string | null): HotPepperErrorKind {
	switch (code) {
		case "1000":
			return "unavailable";
		case "2000":
			return "unauthorized";
		case "3000":
			return "bad_request";
		default:
			return "invalid_response";
	}
}

/**
 * Reads `results.error`, which the reference documents as one element in XML; in JSON it may come as an object
 * or as an array of them.
 */
function errorOf(
	json: unknown,
): { code: string | null; message: string | null } | null {
	if (!isRecord(json) || !isRecord(json.results)) {
		return null;
	}
	const raw = json.results.error;
	const first = Array.isArray(raw) ? raw[0] : raw;
	if (!isRecord(first)) {
		return null;
	}
	const code = first.code;
	return {
		code:
			typeof code === "string" || typeof code === "number"
				? String(code)
				: null,
		message: text(first.message),
	};
}

/**
 * Returns the shops in a グルメサーチ answer (`format=json`): `results.shop` is an array of shops, and
 * `results.results_available` counts them over every page.
 *
 * @throws {HotPepperError} `invalid_response` when it has no `results.shop` array.
 */
export function parseGourmetResults(json: unknown): GourmetResult {
	if (
		!isRecord(json) ||
		!isRecord(json.results) ||
		!Array.isArray(json.results.shop)
	) {
		throw new HotPepperError(
			"invalid_response",
			"グルメサーチ answered without results.shop",
		);
	}
	const shops = json.results.shop.flatMap((raw): GourmetShop[] => {
		if (!isRecord(raw)) {
			return [];
		}
		const id = text(raw.id);
		const name = text(raw.name);
		const url = isRecord(raw.urls) ? text(raw.urls.pc) : null;
		if (id === null || name === null || url === null) {
			return [];
		}
		const genre = isRecord(raw.genre) ? raw.genre : {};
		const budget = isRecord(raw.budget) ? raw.budget : {};
		return [
			{
				id,
				name,
				address: text(raw.address) ?? "",
				stationName: text(raw.station_name),
				access: text(raw.access),
				genre: text(genre.name),
				genreCatch: text(genre.catch),
				catchCopy: text(raw.catch),
				budget: text(budget.name),
				budgetAverage: text(budget.average),
				open: text(raw.open),
				close: text(raw.close),
				privateRoom: text(raw.private_room),
				nonSmoking: text(raw.non_smoking),
				capacity: count(raw.capacity),
				url,
			},
		];
	});
	const available = count(json.results.results_available) ?? shops.length;
	return { available: Math.max(available, shops.length), shops };
}

function count(value: unknown): number | null {
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function text(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
