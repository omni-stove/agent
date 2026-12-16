import type { ChatChannel } from "../channels/resolver";
import type { ChatUser, Env } from "../types";
import {
	findPurpose,
	IMAGE_ASPECTS,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "./purposes";

/** What a channel draws with again and again; what is `null` is left to each request. */
export interface ImageTemplate {
	/** Unique in the channel, regardless of ASCII case. */
	name: string;
	use: ImageUse | null;
	/** A purpose of `use`. */
	purpose: string | null;
	/** What every image drawn with it has in common, such as the art style, in the language it was saved in. */
	description: string | null;
	aspect: ImageAspect | null;
}

/** The image templates of one channel. Get the Worker's with {@link imageTemplatesFor}. */
export interface ImageTemplateStore {
	/** Returns every template, by name. */
	list(): Promise<ImageTemplate[]>;
	/** @param name As a user typed it; compared as {@link normalizeTemplateName} writes it. */
	find(name: string): Promise<ImageTemplate | null>;
	/** Adds a template. @returns `false`, with nothing changed, when the channel has one of that name. */
	create(template: ImageTemplate, user: ChatUser): Promise<boolean>;
	/** Replaces the contents of the template of that name. @returns `false` when the channel has none. */
	update(template: ImageTemplate, user: ChatUser): Promise<boolean>;
	/** Deletes a template. @returns What it was, or `null` when the channel has none of that name. */
	delete(name: string): Promise<ImageTemplate | null>;
}

/**
 * Returns a template's name as it is stored and compared: without spaces around it, with runs of spaces as one, and
 * with full-width letters and digits as half-width ones.
 */
export function normalizeTemplateName(name: string): string {
	return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

interface TemplateRow {
	name: string;
	image_use: string | null;
	purpose: string | null;
	description: string | null;
	aspect: string | null;
}

const COLUMNS = "name, image_use, purpose, description, aspect";

/** {@link ImageTemplateStore} over D1's `image_templates` (migrations/0026_image_templates.sql). */
export class D1ImageTemplateStore implements ImageTemplateStore {
	readonly #db: D1Database;
	readonly #channel: ChatChannel;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(
		db: D1Database,
		channel: ChatChannel,
		now: () => number = Date.now,
	) {
		this.#db = db;
		this.#channel = channel;
		this.#now = now;
	}

	async list(): Promise<ImageTemplate[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM image_templates WHERE platform = ? AND channel_id = ? ORDER BY name`,
			)
			.bind(this.#channel.platform, this.#channel.channelId)
			.all<TemplateRow>();
		return results.map(toTemplate);
	}

	async find(name: string): Promise<ImageTemplate | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM image_templates WHERE platform = ? AND channel_id = ? AND name = ?`,
			)
			.bind(
				this.#channel.platform,
				this.#channel.channelId,
				normalizeTemplateName(name),
			)
			.first<TemplateRow>();
		return row === null ? null : toTemplate(row);
	}

	async create(template: ImageTemplate, user: ChatUser): Promise<boolean> {
		const { meta } = await this.#db
			.prepare(
				`INSERT INTO image_templates (platform, channel_id, name, image_use, purpose, description, aspect, updated_by, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (platform, channel_id, name) DO NOTHING`,
			)
			.bind(
				this.#channel.platform,
				this.#channel.channelId,
				normalizeTemplateName(template.name),
				template.use,
				template.purpose,
				template.description,
				template.aspect,
				user.userId,
				this.#now(),
			)
			.run();
		return meta.changes > 0;
	}

	async update(template: ImageTemplate, user: ChatUser): Promise<boolean> {
		const { meta } = await this.#db
			.prepare(
				`UPDATE image_templates SET image_use = ?, purpose = ?, description = ?, aspect = ?, updated_by = ?, updated_at = ?
				WHERE platform = ? AND channel_id = ? AND name = ?`,
			)
			.bind(
				template.use,
				template.purpose,
				template.description,
				template.aspect,
				user.userId,
				this.#now(),
				this.#channel.platform,
				this.#channel.channelId,
				normalizeTemplateName(template.name),
			)
			.run();
		return meta.changes > 0;
	}

	async delete(name: string): Promise<ImageTemplate | null> {
		const row = await this.#db
			.prepare(
				`DELETE FROM image_templates WHERE platform = ? AND channel_id = ? AND name = ? RETURNING ${COLUMNS}`,
			)
			.bind(
				this.#channel.platform,
				this.#channel.channelId,
				normalizeTemplateName(name),
			)
			.first<TemplateRow>();
		return row === null ? null : toTemplate(row);
	}
}

/** Returns the {@link ImageTemplateStore} of `channel` over the Worker's D1. */
export function imageTemplatesFor(
	env: Pick<Env, "DB">,
	channel: ChatChannel,
	now?: () => number,
): ImageTemplateStore {
	return new D1ImageTemplateStore(env.DB, channel, now);
}

function toTemplate(row: TemplateRow): ImageTemplate {
	// A use, purpose or shape removed since the template was saved is left open rather than failing every drawing.
	const use =
		row.image_use !== null && isImageUse(row.image_use) ? row.image_use : null;
	return {
		name: row.name,
		use,
		purpose:
			use !== null && findPurpose(use, row.purpose) !== null
				? row.purpose
				: null,
		description: row.description,
		aspect: IMAGE_ASPECTS.find((aspect) => aspect === row.aspect) ?? null,
	};
}
