import { DEFAULT_LOCALE } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import type { AdminCheck } from "../users/admins";
import { parsePlatform } from "../users/registry";
import { draftCard, parseChecklistAction } from "./card";
import { checklistCardWords } from "./card-messages";
import {
	type ChecklistDeps,
	type CompleteItemOutcome,
	completeItem,
	registerTemplate,
	reviseTemplate,
	type TemplateOutcome,
} from "./desk";
import type {
	ChecklistDraft,
	ChecklistDraftStore,
	ChecklistTemplateContent,
} from "./drafts";
import { type ChecklistNameReader, draftPeople, namesOrNone } from "./slack";
import type { ChecklistTemplate, ChecklistTemplateRevision } from "./types";

/** What the buttons of a checklist's cards reach. */
export interface ChecklistActionDeps extends ChecklistDeps {
	drafts: Pick<ChecklistDraftStore, "find" | "claim" | "release" | "settle">;
	admins: AdminCheck;
	/** Reads the names a confirmation card shows when it is rewritten. */
	names: ChecklistNameReader;
}

/**
 * Handles a press of a button on a checklist's cards; no model is involved, and nothing goes through a thread's Agent,
 * as the announcement is outside any thread a person asked in.
 *
 * - ［完了］ on the announcement completes the step (`completeItem`), which rewrites the announcement. Its assignee and
 *   the admins of the agent may press it, whether or not they have used the agent before, so that someone who has just
 *   joined can complete their own steps; anyone else is told so.
 * - 登録する / 変える on the confirmation card registers the template or applies the change, and やめる discards it;
 *   only an admin of the agent may press them. The card is rewritten with how it ended: a name taken meanwhile, a
 *   template changed or deleted since the card was posted, or a template that no longer fits ends it as failed.
 *
 * Whatever is refused is told only to the presser, in the checklist's language. A failure of D1 or Slack while applying
 * leaves the draft pending, so that the button can be pressed again.
 *
 * @returns `false` if the action is not a button of a checklist's cards, so the caller can route it elsewhere.
 */
export async function handleChecklistAction(
	event: QuestionActionEvent,
	deps: ChecklistActionDeps,
): Promise<boolean> {
	const payload = parseChecklistAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const tell = async (message: string) => {
		try {
			await event.thread.postEphemeral(event.user.userId, message, {
				fallbackToDM: false,
			});
		} catch (error) {
			console.warn(
				`could not tell ${event.user.userId} about a press on a checklist card`,
				error,
			);
		}
	};
	const platform = parsePlatform(event.adapter.name);
	if (platform !== "slack") {
		console.info(
			`a press on a checklist card came from ${event.adapter.name}; ignored`,
		);
		return true;
	}
	const user: ChatUser = { platform, userId: event.user.userId };
	if (payload.kind === "complete") {
		const run = await deps.store.findRun(payload.runId);
		const words = checklistCardWords(run?.locale ?? DEFAULT_LOCALE).press;
		const outcome = await completeItem(deps, {
			runId: payload.runId,
			position: payload.position,
			user,
		});
		await tell(completeText(outcome, words));
		return true;
	}
	const draft = await deps.drafts.find(payload.draftId);
	if (draft === null) {
		await tell(checklistCardWords(DEFAULT_LOCALE).press.notFound);
		return true;
	}
	const words = checklistCardWords(draft.content.locale).press;
	if (draft.status !== "pending") {
		await tell(words.draftSettled);
		return true;
	}
	if (!(await deps.admins(user))) {
		await tell(words.notAdmin);
		return true;
	}
	if (payload.kind === "discard") {
		const settled = await deps.drafts.settle({
			id: draft.id,
			by: user.userId,
			status: "discarded",
		});
		if (settled === null) {
			await tell(words.draftSettled);
			return true;
		}
		await redrawDraft(event, deps, settled);
		return true;
	}
	const claimed = await deps.drafts.claim({ id: draft.id, by: user.userId });
	if (claimed === null) {
		await tell(words.draftSettled);
		return true;
	}
	let outcome: TemplateOutcome;
	try {
		outcome = await apply(deps, draft, user);
	} catch (error) {
		console.error(`could not apply the checklist draft ${draft.id}`, error);
		await releaseDraft(deps, draft.id);
		await tell(words.failed);
		return true;
	}
	if (outcome.kind === "not_admin") {
		await releaseDraft(deps, draft.id);
		await tell(words.notAdmin);
		return true;
	}
	const settled = await deps.drafts.settle(
		outcome.kind === "done"
			? {
					id: draft.id,
					by: user.userId,
					status: "applied",
					resultTemplateId: outcome.template.id,
				}
			: {
					id: draft.id,
					by: user.userId,
					status: "failed",
					failure: failureOf(outcome, words),
				},
	);
	if (settled === null) {
		await tell(words.draftSettled);
		return true;
	}
	await redrawDraft(event, deps, settled);
	return true;
}

async function releaseDraft(
	deps: ChecklistActionDeps,
	id: number,
): Promise<void> {
	try {
		await deps.drafts.release(id);
	} catch (error) {
		console.error(`could not release the checklist draft ${id}`, error);
	}
}

/** Registers the template `draft` holds, or applies its change over the version it was drafted from. */
async function apply(
	deps: ChecklistActionDeps,
	draft: ChecklistDraft,
	user: ChatUser,
): Promise<TemplateOutcome> {
	if (draft.base === null) {
		return registerTemplate(deps, { user, template: draft.content });
	}
	const current = await deps.store.findTemplate(draft.base.templateId);
	return reviseTemplate(deps, {
		user,
		id: draft.base.templateId,
		revision:
			current === null ? draft.content : revisionOf(current, draft.content),
		ifUpdatedAt: draft.base.updatedAt,
	});
}

/**
 * Returns what of `content` differs from `current`, so that only that is set: setting a trigger, even to the same one,
 * moves the time a schedule starts from.
 */
function revisionOf(
	current: ChecklistTemplate,
	content: ChecklistTemplateContent,
): ChecklistTemplateRevision {
	const revision: ChecklistTemplateRevision = {};
	const differs = (a: unknown, b: unknown) =>
		JSON.stringify(a) !== JSON.stringify(b);
	if (content.name !== current.name) {
		revision.name = content.name;
	}
	if (differs(content.trigger, current.trigger)) {
		revision.trigger = content.trigger;
	}
	if (content.channelId !== current.channelId) {
		revision.channelId = content.channelId;
	}
	if (differs(content.items, current.items)) {
		revision.items = content.items;
	}
	if (content.locale !== current.locale) {
		revision.locale = content.locale;
	}
	if (content.timeZone !== current.timeZone) {
		revision.timeZone = content.timeZone;
	}
	return revision;
}

type PressWords = ReturnType<typeof checklistCardWords>["press"];

function failureOf(
	outcome: Exclude<TemplateOutcome, { kind: "done" | "not_admin" }>,
	words: PressWords,
): string {
	switch (outcome.kind) {
		case "name_taken":
			return words.nameTaken;
		case "changed":
			return words.changed;
		case "not_found":
			return words.templateGone;
		case "invalid":
			return outcome.reason;
	}
}

function completeText(outcome: CompleteItemOutcome, words: PressWords): string {
	switch (outcome.kind) {
		case "done":
			return words.done(outcome.finished);
		case "not_found":
			return words.notFound;
		case "already_done":
			return words.alreadyDone;
		case "not_active":
			return words.notActive;
		case "automatic":
			return words.automatic;
		case "not_assignee":
			return words.notAssignee;
	}
}

// What the press did is recorded already, so a card that cannot be rewritten only leaves its buttons standing; another
// press is told the card can no longer be used.
async function redrawDraft(
	event: QuestionActionEvent,
	deps: ChecklistActionDeps,
	draft: ChecklistDraft,
): Promise<void> {
	try {
		const names = await namesOrNone(deps.names, draftPeople(draft));
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			draftCard({ draft, names }),
		);
	} catch (error) {
		console.warn(
			`could not rewrite the confirmation card of the checklist draft ${draft.id}`,
			error,
		);
	}
}
