import { parseLocale } from "../i18n/locale";
import { parseItems, serializeItems } from "./items";
import { parseTrigger, serializeTrigger } from "./triggers";
import type { NewChecklistTemplate } from "./types";

/** What a template is to be, as a draft keeps it: all of it but the platform and the admin who registers it. */
export type ChecklistTemplateContent = Omit<
	NewChecklistTemplate,
	"platform" | "createdBy"
>;

/**
 * `pending`: waits for the confirmation card's button. `applying`: a button was pressed and is being applied. `applied`: the template was registered or changed.
 * `discarded`: an admin pressed やめる. `failed`: it could no longer be applied, for `failure`.
 */
export type ChecklistDraftStatus =
	| "pending"
	| "applying"
	| "applied"
	| "discarded"
	| "failed";

/**
 * A template, or a change of one, an admin asked for, which takes effect only once an admin presses its confirmation
 * card's button (migrations/0042_checklist_drafts.sql).
 */
export interface ChecklistDraft {
	id: number;
	platform: "slack";
	/** The template it changes, with its `updatedAt` when the change was drafted; `null` for a new one. */
	base: { templateId: number; updatedAt: number } | null;
	content: ChecklistTemplateContent;
	requestedBy: string;
	/** The Chat SDK thread its card is posted in. */
	threadId: string;
	status: ChecklistDraftStatus;
	settledBy: string | null;
	/** The template it registered or changed, once `applied`. */
	resultTemplateId: number | null;
	failure: string | null;
	createdAt: number;
	updatedAt: number;
}

/** The checklists' drafts awaiting confirmation, kept in D1. */
export interface ChecklistDraftStore {
	/** Records a pending draft. */
	create(input: {
		base: ChecklistDraft["base"];
		content: ChecklistTemplateContent;
		requestedBy: string;
		threadId: string;
	}): Promise<ChecklistDraft>;
	/** Returns the draft `id`, or `null`. */
	find(id: number): Promise<ChecklistDraft | null>;
	/**
	 * Takes the pending draft `id` for `by` to apply, so that of several presses of its buttons only one applies it.
	 *
	 * @returns The draft as it now is, or `null` when it is not recorded or not pending.
	 */
	claim(input: { id: number; by: string }): Promise<ChecklistDraft | null>;
	/** Gives the draft `id` that is being applied back to `pending`, so that its button can be pressed again. */
	release(id: number): Promise<void>;
	/**
	 * Ends the pending draft `id`, or the one being applied, as `status`, by `by`, in the statement that checks it is so;
	 * a discard ends only a pending one.
	 *
	 * @returns The draft as it now is, or `null` when it is not recorded or not in such a state.
	 */
	settle(input: {
		id: number;
		by: string;
		status: "applied" | "discarded" | "failed";
		resultTemplateId?: number;
		failure?: string;
	}): Promise<ChecklistDraft | null>;
}

interface DraftRow {
	id: number;
	platform: string;
	template_id: number | null;
	base_updated_at: number | null;
	content: string;
	requested_by: string;
	thread_id: string;
	status: ChecklistDraftStatus;
	settled_by: string | null;
	result_template_id: number | null;
	failure: string | null;
	created_at: number;
	updated_at: number;
}

const DRAFT_COLUMNS =
	"id, platform, template_id, base_updated_at, content, requested_by, thread_id, status, settled_by, result_template_id, failure, created_at, updated_at";

/** {@link ChecklistDraftStore} over D1 (migrations/0042_checklist_drafts.sql). */
export class D1ChecklistDraftStore implements ChecklistDraftStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async create(input: {
		base: ChecklistDraft["base"];
		content: ChecklistTemplateContent;
		requestedBy: string;
		threadId: string;
	}): Promise<ChecklistDraft> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO checklist_template_drafts (platform, template_id, base_updated_at, content, requested_by,
					thread_id, status, created_at, updated_at)
				VALUES ('slack', ?, ?, ?, ?, ?, 'pending', ?, ?)
				RETURNING ${DRAFT_COLUMNS}`,
			)
			.bind(
				input.base?.templateId ?? null,
				input.base?.updatedAt ?? null,
				serializeContent(input.content),
				input.requestedBy,
				input.threadId,
				now,
				now,
			)
			.first<DraftRow>();
		if (row === null) {
			throw new Error("the checklist draft was not recorded");
		}
		return draftOf(row);
	}

	async find(id: number): Promise<ChecklistDraft | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${DRAFT_COLUMNS} FROM checklist_template_drafts WHERE id = ?`,
			)
			.bind(id)
			.first<DraftRow>();
		return row === null ? null : draftOf(row);
	}

	async claim(input: {
		id: number;
		by: string;
	}): Promise<ChecklistDraft | null> {
		const row = await this.#db
			.prepare(
				`UPDATE checklist_template_drafts SET status = 'applying', settled_by = ?, updated_at = ?
				WHERE id = ? AND status = 'pending'
				RETURNING ${DRAFT_COLUMNS}`,
			)
			.bind(input.by, this.#now(), input.id)
			.first<DraftRow>();
		return row === null ? null : draftOf(row);
	}

	async release(id: number): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE checklist_template_drafts SET status = 'pending', settled_by = NULL, updated_at = ?
				WHERE id = ? AND status = 'applying'`,
			)
			.bind(this.#now(), id)
			.run();
	}

	async settle(input: {
		id: number;
		by: string;
		status: "applied" | "discarded" | "failed";
		resultTemplateId?: number;
		failure?: string;
	}): Promise<ChecklistDraft | null> {
		const row = await this.#db
			.prepare(
				`UPDATE checklist_template_drafts SET status = ?, settled_by = ?, result_template_id = ?, failure = ?,
					updated_at = ?
				WHERE id = ? AND (status = 'pending' OR (status = 'applying' AND ? <> 'discarded'))
				RETURNING ${DRAFT_COLUMNS}`,
			)
			.bind(
				input.status,
				input.by,
				input.status === "applied" ? (input.resultTemplateId ?? null) : null,
				input.status === "failed" ? (input.failure ?? "") : null,
				this.#now(),
				input.id,
				input.status,
			)
			.first<DraftRow>();
		return row === null ? null : draftOf(row);
	}
}

function serializeContent(content: ChecklistTemplateContent): string {
	return JSON.stringify({
		name: content.name.trim(),
		trigger: JSON.parse(serializeTrigger(content.trigger)),
		channelId: content.channelId.trim(),
		items: JSON.parse(serializeItems(content.items)),
		locale: content.locale,
		timeZone: content.timeZone,
	});
}

/**
 * Reads what a draft keeps.
 *
 * @throws If it is not a template this code knows.
 */
function parseContent(json: string, id: number): ChecklistTemplateContent {
	const value = JSON.parse(json) as Record<string, unknown>;
	const trigger = parseTrigger(JSON.stringify(value.trigger ?? null));
	const locale = parseLocale(String(value.locale));
	if (
		typeof value.name !== "string" ||
		typeof value.channelId !== "string" ||
		typeof value.timeZone !== "string" ||
		trigger === null ||
		locale === null
	) {
		throw new Error(`the checklist draft ${id} is not one this code knows`);
	}
	return {
		name: value.name,
		trigger,
		channelId: value.channelId,
		items: parseItems(JSON.stringify(value.items ?? null)),
		locale,
		timeZone: value.timeZone,
	};
}

function draftOf(row: DraftRow): ChecklistDraft {
	if (row.platform !== "slack") {
		throw new Error(
			`the checklist draft ${row.id} has an unknown platform: ${row.platform}`,
		);
	}
	return {
		id: row.id,
		platform: "slack",
		base:
			row.template_id === null || row.base_updated_at === null
				? null
				: { templateId: row.template_id, updatedAt: row.base_updated_at },
		content: parseContent(row.content, row.id),
		requestedBy: row.requested_by,
		threadId: row.thread_id,
		status: row.status,
		settledBy: row.settled_by,
		resultTemplateId: row.result_template_id,
		failure: row.failure,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
