import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser, Platform } from "../types";
import {
	findPurpose,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "./purposes";

/**
 * Where an image request of the thread stands, as its card shows it.
 *
 * - `awaiting_purpose`: the thread did not say the purpose; the card asks the requester to pick it.
 * - `drawing`: the purpose was picked and the image is being drawn.
 * - `drawn`: the image was posted.
 * - `failed`: the service refused or failed.
 */
export type ImageRequestStatus =
	| "awaiting_purpose"
	| "drawing"
	| "drawn"
	| "failed";

/** An image request of the thread, as stored in its `image_requests` table. */
export interface ImageRequestRecord {
	id: number;
	use: ImageUse;
	/** What to draw, in English, as `generate_image` was given it. */
	description: string;
	/** The shape asked for, or picked with the purpose; `null` for the purpose's own. */
	aspect: ImageAspect | null;
	/** The purpose picked; `null` while awaiting it. */
	purpose: string | null;
	status: ImageRequestStatus;
	/** Who asked; the only one who may pick the purpose. */
	requestedBy: ChatUser;
	/** The chat message ID of the request's card; `null` until it has been posted. */
	cardMessageId: string | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
	updatedAt: number;
}

/**
 * How long after it started a drawing counts as stalled, so that {@link ImageRequestStore.retry} takes it up again.
 */
// Longer than any generator waits (ModelsLab's queue, about 3 minutes), so that a drawing still running is not doubled.
export const DRAWING_STALLED_MS = 10 * 60_000;

/**
 * What {@link ImageRequestStore.choose} or {@link ImageRequestStore.retry} did: the request now drawing, or why the
 * press was not taken.
 */
export type ChoosePurposeOutcome =
	| { kind: "chosen"; request: ImageRequestRecord }
	| { kind: "rejected"; reason: string };

type Row = Record<string, SqlValue>;

/**
 * The thread's image requests that wait for, or were given, a purpose by the requester, in its `image_requests`
 * table (see `migrateThreadSchema`).
 *
 * Every method runs synchronously, so of two picks arriving together only the first takes the request. Build one
 * over the thread Agent's storage; tests over node:sqlite.
 */
export class ImageRequestStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement on a database migrated by `migrateThreadSchema`; see {@link SqlRun}.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Records a request awaiting its purpose.
	 *
	 * @throws {RangeError} If the description is blank.
	 */
	create(input: {
		use: ImageUse;
		description: string;
		aspect: ImageAspect | null;
		requestedBy: ChatUser;
	}): ImageRequestRecord {
		const description = input.description.trim();
		if (description === "") {
			throw new RangeError("the description of the image is empty");
		}
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO image_requests (image_use, description, aspect, status, requested_by_platform, requested_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, 'awaiting_purpose', ?, ?, ?, ?)
			RETURNING *`,
			input.use,
			description,
			input.aspect,
			input.requestedBy.platform,
			input.requestedBy.userId,
			now,
			now,
		);
		return toRecord(row);
	}

	find(id: number): ImageRequestRecord | null {
		const [row] = this.#run("SELECT * FROM image_requests WHERE id = ?", id);
		return row === undefined ? null : toRecord(row);
	}

	/** Remembers the message of the request's card, so that it is redrawn as the request moves on. */
	rememberCard(id: number, messageId: string): void {
		this.#run(
			"UPDATE image_requests SET card_message_id = ?, updated_at = ? WHERE id = ?",
			messageId,
			this.#now(),
			id,
		);
	}

	/**
	 * Takes `purpose` as the purpose of request `id` and moves it to `drawing`, when `user` asked for it, it still
	 * awaits a purpose, and `purpose` is one of its use's.
	 *
	 * @param aspect The shape picked with it, `null` for the purpose's own; left out, the request keeps its shape.
	 * @returns The request now drawing, or the reason to tell the presser alone.
	 */
	choose(
		id: number,
		purpose: string,
		user: ChatUser,
		aspect?: ImageAspect | null,
	): ChoosePurposeOutcome {
		const request = this.find(id);
		const refusal = purposeRefusal(request, user);
		if (refusal !== null || request === null) {
			return { kind: "rejected", reason: refusal ?? NOT_FOUND };
		}
		if (findPurpose(request.use, purpose) === null) {
			return { kind: "rejected", reason: "この用途にはない目的です" };
		}
		const [row] = this.#run(
			`UPDATE image_requests SET purpose = ?, aspect = ?, status = 'drawing', updated_at = ?
			WHERE id = ? AND status = 'awaiting_purpose'
			RETURNING *`,
			purpose,
			aspect === undefined ? request.aspect : aspect,
			this.#now(),
			id,
		);
		if (row === undefined) {
			return { kind: "rejected", reason: ALREADY_CHOSEN };
		}
		return { kind: "chosen", request: toRecord(row) };
	}

	/**
	 * Moves request `id` back to `drawing` with the purpose it has, when `user` asked for it and its drawing failed,
	 * or started {@link DRAWING_STALLED_MS} ago or earlier and never ended.
	 *
	 * @returns The request now drawing, or the reason to tell the presser alone.
	 */
	retry(id: number, user: ChatUser): ChoosePurposeOutcome {
		const request = this.find(id);
		if (request === null) {
			return { kind: "rejected", reason: NOT_FOUND };
		}
		if (!isRequester(request, user)) {
			return {
				kind: "rejected",
				reason: "描き直せるのは画像を頼んだ人だけです",
			};
		}
		const now = this.#now();
		const [row] = this.#run(
			`UPDATE image_requests SET status = 'drawing', updated_at = ?
			WHERE id = ? AND (status = 'failed' OR (status = 'drawing' AND updated_at <= ?))
			RETURNING *`,
			now,
			id,
			now - DRAWING_STALLED_MS,
		);
		if (row !== undefined) {
			return { kind: "chosen", request: toRecord(row) };
		}
		return {
			kind: "rejected",
			reason:
				request.status === "drawing"
					? "まだ描いています。10分たっても終わらなければ描き直せます"
					: "この画像は描き直せません",
		};
	}

	/** Records how drawing request `id` ended. */
	settle(id: number, status: "drawn" | "failed"): ImageRequestRecord | null {
		const [row] = this.#run(
			`UPDATE image_requests SET status = ?, updated_at = ?
			WHERE id = ? AND status = 'drawing'
			RETURNING *`,
			status,
			this.#now(),
			id,
		);
		return row === undefined ? null : toRecord(row);
	}
}

const NOT_FOUND = "この画像の依頼は見つかりません";
const ALREADY_CHOSEN = "この画像はもう目的が選ばれています";

/**
 * Returns why `user` may not pick the purpose of `request` (none such, someone else's, or already picked), or
 * `null` when they may. Checked before the modal opens, and again when the pick arrives.
 */
export function purposeRefusal(
	request: ImageRequestRecord | null,
	user: ChatUser,
): string | null {
	if (request === null) {
		return NOT_FOUND;
	}
	if (!isRequester(request, user)) {
		return "目的を選べるのは画像を頼んだ人だけです";
	}
	return request.status === "awaiting_purpose" ? null : ALREADY_CHOSEN;
}

function isRequester(request: ImageRequestRecord, user: ChatUser): boolean {
	return (
		request.requestedBy.platform === user.platform &&
		request.requestedBy.userId === user.userId
	);
}

function toRecord(row: Row | undefined): ImageRequestRecord {
	if (row === undefined) {
		throw new Error("image_requests returned no row");
	}
	const use = String(row.image_use);
	if (!isImageUse(use)) {
		throw new Error(`image_requests has an unknown use: ${use}`);
	}
	return {
		id: Number(row.id),
		use,
		description: String(row.description),
		aspect: row.aspect === null ? null : (String(row.aspect) as ImageAspect),
		purpose: row.purpose === null ? null : String(row.purpose),
		status: String(row.status) as ImageRequestStatus,
		requestedBy: {
			platform: String(row.requested_by_platform) as Platform,
			userId: String(row.requested_by_user_id),
		},
		cardMessageId:
			row.card_message_id === null ? null : String(row.card_message_id),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}
