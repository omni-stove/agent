import type { PngBytes } from "@agent/errand-contract";
import { Hono } from "hono";
import type { Env } from "../types";
import type { BookingScreenshots } from "./desk";

/** The path the booking cards load errand's screenshots from: `<path>/<bookingId>/<name>.png`. */
export const BOOKING_SCREENSHOT_PATH = "/bookings/screenshots";

const BOOKING_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FILE_NAME =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/;

/** The part of the `SNAPSHOTS` R2 bucket that {@link R2BookingScreenshots} writes to. R2's bucket satisfies it. */
export interface BookingScreenshotBucket {
	put(
		key: string,
		value: PngBytes,
		options: { httpMetadata: { contentType: string } },
	): Promise<unknown>;
}

/**
 * Keeps errand's screenshots of a booking page in the `SNAPSHOTS` bucket under `bookings/<bookingId>/<uuid>.png`,
 * and returns the URL on the Worker ({@link bookingScreenshotRoutes}) that a booking card's image loads.
 *
 * The name is a random UUID, so that the URL of a page showing the requester's name, phone and email cannot be
 * guessed from the booking ID; the chat platform must be able to fetch it without credentials.
 */
export class R2BookingScreenshots implements BookingScreenshots {
	readonly #bucket: BookingScreenshotBucket;
	readonly #origin: string | null;
	readonly #newId: () => string;

	/**
	 * @param deps `origin` is the Worker's public origin (`https://agent.example.com`), `null` while it is not
	 *   known; `newId` defaults to `crypto.randomUUID`.
	 */
	constructor(deps: {
		bucket: BookingScreenshotBucket;
		origin: string | null;
		newId?: () => string;
	}) {
		this.#bucket = deps.bucket;
		this.#origin = deps.origin;
		this.#newId = deps.newId ?? (() => crypto.randomUUID());
	}

	/**
	 * Stores `png` for booking `bookingId`.
	 *
	 * @returns The URL the card's image loads it from.
	 * @throws When the Worker's origin is not known, the booking ID cannot be part of a path, or R2 fails.
	 */
	async put(bookingId: string, png: PngBytes): Promise<string> {
		if (this.#origin === null) {
			throw new Error(
				"the Worker's public origin is not known, so no screenshot URL can be made",
			);
		}
		if (!BOOKING_ID.test(bookingId)) {
			throw new RangeError(`not a booking ID to store under: ${bookingId}`);
		}
		const name = `${this.#newId()}.png`;
		await this.#bucket.put(bookingScreenshotKey(bookingId, name), png, {
			httpMetadata: { contentType: "image/png" },
		});
		return `${this.#origin}${BOOKING_SCREENSHOT_PATH}/${bookingId}/${name}`;
	}
}

/** The key in the `SNAPSHOTS` bucket of the screenshot `name` of booking `bookingId`. */
export function bookingScreenshotKey(bookingId: string, name: string): string {
	return `bookings/${bookingId}/${name}`;
}

/**
 * The route the booking cards' images load from: `GET /bookings/screenshots/<bookingId>/<uuid>.png` answers the
 * PNG {@link R2BookingScreenshots} stored, and 404 for anything else. It takes no credentials, because the chat
 * platform fetches the image on its own; the random name is what keeps it from being found. Mount it with
 * `app.route("/", bookingScreenshotRoutes())`.
 */
export function bookingScreenshotRoutes(): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();
	app.get(`${BOOKING_SCREENSHOT_PATH}/:bookingId/:name`, async (c) => {
		const { bookingId, name } = c.req.param();
		if (!BOOKING_ID.test(bookingId) || !FILE_NAME.test(name)) {
			return c.notFound();
		}
		const object = await c.env.SNAPSHOTS.get(
			bookingScreenshotKey(bookingId, name),
		);
		if (object === null) {
			return c.notFound();
		}
		return new Response(object.body, {
			headers: {
				"Content-Type": "image/png",
				"Cache-Control": "private, max-age=86400",
				"X-Content-Type-Options": "nosniff",
				"Referrer-Policy": "no-referrer",
			},
		});
	});
	return app;
}
