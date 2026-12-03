import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { Locale, LocaleSource } from "../i18n/locale";
import type { ChatUser, Platform, ThreadFile } from "../types";
import { imageWords } from "./messages";
import {
	findTarget,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "./purposes";
import {
	type ImageReference,
	REFERENCE_ROLES,
	type ReferenceRole,
} from "./references";

/**
 * Where an image request of the thread stands, as its card shows it.
 *
 * - `awaiting_details`: the thread did not say all that drawing needs; the card asks the requester for it.
 * - `drawing`: the details are complete and the image is being drawn.
 * - `drawn`: the image was posted.
 * - `failed`: the service refused or failed.
 */
export type ImageRequestStatus =
	| "awaiting_details"
	| "drawing"
	| "drawn"
	| "failed";

/** An image request of the thread, as stored in its `image_requests` table. */
export interface ImageRequestRecord {
	id: number;
	/** `null` while unknown. */
	use: ImageUse | null;
	/** What to draw, in the requester's language; `null` while unknown. */
	description: string | null;
	/** The shape asked for, or picked in the form; `null` for the purpose's own. */
	aspect: ImageAspect | null;
	/** The purpose said or picked; `null` while unknown, and for a use without purposes. */
	purpose: string | null;
	references: ImageReference[];
	/** The images of the request's posts that are not {@link references}, which its form offers too. */
	offeredImages: number[];
	status: ImageRequestStatus;
	/** Who asked; the only one who may fill in the details. */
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
	| {
			kind: "rejected";
			reason: string;
			/** Set when the reference images are why. */
			field?: "references";
	  };

/** An image that the form of a request lists, with its role, or `null` while it is not used. */
export interface FormImage {
	id: number;
	name: string;
	/** What was drawn; `null` for one a user posted. */
	caption: string | null;
	role: ReferenceRole | null;
}

/** A request and what its form offers. */
export interface ImageForm {
	request: ImageRequestRecord;
	/** The request's own use, or every use that can be drawn while it has none. */
	uses: ImageUse[];
	/** The images to pick references from. */
	images: FormImage[];
	/** Whether a model of {@link uses} takes reference images. */
	acceptsReferences: boolean;
}

/** What the requester filled in on a request's card or form, for {@link ImageRequestStore.choose}. */
export interface ImageDetails {
	choice: string;
	description?: string;
	aspect?: ImageAspect | null;
	/** The references picked of the form's images, instead of the request's; left out, they stay. */
	references?: readonly ImageReference[];
	/** Files added in the form, used after the others. */
	uploads?: { files: readonly ThreadFile[]; role: ReferenceRole };
}

type Row = Record<string, SqlValue>;

/**
 * The thread's image requests that wait for, or were given, their details by the requester, in its `image_requests`
 * table (see `migrateThreadSchema`).
 *
 * Every method runs synchronously, so of two picks arriving together only the first takes the request. Build one
 * over the thread Agent's storage; tests over node:sqlite.
 */
export class ImageRequestStore {
	readonly #run: SqlRun;
	readonly #now: () => number;
	readonly #locale: LocaleSource;

	/**
	 * @param run Executes one statement on a database migrated by `migrateThreadSchema`; see {@link SqlRun}.
	 * @param now Unix epoch milliseconds; `undefined` for `Date.now`.
	 * @param locale The thread's language, which the reasons it returns are in.
	 */
	constructor(
		run: SqlRun,
		now: (() => number) | undefined,
		locale: LocaleSource,
	) {
		this.#run = run;
		this.#now = now ?? Date.now;
		this.#locale = locale;
	}

	/**
	 * Records a request awaiting its details; what is `null` is for the requester to fill in. A blank description
	 * counts as `null`.
	 */
	create(input: {
		use: ImageUse | null;
		purpose: string | null;
		description: string | null;
		aspect: ImageAspect | null;
		references?: readonly ImageReference[];
		offeredImages?: readonly number[];
		requestedBy: ChatUser;
	}): ImageRequestRecord {
		const description = input.description?.trim() || null;
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO image_requests (image_use, purpose, description, aspect, image_references, offered_images, status, requested_by_platform, requested_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'awaiting_details', ?, ?, ?, ?)
			RETURNING *`,
			input.use,
			input.purpose,
			description,
			input.aspect,
			JSON.stringify(input.references ?? []),
			JSON.stringify(input.offeredImages ?? []),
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
	 * Completes request `id` with what the requester filled in and moves it to `drawing`, when `user` asked for it,
	 * it still awaits its details, `choice` is one of its use's (of any use, while its use is unknown), and it has a
	 * description.
	 *
	 * @param details `choice` is a value of `targetsOf`. `description`, `aspect` (`null` for the purpose's own)
	 *   and `references` replace the request's; left out, they stay. `uploads` is not read: the thread records the files
	 *   and gives them in `references`.
	 * @returns The request now drawing, or the reason to tell the presser alone.
	 */
	choose(
		id: number,
		details: ImageDetails,
		user: ChatUser,
	): ChoosePurposeOutcome {
		const locale = this.#locale();
		const { refusals } = imageWords(locale);
		const request = this.find(id);
		const refusal = purposeRefusal(request, user, locale);
		if (refusal !== null || request === null) {
			return { kind: "rejected", reason: refusal ?? refusals.notFound };
		}
		const target = findTarget(details.choice);
		if (
			target === null ||
			(request.use !== null && request.use !== target.use)
		) {
			return { kind: "rejected", reason: refusals.purposeOfOtherUse };
		}
		const description = (details.description ?? request.description)?.trim();
		if (!description) {
			return { kind: "rejected", reason: refusals.noDescription };
		}
		const [row] = this.#run(
			`UPDATE image_requests SET image_use = ?, purpose = ?, description = ?, aspect = ?, image_references = ?, status = 'drawing', updated_at = ?
			WHERE id = ? AND status = 'awaiting_details'
			RETURNING *`,
			target.use,
			target.purpose,
			description,
			details.aspect === undefined ? request.aspect : details.aspect,
			JSON.stringify(details.references ?? request.references),
			this.#now(),
			id,
		);
		if (row === undefined) {
			return { kind: "rejected", reason: refusals.alreadyChosen };
		}
		return { kind: "chosen", request: toRecord(row) };
	}

	/**
	 * Moves request `id` back to `drawing` with the details it has, when `user` asked for it and its drawing failed,
	 * or started {@link DRAWING_STALLED_MS} ago or earlier and never ended.
	 *
	 * @returns The request now drawing, or the reason to tell the presser alone.
	 */
	retry(id: number, user: ChatUser): ChoosePurposeOutcome {
		const { refusals } = imageWords(this.#locale());
		const request = this.find(id);
		if (request === null) {
			return { kind: "rejected", reason: refusals.notFound };
		}
		if (!isRequester(request, user)) {
			return { kind: "rejected", reason: refusals.notRequesterRedraw };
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
					? refusals.stillDrawing(DRAWING_STALLED_MS / 60_000)
					: refusals.cannotRedraw,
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

/**
 * Returns why `user` may not fill in the details of `request` (none such, someone else's, or already complete), or
 * `null` when they may. Checked before the modal opens, and again when the pick arrives.
 *
 * @param locale The thread's language, which the reason is in.
 */
export function purposeRefusal(
	request: ImageRequestRecord | null,
	user: ChatUser,
	locale: Locale,
): string | null {
	const { refusals } = imageWords(locale);
	if (request === null) {
		return refusals.notFound;
	}
	if (!isRequester(request, user)) {
		return refusals.notRequester;
	}
	return request.status === "awaiting_details" ? null : refusals.alreadyChosen;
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
	const use = row.image_use === null ? null : String(row.image_use);
	if (use !== null && !isImageUse(use)) {
		throw new Error(`image_requests has an unknown use: ${use}`);
	}
	const stored = JSON.parse(String(row.image_references)) as ImageReference[];
	// Requests recorded before the role `style` was removed may still hold it.
	const references = stored.filter(({ role }) =>
		REFERENCE_ROLES.includes(role),
	);
	const dropped = stored.filter((reference) => !references.includes(reference));
	return {
		id: Number(row.id),
		use,
		description: row.description === null ? null : String(row.description),
		aspect: row.aspect === null ? null : (String(row.aspect) as ImageAspect),
		purpose: row.purpose === null ? null : String(row.purpose),
		references,
		offeredImages: [
			...dropped.map(({ image }) => image),
			...(JSON.parse(String(row.offered_images)) as number[]),
		],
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
