import type { ChatChannel } from "../channels/resolver";
import type { ChatUser, Env } from "../types";
import {
	IMAGE_ASPECTS,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "./uses";

/** What a workspace draws with again and again; what is `null` is left to each request. */
export interface ImageTemplate {
	/** Unique in the workspace, regardless of ASCII case. */
	name: string;
	/** Which model draws it. */
	use: ImageUse | null;
	/**
	 * What every image drawn with it has in common, such as the art style, in the language it was saved in. Parts in
	 * [brackets] are blanks, filled for each image to fit what it shows.
	 */
	description: string | null;
	aspect: ImageAspect | null;
}

/**
 * The image templates of one workspace, and which of them one of its channels draws with by default. Get the Worker's
 * with {@link imageTemplatesFor}.
 */
export interface ImageTemplateStore {
	/** Returns every template, by name. */
	list(): Promise<ImageTemplate[]>;
	/** @param name As a user typed it; compared as {@link normalizeTemplateName} writes it. */
	find(name: string): Promise<ImageTemplate | null>;
	/** Adds a template. @returns `false`, with nothing changed, when one of that name is saved. */
	create(template: ImageTemplate, user: ChatUser): Promise<boolean>;
	/** Replaces the contents of the template of that name. @returns `false` when none is saved. */
	update(template: ImageTemplate, user: ChatUser): Promise<boolean>;
	/**
	 * Deletes a template, also as the default of every channel.
	 *
	 * @returns What it was, or `null` when none of that name is saved.
	 */
	delete(name: string): Promise<ImageTemplate | null>;
	/** Returns the template the channel draws with when a request names none; `null` when it has no default. */
	findDefault(): Promise<ImageTemplate | null>;
	/** Makes the template of that name the channel's default. @returns `false` when the workspace has none. */
	setDefault(name: string, user: ChatUser): Promise<boolean>;
	/** Leaves the channel without a default. @returns `false` when it had none. */
	clearDefault(): Promise<boolean>;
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
	description: string | null;
	aspect: string | null;
}

const COLUMNS = "name, image_use, description, aspect";

/**
 * {@link ImageTemplateStore} over D1's `image_templates` and
 * `channel_image_template_defaults` (migrations/0027_workspace_image_templates.sql).
 */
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
				`SELECT ${COLUMNS} FROM image_templates WHERE platform = ? ORDER BY name`,
			)
			.bind(this.#channel.platform)
			.all<TemplateRow>();
		return results.map(toTemplate);
	}

	async find(name: string): Promise<ImageTemplate | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM image_templates WHERE platform = ? AND name = ?`,
			)
			.bind(this.#channel.platform, normalizeTemplateName(name))
			.first<TemplateRow>();
		return row === null ? null : toTemplate(row);
	}

	async create(template: ImageTemplate, user: ChatUser): Promise<boolean> {
		const { meta } = await this.#db
			.prepare(
				`INSERT INTO image_templates (platform, name, image_use, description, aspect, updated_by, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (platform, name) DO NOTHING`,
			)
			.bind(
				this.#channel.platform,
				normalizeTemplateName(template.name),
				template.use,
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
				`UPDATE image_templates SET image_use = ?, description = ?, aspect = ?, updated_by = ?, updated_at = ?
				WHERE platform = ? AND name = ?`,
			)
			.bind(
				template.use,
				template.description,
				template.aspect,
				user.userId,
				this.#now(),
				this.#channel.platform,
				normalizeTemplateName(template.name),
			)
			.run();
		return meta.changes > 0;
	}

	async delete(name: string): Promise<ImageTemplate | null> {
		const key = [this.#channel.platform, normalizeTemplateName(name)];
		const [deleted] = await this.#db.batch<TemplateRow>([
			this.#db
				.prepare(
					`DELETE FROM image_templates WHERE platform = ? AND name = ? RETURNING ${COLUMNS}`,
				)
				.bind(...key),
			this.#db
				.prepare(
					"DELETE FROM channel_image_template_defaults WHERE platform = ? AND template = ?",
				)
				.bind(...key),
		]);
		const row = deleted?.results[0];
		return row === undefined ? null : toTemplate(row);
	}

	async findDefault(): Promise<ImageTemplate | null> {
		const name = await this.#db
			.prepare(
				"SELECT template FROM channel_image_template_defaults WHERE platform = ? AND channel_id = ?",
			)
			.bind(this.#channel.platform, this.#channel.channelId)
			.first<string>("template");
		return name === null ? null : this.find(name);
	}

	async setDefault(name: string, user: ChatUser): Promise<boolean> {
		const template = await this.find(name);
		if (template === null) {
			return false;
		}
		await this.#db
			.prepare(
				`INSERT INTO channel_image_template_defaults (platform, channel_id, template, updated_by, updated_at)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT (platform, channel_id) DO UPDATE SET
					template = excluded.template, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
			)
			.bind(
				this.#channel.platform,
				this.#channel.channelId,
				template.name,
				user.userId,
				this.#now(),
			)
			.run();
		return true;
	}

	async clearDefault(): Promise<boolean> {
		const { meta } = await this.#db
			.prepare(
				"DELETE FROM channel_image_template_defaults WHERE platform = ? AND channel_id = ?",
			)
			.bind(this.#channel.platform, this.#channel.channelId)
			.run();
		return meta.changes > 0;
	}
}

/** Returns the {@link ImageTemplateStore} of `channel` and its workspace over the Worker's D1. */
export function imageTemplatesFor(
	env: Pick<Env, "DB">,
	channel: ChatChannel,
	now?: () => number,
): ImageTemplateStore {
	return new D1ImageTemplateStore(env.DB, channel, now);
}

function toTemplate(row: TemplateRow): ImageTemplate {
	// A use or shape removed since the template was saved is left open rather than failing every drawing.
	return {
		name: row.name,
		use:
			row.image_use !== null && isImageUse(row.image_use)
				? row.image_use
				: null,
		description: row.description,
		aspect: IMAGE_ASPECTS.find((aspect) => aspect === row.aspect) ?? null,
	};
}
