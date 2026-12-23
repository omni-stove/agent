import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { Locale, LocaleSource } from "../i18n/locale";
import type { ChatUser, Platform, ThreadFile } from "../types";
import { imageWords } from "./messages";
import {
	type ImageReference,
	REFERENCE_ROLES,
	type ReferenceRole,
} from "./references";
import type { ImageTemplate } from "./templates";
import { type ImageAspect, type ImageUse, isImageUse } from "./uses";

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
	/** The shape asked for, or picked in the form; `null` for the template's or the use's own. */
	aspect: ImageAspect | null;
	/**
	 * The name of the image template to draw with; `null` for none. While the details are awaited, the form starts with
	 * it picked and the other fields hold only what the thread said.
	 */
	template: string | null;
	/**
	 * The description of {@link template} as it was when the details were completed, so that a redraw does not follow a
	 * change made since; `null` until then, and for a template without one.
	 */
	templateDescription: string | null;
	/** The prompt the requester kept in the form to draw with; `null` when it is written while drawing. */
	prompt: string | null;
	/** The details whose prompt the requester is shown before approving it; `null` for none. */
	draft: ImageDraft | null;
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
 * The details a requester filled in when they had the prompt written in the form, kept apart from the request's own
 * until they submit it, so that its form, opened again, still offers every use and template.
 */
export interface ImageDraft {
	/** Tells it from the request's earlier drafts, whose prompt may still be being written. */
	id: number;
	use: ImageUse;
	description: string;
	aspect: ImageAspect | null;
	template: string;
	templateDescription: string | null;
	references: ImageReference[];
	/** The prompt written from them; `null` while it is being written. */
	prompt: string | null;
}

/**
 * How long after it started a drawing counts as stalled, so that {@link ImageRequestStore.retry} takes it up again.
 */
// Longer than any generator waits (ModelsLab's queue, about 3 minutes), so that a drawing still running is not doubled.
export const DRAWING_STALLED_MS = 10 * 60_000;

/**
 * What {@link ImageRequestStore.choose} or {@link ImageRequestStore.retry} did: the request now drawing, the draft whose
 * prompt is to be written into the form, or why the press was not taken.
 */
export type ImageRequestOutcome =
	| { kind: "chosen"; request: ImageRequestRecord }
	| { kind: "drafted"; draft: ImageDraft }
	| {
			kind: "rejected";
			reason: string;
			/** Set when the reference images or the template are why. */
			field?: "references" | "template";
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
	/** The images to pick references from. */
	images: FormImage[];
	/** Whether a model set up takes reference images. */
	acceptsReferences: boolean;
	/** The workspace's image templates to pick from. */
	templates: ImageTemplate[];
	/** The name of the one that is the channel's default. */
	defaultTemplate: string | null;
}

/** What the requester filled in on a request's card or form, for {@link ImageRequestStore.choose}. */
export interface ImageDetails {
	/** The name of the image template picked; `null` or left out for none. */
	template?: string | null;
	description?: string;
	aspect?: ImageAspect | null;
	/** The references picked of the form's images, instead of the request's; left out, they stay. */
	references?: readonly ImageReference[];
	/** Files added in the form, used after the others. */
	uploads?: { files: readonly ThreadFile[]; role: ReferenceRole };
	/**
	 * Whether to keep the details as the request's draft, for the prompt to be written from them and shown in the form,
	 * rather than draw; only with a template that has a description.
	 */
	draft?: boolean;
	/** The prompt to draw with as it is, as the requester kept or changed it in the form; left out or blank to write one. */
	prompt?: string;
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
		description: string | null;
		aspect: ImageAspect | null;
		template?: string | null;
		references?: readonly ImageReference[];
		offeredImages?: readonly number[];
		requestedBy: ChatUser;
	}): ImageRequestRecord {
		const description = input.description?.trim() || null;
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO image_requests (image_use, description, aspect, template, image_references, offered_images, status, requested_by_platform, requested_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'awaiting_details', ?, ?, ?, ?)
			RETURNING *`,
			input.use,
			description,
			input.aspect,
			input.template ?? null,
			JSON.stringify(input.references ?? []),
			JSON.stringify(input.offeredImages ?? []),
			input.requestedBy.platform,
			input.requestedBy.userId,
			now,
			now,
		);
		return toRecord(row);
	}

	/**
	 * Records a request that `generate_image` drew at once, with the prompt it drew from, so that its image can be
	 * drawn again from that prompt ({@link retry}).
	 */
	recordDrawn(input: {
		use: ImageUse;
		description: string;
		aspect: ImageAspect | null;
		template: string | null;
		references: readonly ImageReference[];
		prompt: string;
		requestedBy: ChatUser;
	}): ImageRequestRecord {
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO image_requests (image_use, description, aspect, template, image_references, prompt, status, requested_by_platform, requested_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'drawn', ?, ?, ?, ?)
			RETURNING *`,
			input.use,
			input.description,
			input.aspect,
			input.template,
			JSON.stringify(input.references),
			input.prompt,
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
	 * it still awaits its details, and the requester said what to draw: a template alone does not. With `details.draft` and a template with a description it keeps them as the request's
	 * draft instead, whose prompt {@link writeDraft} keeps, and the request goes on waiting.
	 *
	 * @param details `description`, `aspect` (`null` for the template's own)
	 *   and `references` replace the request's; left out, they stay. `uploads` is not read: the thread records the files
	 *   and gives them in `references`.
	 * @param drawn `use` is what to draw it for, and `template` the one `details.template` names: its description is kept to draw with, and its shape is
	 *   taken when they picked none.
	 * @returns The request now drawing or its draft, or the reason to tell the presser alone.
	 */
	choose(
		id: number,
		details: ImageDetails,
		user: ChatUser,
		{ use, template }: { use: ImageUse; template: ImageTemplate | null },
	): ImageRequestOutcome {
		const locale = this.#locale();
		const { refusals } = imageWords(locale);
		const request = this.find(id);
		const refusal = detailsRefusal(request, user, locale);
		if (refusal !== null || request === null) {
			return { kind: "rejected", reason: refusal ?? refusals.notFound };
		}
		const description = (details.description ?? request.description)?.trim();
		if (!description) {
			return { kind: "rejected", reason: refusals.noDescription };
		}
		const picked =
			details.aspect === undefined ? request.aspect : details.aspect;
		const aspect = picked ?? template?.aspect ?? null;
		const references = [...(details.references ?? request.references)];
		if (details.draft === true && template !== null && template.description) {
			const draft: ImageDraft = {
				id: (request.draft?.id ?? 0) + 1,
				use,
				description,
				aspect,
				template: template.name,
				templateDescription: template.description,
				references,
				prompt: null,
			};
			const used = references.map(({ image }) => image);
			this.#run(
				`UPDATE image_requests SET description = ?, aspect = ?, template = ?, image_references = ?, offered_images = ?, draft = ?, updated_at = ?
				WHERE id = ? AND status = 'awaiting_details'`,
				description,
				picked,
				template.name,
				JSON.stringify(references),
				JSON.stringify(
					[
						...request.references.map(({ image }) => image),
						...request.offeredImages,
					].filter((image) => !used.includes(image)),
				),
				JSON.stringify(draft),
				this.#now(),
				id,
			);
			return { kind: "drafted", draft };
		}
		const [row] = this.#run(
			`UPDATE image_requests SET image_use = ?, description = ?, aspect = ?, template = ?, template_description = ?, image_references = ?, prompt = ?, draft = NULL, status = 'drawing', updated_at = ?
			WHERE id = ? AND status = 'awaiting_details'
			RETURNING *`,
			use,
			description,
			aspect,
			template?.name ?? null,
			template?.description ?? null,
			JSON.stringify(references),
			details.prompt?.trim() || null,
			this.#now(),
			id,
		);
		if (row === undefined) {
			return { kind: "rejected", reason: refusals.alreadyChosen };
		}
		return { kind: "chosen", request: toRecord(row) };
	}

	/** Keeps `prompt` as the one written from draft `draftId` of request `id`, unless a later draft replaced it. */
	writeDraft(id: number, draftId: number, prompt: string): void {
		this.#run(
			`UPDATE image_requests SET draft = json_set(draft, '$.prompt', ?), updated_at = ?
			WHERE id = ? AND status = 'awaiting_details' AND json_extract(draft, '$.id') = ?`,
			prompt,
			this.#now(),
			id,
			draftId,
		);
	}

	/**
	 * Moves request `id` back to `drawing` with the details it has, when `user` asked for it and its drawing failed,
	 * or started {@link DRAWING_STALLED_MS} ago or earlier and never ended, or it was drawn from a kept prompt and its
	 * card still offers drawing it again ({@link closeRedraws} has not taken the card).
	 *
	 * @returns The request now drawing, or the reason to tell the presser alone.
	 */
	retry(id: number, user: ChatUser): ImageRequestOutcome {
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
			WHERE id = ? AND (status = 'failed' OR (status = 'drawing' AND updated_at <= ?)
				OR (status = 'drawn' AND prompt IS NOT NULL AND card_message_id IS NOT NULL))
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

	/**
	 * Records how drawing request `id` ended.
	 *
	 * @param prompt The prompt it was drawn from, kept so that drawing it again draws the same; `null` keeps the one it has.
	 */
	settle(
		id: number,
		status: "drawn" | "failed",
		prompt: string | null = null,
	): ImageRequestRecord | null {
		const [row] = this.#run(
			`UPDATE image_requests SET status = ?, prompt = COALESCE(?, prompt), updated_at = ?
			WHERE id = ? AND status = 'drawing'
			RETURNING *`,
			status,
			prompt,
			this.#now(),
			id,
		);
		return row === undefined ? null : toRecord(row);
	}

	/**
	 * Takes the cards that offer drawing a drawn image again, once the thread has moved on past them, and forgets them,
	 * so that {@link retry} no longer takes a press on them.
	 *
	 * @returns The requests as they were, with the card to take down in `cardMessageId`.
	 */
	closeRedraws(): ImageRequestRecord[] {
		const rows = this.#run(
			"SELECT * FROM image_requests WHERE status = 'drawn' AND card_message_id IS NOT NULL",
		);
		if (rows.length > 0) {
			this.#run(
				"UPDATE image_requests SET card_message_id = NULL, updated_at = ? WHERE status = 'drawn' AND card_message_id IS NOT NULL",
				this.#now(),
			);
		}
		return rows.map(toRecord);
	}
}

/**
 * Returns why `user` may not fill in the details of `request` (none such, someone else's, or already complete), or
 * `null` when they may. Checked before the modal opens, and again when the pick arrives.
 *
 * @param locale The thread's language, which the reason is in.
 */
export function detailsRefusal(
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
		template: row.template === null ? null : String(row.template),
		templateDescription:
			row.template_description === null
				? null
				: String(row.template_description),
		prompt: row.prompt === null ? null : String(row.prompt),
		draft:
			row.draft === null ? null : (JSON.parse(String(row.draft)) as ImageDraft),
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
