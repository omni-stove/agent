import { parsePlatform } from "../chat/platforms";
import { parseLocale } from "../i18n/locale";
import type { Platform } from "../types";
import {
	checkTemplate,
	parseCondition,
	parseItems,
	serializeCondition,
	serializeItems,
} from "./items";
import { parseTrigger, serializeTrigger } from "./triggers";
import type {
	ChecklistCondition,
	ChecklistPost,
	ChecklistRun,
	ChecklistRunItem,
	ChecklistRunStatus,
	ChecklistTemplate,
	ChecklistTemplateRevision,
	ChecklistTriggerKind,
	NewChecklistRunItem,
	NewChecklistTemplate,
} from "./types";

/**
 * The checklists' templates, the checklists started from them and their steps, kept in D1
 * (migrations/0041_checklists.sql).
 *
 * Every change checks, in the statement that makes it, the state it changes from, so that two processes at once never
 * start, complete, announce or remind of one thing twice.
 */
export interface ChecklistStore {
	/**
	 * Registers a template.
	 *
	 * @returns The template, or `null` when another on the platform has the same name (in any case).
	 * @throws If `input` does not fit (`checkTemplate`).
	 */
	createTemplate(
		input: NewChecklistTemplate,
	): Promise<ChecklistTemplate | null>;
	/**
	 * Changes the template `id`. The checklists already started from it keep the steps they copied. Setting the trigger
	 * moves `triggerSince` to now, even to the same trigger.
	 *
	 * With `ifUpdatedAt`, it changes the template only while its `updatedAt` is that, so that a change made over an
	 * older version does not overwrite a newer one.
	 *
	 * @returns The template as it now is, or `null` when it is not recorded, the new name is another's, or its
	 *   `updatedAt` is not `ifUpdatedAt`.
	 * @throws If the template after the change does not fit (`checkTemplate`).
	 */
	updateTemplate(input: {
		id: number;
		revision: ChecklistTemplateRevision;
		ifUpdatedAt?: number;
	}): Promise<ChecklistTemplate | null>;
	/** Returns the template `id`, or `null` when it is not recorded or was deleted. */
	findTemplate(id: number): Promise<ChecklistTemplate | null>;
	/**
	 * Returns the templates on `platform` that are not deleted, by name. One whose trigger or steps this code cannot
	 * read is logged and left out.
	 */
	listTemplates(platform: Platform): Promise<ChecklistTemplate[]>;
	/**
	 * Deletes the template `id`: it starts no more checklists and its name is free, while the checklists already
	 * started from it go on with the steps they copied.
	 *
	 * @returns The template as it was, or `null` when it is not recorded or was deleted already.
	 */
	deleteTemplate(id: number): Promise<ChecklistTemplate | null>;
	/**
	 * Returns the templates on `platform` whose trigger is of `kind`, the oldest first. One whose trigger or steps this
	 * code cannot read is logged and left out.
	 */
	templatesByTrigger(input: {
		platform: Platform;
		kind: ChecklistTriggerKind;
	}): Promise<ChecklistTemplate[]>;
	/**
	 * Starts a checklist from `template` for `occurrence`, copying the template's name, channel, language and zone and
	 * `items`, in one transaction.
	 *
	 * @returns The checklist, and whether this call started it: `false` when one was already started for `occurrence`,
	 *   which is returned as it is.
	 */
	start(input: {
		template: ChecklistTemplate;
		occurrence: string;
		subjectId: string | null;
		items: readonly NewChecklistRunItem[];
	}): Promise<{ run: ChecklistRun; started: boolean }>;
	/** Returns the checklist `id`, or `null`. */
	findRun(id: number): Promise<ChecklistRun | null>;
	/** Returns the steps of the checklist `runId` in order. */
	items(runId: number): Promise<ChecklistRunItem[]>;
	/** Returns up to `limit` active checklists on `platform`, the oldest first. */
	activeRuns(input: {
		platform: Platform;
		limit: number;
	}): Promise<ChecklistRun[]>;
	/**
	 * Completes the step `position` of the active checklist `runId`: by `by`, who has to be its assignee unless
	 * `admin` says they are an admin of the agent, or by its condition when `by` is `null`, which the step has to have.
	 *
	 * @returns The step as it now is, or `null` (nothing changed) when it is not recorded, done already, its checklist
	 *   is not active, or it is not one `by` may complete.
	 */
	completeItem(input: {
		runId: number;
		position: number;
		by: string | null;
		admin?: boolean;
	}): Promise<ChecklistRunItem | null>;
	/**
	 * Gives the step `position` of the active checklist `runId`, not done yet, to `assigneeId`, who is reminded of it
	 * afresh.
	 *
	 * @returns The step as it now is, or `null` (nothing changed) when it is not recorded, done already or its
	 *   checklist is not active.
	 */
	reassignItem(input: {
		runId: number;
		position: number;
		assigneeId: string;
	}): Promise<ChecklistRunItem | null>;
	/**
	 * Moves the checklist `id` from `active` to `completed` when every step is done.
	 *
	 * @returns The checklist as it now is, or `null` when it is not active or a step remains.
	 */
	finish(id: number): Promise<ChecklistRun | null>;
	/**
	 * Calls off the active checklist `id`, by `by`.
	 *
	 * @returns The checklist as it now is, or `null` when it is not recorded or not active.
	 */
	cancel(input: { id: number; by: string }): Promise<ChecklistRun | null>;
	/**
	 * Records, before it is posted, that the checklist `id`'s announcement is being posted now.
	 *
	 * @returns The time recorded, or `null` when a process began posting it before or the checklist was cancelled.
	 */
	markStartNotice(id: number): Promise<number | null>;
	/** Records the announcement of the checklist `id` once it is posted. */
	setStartPost(input: { id: number; post: ChecklistPost }): Promise<void>;
	/**
	 * Undoes {@link ChecklistStore.markStartNotice} recorded at `at`, as posting failed, so that the next sweep posts
	 * it.
	 */
	unmarkStartNotice(input: { id: number; at: number }): Promise<void>;
	/**
	 * Records, before it is posted, that it is being told now that every step of the completed checklist `id` is done.
	 *
	 * It waits for the announcement to have been begun, so that the completion never comes before what it completes.
	 *
	 * @returns The time recorded, or `null` when a process began telling it before, the checklist is not completed or
	 *   its announcement was not begun.
	 */
	markDoneNotice(id: number): Promise<number | null>;
	/** Undoes {@link ChecklistStore.markDoneNotice} recorded at `at`, as posting failed. */
	unmarkDoneNotice(input: { id: number; at: number }): Promise<void>;
	/**
	 * Records that `assigneeId` is being reminded on `today` of their steps in the active checklist `runId` that are
	 * not done, due on or before `today` and not reminded of on `today` yet, before the reminder is sent.
	 *
	 * @returns Those steps; none when there is nothing to remind of.
	 */
	claimReminders(input: {
		runId: number;
		assigneeId: string;
		today: string;
	}): Promise<ChecklistRunItem[]>;
	/** Undoes {@link ChecklistStore.claimReminders} on `today` for `positions`, as sending failed. */
	unclaimReminders(input: {
		runId: number;
		positions: readonly number[];
		today: string;
	}): Promise<void>;
	/** Returns up to `limit` checklists whose announcement no process began posting, not cancelled, the oldest first. */
	unannounced(limit: number): Promise<ChecklistRun[]>;
	/**
	 * Returns up to `limit` completed checklists whose announcement was begun and no process began telling of, the
	 * oldest first.
	 */
	untold(limit: number): Promise<ChecklistRun[]>;
	/** Returns up to `limit` active checklists with a step that is not done and has a condition, the oldest first. */
	awaitingConditions(limit: number): Promise<ChecklistRun[]>;
	/**
	 * Returns up to `limit` active checklists on `platform` with a step of `userId` that is not done and whose condition
	 * is of `kind` (for `channel`, on `channelId` when it is given), the oldest first: those a link or a join of
	 * `userId` may complete steps of.
	 */
	awaitingConditionsOf(input: {
		platform: Platform;
		userId: string;
		kind: ChecklistCondition["kind"];
		channelId?: string;
		limit: number;
	}): Promise<ChecklistRun[]>;
	/** Returns up to `limit` active checklists whose steps are all done, which a process stopped before finishing. */
	finishable(limit: number): Promise<ChecklistRun[]>;
	/** Returns the time zones of the active checklists. */
	activeTimeZones(): Promise<string[]>;
	/**
	 * Returns up to `limit` pairs of an active checklist in `timeZone` and an assignee with a step there that is not
	 * done, due on or before `today` and not reminded of on `today`, the oldest checklist first.
	 */
	remindersDue(input: {
		timeZone: string;
		today: string;
		limit: number;
	}): Promise<{ runId: number; assigneeId: string }[]>;
}

interface TemplateRow {
	id: number;
	platform: string;
	name: string;
	trigger_kind: string;
	trigger_config: string;
	channel_id: string;
	items: string;
	locale: string;
	time_zone: string;
	created_by: string;
	trigger_since: number;
	created_at: number;
	updated_at: number;
}

interface RunRow {
	id: number;
	template_id: number;
	occurrence: string;
	platform: string;
	name: string;
	trigger_kind: string;
	subject_id: string | null;
	channel_id: string;
	locale: string;
	time_zone: string;
	status: ChecklistRunStatus;
	started_at: number;
	ended_at: number | null;
	cancelled_by: string | null;
	start_notice_at: number | null;
	start_message_id: string | null;
	start_thread_id: string | null;
	done_notice_at: number | null;
	updated_at: number;
}

interface ItemRow {
	run_id: number;
	position: number;
	text: string;
	assignee_kind: "subject" | "user";
	assignee_id: string;
	due_on: string;
	condition: string | null;
	completed_at: number | null;
	completed_by: string | null;
	reminded_on: string | null;
}

const TEMPLATE_COLUMNS =
	"id, platform, name, trigger_kind, trigger_config, channel_id, items, locale, time_zone, created_by, trigger_since, created_at, updated_at";

const RUN_COLUMNS =
	"id, template_id, occurrence, platform, name, trigger_kind, subject_id, channel_id, locale, time_zone, status, started_at, ended_at, cancelled_by, start_notice_at, start_message_id, start_thread_id, done_notice_at, updated_at";

const ITEM_COLUMNS =
	"run_id, position, text, assignee_kind, assignee_id, due_on, condition, completed_at, completed_by, reminded_on";

/** {@link ChecklistStore} over D1 (migrations/0041_checklists.sql). */
export class D1ChecklistStore implements ChecklistStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async createTemplate(
		input: NewChecklistTemplate,
	): Promise<ChecklistTemplate | null> {
		checkTemplate(input);
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO checklist_templates (platform, name, trigger_kind, trigger_config, channel_id, items, locale,
					time_zone, created_by, trigger_since, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT DO NOTHING
				RETURNING ${TEMPLATE_COLUMNS}`,
			)
			.bind(
				input.platform,
				input.name.trim(),
				input.trigger.kind,
				serializeTrigger(input.trigger),
				input.channelId.trim(),
				serializeItems(input.items),
				input.locale,
				input.timeZone,
				input.createdBy.trim(),
				now,
				now,
				now,
			)
			.first<TemplateRow>();
		return row === null ? null : templateOf(row);
	}

	async updateTemplate(input: {
		id: number;
		revision: ChecklistTemplateRevision;
		ifUpdatedAt?: number;
	}): Promise<ChecklistTemplate | null> {
		const current = await this.findTemplate(input.id);
		if (
			current === null ||
			(input.ifUpdatedAt !== undefined &&
				current.updatedAt !== input.ifUpdatedAt)
		) {
			return null;
		}
		const revision = input.revision;
		const next: NewChecklistTemplate = {
			platform: current.platform,
			name: revision.name ?? current.name,
			trigger: revision.trigger ?? current.trigger,
			channelId: revision.channelId ?? current.channelId,
			items: revision.items ?? current.items,
			locale: revision.locale ?? current.locale,
			timeZone: revision.timeZone ?? current.timeZone,
			createdBy: current.createdBy,
		};
		checkTemplate(next);
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE OR IGNORE checklist_templates SET name = ?, trigger_kind = ?, trigger_config = ?, channel_id = ?,
					items = ?, locale = ?, time_zone = ?, trigger_since = ?, updated_at = ?
				WHERE id = ? AND deleted_at IS NULL AND updated_at = ?
				RETURNING ${TEMPLATE_COLUMNS}`,
			)
			.bind(
				next.name.trim(),
				next.trigger.kind,
				serializeTrigger(next.trigger),
				next.channelId.trim(),
				serializeItems(next.items),
				next.locale,
				next.timeZone,
				revision.trigger === undefined &&
					(revision.timeZone === undefined || next.trigger.kind !== "schedule")
					? current.triggerSince
					: now,
				now,
				input.id,
				current.updatedAt,
			)
			.first<TemplateRow>();
		return row === null ? null : templateOf(row);
	}

	async findTemplate(id: number): Promise<ChecklistTemplate | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${TEMPLATE_COLUMNS} FROM checklist_templates WHERE id = ? AND deleted_at IS NULL`,
			)
			.bind(id)
			.first<TemplateRow>();
		return row === null ? null : templateOf(row);
	}

	async listTemplates(platform: Platform): Promise<ChecklistTemplate[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${TEMPLATE_COLUMNS} FROM checklist_templates
				WHERE platform = ? AND deleted_at IS NULL
				ORDER BY name COLLATE NOCASE, id`,
			)
			.bind(platform)
			.all<TemplateRow>();
		return readableTemplates(results);
	}

	async deleteTemplate(id: number): Promise<ChecklistTemplate | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE checklist_templates SET deleted_at = ?, updated_at = ?
				WHERE id = ? AND deleted_at IS NULL
				RETURNING ${TEMPLATE_COLUMNS}`,
			)
			.bind(now, now, id)
			.first<TemplateRow>();
		return row === null ? null : templateOf(row);
	}

	async templatesByTrigger(input: {
		platform: Platform;
		kind: ChecklistTriggerKind;
	}): Promise<ChecklistTemplate[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${TEMPLATE_COLUMNS} FROM checklist_templates
				WHERE platform = ? AND trigger_kind = ? AND deleted_at IS NULL
				ORDER BY id`,
			)
			.bind(input.platform, input.kind)
			.all<TemplateRow>();
		return readableTemplates(results);
	}

	async start(input: {
		template: ChecklistTemplate;
		occurrence: string;
		subjectId: string | null;
		items: readonly NewChecklistRunItem[];
	}): Promise<{ run: ChecklistRun; started: boolean }> {
		const { template } = input;
		const now = this.#now();
		const items = JSON.stringify(
			input.items.map((item) => ({
				text: item.text.trim(),
				assigneeKind: item.assigneeKind,
				assigneeId: item.assigneeId,
				dueOn: item.dueOn,
				condition: serializeCondition(item.condition),
			})),
		);
		// D1 gives no id inside a batch to the statements after an INSERT, so the steps find their checklist by its
		// occurrence, and only one that has no steps yet, so that a checklist started before keeps the ones it copied.
		const [inserted] = await this.#db.batch<RunRow>([
			this.#db
				.prepare(
					`INSERT INTO checklist_runs (template_id, occurrence, platform, name, trigger_kind, subject_id, channel_id,
						locale, time_zone, status, started_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
					ON CONFLICT (template_id, occurrence) DO NOTHING
					RETURNING ${RUN_COLUMNS}`,
				)
				.bind(
					template.id,
					input.occurrence,
					template.platform,
					template.name,
					template.trigger.kind,
					input.subjectId,
					template.channelId,
					template.locale,
					template.timeZone,
					now,
					now,
				),
			this.#db
				.prepare(
					`INSERT INTO checklist_run_items (run_id, position, text, assignee_kind, assignee_id, due_on, condition)
					SELECT r.id, CAST(i.key AS INTEGER), json_extract(i.value, '$.text'), json_extract(i.value, '$.assigneeKind'),
						json_extract(i.value, '$.assigneeId'), json_extract(i.value, '$.dueOn'),
						json_extract(i.value, '$.condition')
					FROM checklist_runs r, json_each(?) i
					WHERE r.template_id = ? AND r.occurrence = ?
						AND NOT EXISTS (SELECT 1 FROM checklist_run_items e WHERE e.run_id = r.id)`,
				)
				.bind(items, template.id, input.occurrence),
		]);
		const created = inserted?.results[0];
		if (created !== undefined) {
			return { run: runOf(created), started: true };
		}
		const row = await this.#db
			.prepare(
				`SELECT ${RUN_COLUMNS} FROM checklist_runs WHERE template_id = ? AND occurrence = ?`,
			)
			.bind(template.id, input.occurrence)
			.first<RunRow>();
		if (row === null) {
			throw new Error(
				`the checklist of template ${template.id} for ${input.occurrence} was neither started nor found`,
			);
		}
		return { run: runOf(row), started: false };
	}

	async findRun(id: number): Promise<ChecklistRun | null> {
		const row = await this.#db
			.prepare(`SELECT ${RUN_COLUMNS} FROM checklist_runs WHERE id = ?`)
			.bind(id)
			.first<RunRow>();
		return row === null ? null : runOf(row);
	}

	async items(runId: number): Promise<ChecklistRunItem[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${ITEM_COLUMNS} FROM checklist_run_items WHERE run_id = ? ORDER BY position`,
			)
			.bind(runId)
			.all<ItemRow>();
		return results.map(itemOf);
	}

	async activeRuns(input: {
		platform: Platform;
		limit: number;
	}): Promise<ChecklistRun[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${RUN_COLUMNS} FROM checklist_runs WHERE platform = ? AND status = 'active' ORDER BY id LIMIT ?`,
			)
			.bind(input.platform, input.limit)
			.all<RunRow>();
		return results.map(runOf);
	}

	async completeItem(input: {
		runId: number;
		position: number;
		by: string | null;
		admin?: boolean;
	}): Promise<ChecklistRunItem | null> {
		const who =
			input.by === null
				? "condition IS NOT NULL"
				: input.admin === true
					? "condition IS NULL"
					: "condition IS NULL AND assignee_id = ?4";
		const row = await this.#db
			.prepare(
				`UPDATE checklist_run_items SET completed_at = ?3, completed_by = ?4
				WHERE run_id = ?1 AND position = ?2 AND completed_at IS NULL AND ${who}
					AND EXISTS (SELECT 1 FROM checklist_runs r WHERE r.id = ?1 AND r.status = 'active')
				RETURNING ${ITEM_COLUMNS}`,
			)
			.bind(input.runId, input.position, this.#now(), input.by)
			.first<ItemRow>();
		return row === null ? null : itemOf(row);
	}

	async reassignItem(input: {
		runId: number;
		position: number;
		assigneeId: string;
	}): Promise<ChecklistRunItem | null> {
		const row = await this.#db
			.prepare(
				`UPDATE checklist_run_items SET assignee_kind = 'user', assignee_id = ?3, reminded_on = NULL
				WHERE run_id = ?1 AND position = ?2 AND completed_at IS NULL
					AND EXISTS (SELECT 1 FROM checklist_runs r WHERE r.id = ?1 AND r.status = 'active')
				RETURNING ${ITEM_COLUMNS}`,
			)
			.bind(input.runId, input.position, input.assigneeId.trim())
			.first<ItemRow>();
		if (row !== null) {
			await this.#db
				.prepare("UPDATE checklist_runs SET updated_at = ? WHERE id = ?")
				.bind(this.#now(), input.runId)
				.run();
		}
		return row === null ? null : itemOf(row);
	}

	async finish(id: number): Promise<ChecklistRun | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE checklist_runs SET status = 'completed', ended_at = ?, updated_at = ?
				WHERE id = ? AND status = 'active'
					AND NOT EXISTS (SELECT 1 FROM checklist_run_items i WHERE i.run_id = checklist_runs.id AND i.completed_at IS NULL)
				RETURNING ${RUN_COLUMNS}`,
			)
			.bind(now, now, id)
			.first<RunRow>();
		return row === null ? null : runOf(row);
	}

	async cancel(input: {
		id: number;
		by: string;
	}): Promise<ChecklistRun | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE checklist_runs SET status = 'cancelled', ended_at = ?, cancelled_by = ?, updated_at = ?
				WHERE id = ? AND status = 'active'
				RETURNING ${RUN_COLUMNS}`,
			)
			.bind(now, input.by, now, input.id)
			.first<RunRow>();
		return row === null ? null : runOf(row);
	}

	async markStartNotice(id: number): Promise<number | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE checklist_runs SET start_notice_at = ?, updated_at = ?
				WHERE id = ? AND start_notice_at IS NULL AND status <> 'cancelled'
				RETURNING id`,
			)
			.bind(now, now, id)
			.first<{ id: number }>();
		return row === null ? null : now;
	}

	async setStartPost(input: {
		id: number;
		post: ChecklistPost;
	}): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE checklist_runs SET start_message_id = ?, start_thread_id = ?, updated_at = ?
				WHERE id = ? AND start_notice_at IS NOT NULL`,
			)
			.bind(input.post.messageId, input.post.threadId, this.#now(), input.id)
			.run();
	}

	async unmarkStartNotice(input: { id: number; at: number }): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE checklist_runs SET start_notice_at = NULL
				WHERE id = ? AND start_notice_at = ? AND start_message_id IS NULL`,
			)
			.bind(input.id, input.at)
			.run();
	}

	async markDoneNotice(id: number): Promise<number | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE checklist_runs SET done_notice_at = ?, updated_at = ?
				WHERE id = ? AND status = 'completed' AND done_notice_at IS NULL AND start_notice_at IS NOT NULL
				RETURNING id`,
			)
			.bind(now, now, id)
			.first<{ id: number }>();
		return row === null ? null : now;
	}

	async unmarkDoneNotice(input: { id: number; at: number }): Promise<void> {
		await this.#db
			.prepare(
				"UPDATE checklist_runs SET done_notice_at = NULL WHERE id = ? AND done_notice_at = ?",
			)
			.bind(input.id, input.at)
			.run();
	}

	async claimReminders(input: {
		runId: number;
		assigneeId: string;
		today: string;
	}): Promise<ChecklistRunItem[]> {
		const { results } = await this.#db
			.prepare(
				`UPDATE checklist_run_items SET reminded_on = ?3
				WHERE run_id = ?1 AND assignee_id = ?2 AND completed_at IS NULL AND due_on <= ?3
					AND (reminded_on IS NULL OR reminded_on < ?3)
					AND EXISTS (SELECT 1 FROM checklist_runs r WHERE r.id = ?1 AND r.status = 'active')
				RETURNING ${ITEM_COLUMNS}`,
			)
			.bind(input.runId, input.assigneeId, input.today)
			.all<ItemRow>();
		if (results.length > 0) {
			// A reminder that fails is unclaimed and comes up again, so the run goes behind the others in the next sweep.
			await this.#db
				.prepare("UPDATE checklist_runs SET updated_at = ? WHERE id = ?")
				.bind(this.#now(), input.runId)
				.run();
		}
		return results.map(itemOf).sort((a, b) => a.position - b.position);
	}

	async unclaimReminders(input: {
		runId: number;
		positions: readonly number[];
		today: string;
	}): Promise<void> {
		if (input.positions.length === 0) {
			return;
		}
		await this.#db
			.prepare(
				`UPDATE checklist_run_items SET reminded_on = NULL
				WHERE run_id = ? AND reminded_on = ? AND position IN (SELECT value FROM json_each(?))`,
			)
			.bind(input.runId, input.today, JSON.stringify(input.positions))
			.run();
	}

	async unannounced(limit: number): Promise<ChecklistRun[]> {
		return this.#runs(
			"start_notice_at IS NULL AND status <> 'cancelled'",
			limit,
		);
	}

	async untold(limit: number): Promise<ChecklistRun[]> {
		return this.#runs(
			"status = 'completed' AND done_notice_at IS NULL AND start_notice_at IS NOT NULL",
			limit,
		);
	}

	async awaitingConditions(limit: number): Promise<ChecklistRun[]> {
		return this.#runs(
			`status = 'active' AND EXISTS (SELECT 1 FROM checklist_run_items i
				WHERE i.run_id = checklist_runs.id AND i.completed_at IS NULL AND i.condition IS NOT NULL)`,
			limit,
			true,
		);
	}

	async awaitingConditionsOf(input: {
		platform: Platform;
		userId: string;
		kind: ChecklistCondition["kind"];
		channelId?: string;
		limit: number;
	}): Promise<ChecklistRun[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${RUN_COLUMNS} FROM checklist_runs r
				WHERE r.platform = ?1 AND r.status = 'active' AND EXISTS (SELECT 1 FROM checklist_run_items i
					WHERE i.run_id = r.id AND i.completed_at IS NULL AND i.assignee_id = ?2 AND i.condition IS NOT NULL
						AND json_extract(i.condition, '$.kind') = ?3
						AND (?4 IS NULL OR json_extract(i.condition, '$.channelId') = ?4))
				ORDER BY r.id
				LIMIT ?5`,
			)
			.bind(
				input.platform,
				input.userId,
				input.kind,
				input.channelId ?? null,
				input.limit,
			)
			.all<RunRow>();
		return results.map(runOf);
	}

	async finishable(limit: number): Promise<ChecklistRun[]> {
		return this.#runs(
			`status = 'active' AND NOT EXISTS (SELECT 1 FROM checklist_run_items i
				WHERE i.run_id = checklist_runs.id AND i.completed_at IS NULL)`,
			limit,
		);
	}

	async activeTimeZones(): Promise<string[]> {
		const { results } = await this.#db
			.prepare(
				"SELECT DISTINCT time_zone FROM checklist_runs WHERE status = 'active' ORDER BY time_zone",
			)
			.all<{ time_zone: string }>();
		return results.map((row) => row.time_zone);
	}

	async remindersDue(input: {
		timeZone: string;
		today: string;
		limit: number;
	}): Promise<{ runId: number; assigneeId: string }[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT DISTINCT i.run_id, i.assignee_id
				FROM checklist_runs r JOIN checklist_run_items i ON i.run_id = r.id
				WHERE r.status = 'active' AND r.time_zone = ?1 AND i.completed_at IS NULL AND i.due_on <= ?2
					AND (i.reminded_on IS NULL OR i.reminded_on < ?2)
				ORDER BY r.updated_at, i.run_id, i.assignee_id
				LIMIT ?3`,
			)
			.bind(input.timeZone, input.today, input.limit)
			.all<{ run_id: number; assignee_id: string }>();
		return results.map((row) => ({
			runId: row.run_id,
			assigneeId: row.assignee_id,
		}));
	}

	async #runs(
		where: string,
		limit: number,
		touch = false,
	): Promise<ChecklistRun[]> {
		if (touch) {
			// Stamping the runs it returns sends them behind the others, so that runs the sweep cannot move on do not
			// keep the oldest slots.
			const { results } = await this.#db
				.prepare(
					`UPDATE checklist_runs SET updated_at = ?
					WHERE id IN (SELECT id FROM checklist_runs WHERE ${where} ORDER BY updated_at, id LIMIT ?)
					RETURNING ${RUN_COLUMNS}`,
				)
				.bind(this.#now(), limit)
				.all<RunRow>();
			return results.map(runOf).sort((a, b) => a.id - b.id);
		}
		const { results } = await this.#db
			.prepare(
				`SELECT ${RUN_COLUMNS} FROM checklist_runs WHERE ${where} ORDER BY updated_at, id LIMIT ?`,
			)
			.bind(limit)
			.all<RunRow>();
		return results.map(runOf);
	}
}

function readableTemplates(rows: readonly TemplateRow[]): ChecklistTemplate[] {
	const templates: ChecklistTemplate[] = [];
	for (const row of rows) {
		try {
			templates.push(templateOf(row));
		} catch (error) {
			console.error(`could not read the checklist template ${row.id}`, error);
		}
	}
	return templates;
}

function templateOf(row: TemplateRow): ChecklistTemplate {
	const what = `the checklist template ${row.id}`;
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(`${what} has an unknown platform: ${row.platform}`);
	}
	const locale = parseLocale(row.locale);
	if (locale === null) {
		throw new Error(`${what} has an unknown locale: ${row.locale}`);
	}
	const trigger = parseTrigger(row.trigger_config);
	if (trigger === null || trigger.kind !== row.trigger_kind) {
		throw new Error(`${what} has an unknown trigger: ${row.trigger_config}`);
	}
	return {
		id: row.id,
		platform,
		name: row.name,
		trigger,
		channelId: row.channel_id,
		items: parseItems(row.items),
		locale,
		timeZone: row.time_zone,
		createdBy: row.created_by,
		triggerSince: row.trigger_since,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function runOf(row: RunRow): ChecklistRun {
	const what = `the checklist ${row.id}`;
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(`${what} has an unknown platform: ${row.platform}`);
	}
	const locale = parseLocale(row.locale);
	if (locale === null) {
		throw new Error(`${what} has an unknown locale: ${row.locale}`);
	}
	return {
		id: row.id,
		templateId: row.template_id,
		occurrence: row.occurrence,
		platform,
		name: row.name,
		triggerKind: row.trigger_kind,
		subjectId: row.subject_id,
		channelId: row.channel_id,
		locale,
		timeZone: row.time_zone,
		status: row.status,
		startedAt: row.started_at,
		endedAt: row.ended_at,
		cancelledBy: row.cancelled_by,
		startNoticeAt: row.start_notice_at,
		startPost:
			row.start_message_id === null || row.start_thread_id === null
				? null
				: { messageId: row.start_message_id, threadId: row.start_thread_id },
		doneNoticeAt: row.done_notice_at,
		updatedAt: row.updated_at,
	};
}

function itemOf(row: ItemRow): ChecklistRunItem {
	return {
		runId: row.run_id,
		position: row.position,
		text: row.text,
		assigneeKind: row.assignee_kind,
		assigneeId: row.assignee_id,
		dueOn: row.due_on,
		condition: parseCondition(row.condition),
		completedAt: row.completed_at,
		completedBy: row.completed_by,
		remindedOn: row.reminded_on,
	};
}
