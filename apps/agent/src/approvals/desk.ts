import { addDays, DEFAULT_TIME_ZONE } from "../i18n/time-zone";
import { isBusinessDay } from "../meetings/slots";
import type { ChatUser } from "../types";
import { approvalWords } from "./card-messages";
import { evidenceWords } from "./evidence-messages";
import type { ApprovalStore } from "./store";
import type {
	Approval,
	ApprovalCardInput,
	ApprovalCondition,
	ApprovalDecision,
	ApprovalEvidenceGatherer,
	ApprovalMaterials,
	ApprovalOperationOutcome,
	ApprovalPoster,
	ApprovalRevision,
	NewApproval,
	NewApprovalRequest,
	SlackNameReader,
} from "./types";

const HOUR_MS = 60 * 60 * 1000;
const NUDGE_HOUR_MS = 10 * HOUR_MS;

/**
 * How long a process that took up gathering an approval's materials holds it: searching the folders and reading what
 * was found takes a minute or so, and one that has not finished by then is taken as stopped.
 */
export const APPROVAL_GATHER_LEASE_MS = 5 * 60 * 1000;

/**
 * How many times gathering is taken up before the confirmation card is posted with what is known: one that keeps
 * stopping would otherwise keep the requester waiting for good.
 */
export const MAX_APPROVAL_GATHER_ATTEMPTS = 3;

/**
 * Returns when to nudge next after `after`: 10:00 JST of the first business day (a weekday that is not a Japanese day
 * off) after the day `after` falls on, so that the approver is reminded at most once a business day.
 *
 * @param after Unix epoch milliseconds, as is the result.
 */
export function nextApprovalNudgeAt(after: number): number {
	let day = addDays(after, 1, DEFAULT_TIME_ZONE);
	while (!isBusinessDay(day, DEFAULT_TIME_ZONE)) {
		day = addDays(day, 1, DEFAULT_TIME_ZONE);
	}
	return day + NUDGE_HOUR_MS;
}

/** What {@link StoreApprovalDesk} works with. */
export interface ApprovalDeskDeps {
	store: ApprovalStore;
	poster: ApprovalPoster;
	names: SlackNameReader;
	/** Gathers the materials of what {@link StoreApprovalDesk.open} creates; {@link StoreApprovalDesk.gather} needs it. */
	gatherer?: ApprovalEvidenceGatherer;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Moves one approval from the requester's confirmation card to its result, posting with an {@link ApprovalPoster}:
 * the conversation, the cards' buttons, the decision modal and the sweep go through it. `by` is who is acting; whether
 * they may is decided here, not by the caller.
 *
 * The approver is told nothing until the requester presses 送る. Only the approver decides, once: the store's status
 * moves in one statement that checks the approver. Rewriting a card never fails an operation: one that could not be
 * rewritten is logged.
 *
 * The methods throw only when the store does, or when what is given does not fit an approval (see `ApprovalStore`).
 */
export class StoreApprovalDesk {
	readonly #store: ApprovalStore;
	readonly #poster: ApprovalPoster;
	readonly #names: SlackNameReader;
	readonly #gatherer: ApprovalEvidenceGatherer | undefined;
	readonly #now: () => number;

	constructor(deps: ApprovalDeskDeps) {
		this.#store = deps.store;
		this.#poster = deps.poster;
		this.#names = deps.names;
		this.#gatherer = deps.gatherer;
		this.#now = deps.now ?? Date.now;
	}

	/**
	 * Creates the approval at `gathering`, for its materials to be gathered by {@link gather} after the reply, and posts
	 * nothing yet. The approver is not told. The requester cannot be the approver.
	 */
	async open(input: NewApprovalRequest): Promise<ApprovalOperationOutcome> {
		if (sameUser(input.approver, input.requester)) {
			return { kind: "refused", reason: "self_approval" };
		}
		return { kind: "done", approval: await this.#store.open(input) };
	}

	/**
	 * Changes the approval `id` before 送る, while it is `gathering` or `pending`. Only its requester may, and the
	 * requester cannot be made the approver.
	 *
	 * A change of the subject, the details or the terms moves it back to `gathering`, to have its materials gathered
	 * again by {@link gather}, and takes the buttons off its confirmation card; any other change rewrites the card in
	 * place.
	 */
	async revise(input: {
		id: number;
		by: ChatUser;
		changes: ApprovalRevision;
	}): Promise<ApprovalOperationOutcome> {
		const approval = await this.#store.find(input.id);
		if (approval === null) {
			return { kind: "not_found" };
		}
		if (!sameUser(approval.requester, input.by)) {
			return { kind: "forbidden" };
		}
		if (approval.status !== "gathering" && approval.status !== "pending") {
			return { kind: "conflict", approval };
		}
		const { changes } = input;
		if (
			changes.approver !== undefined &&
			sameUser(changes.approver, approval.requester)
		) {
			return { kind: "refused", reason: "self_approval" };
		}
		const revised = await this.#store.revise({
			id: approval.id,
			revision: approval.revision,
			changes,
			regather: changesWhatIsAsked(approval, changes),
		});
		if (revised === null) {
			return this.#conflict(approval);
		}
		if (revised.status === "gathering" || approval.status === "pending") {
			await this.#updateConfirmation(await this.#card(revised));
		}
		return { kind: "done", approval: revised };
	}

	/**
	 * Gathers the materials of the `gathering` approval `id` and posts the requester's confirmation card with them,
	 * moving it to `pending`: after the reply that created or changed it, and from the sweep for one whose process
	 * stopped. Materials gathered before the process stopped are not gathered again. What could not be looked into is
	 * told in the materials; after {@link MAX_APPROVAL_GATHER_ATTEMPTS} attempts the card is posted without gathering.
	 *
	 * A card posted for what was changed or withdrawn meanwhile is rewritten to say so.
	 *
	 * @returns The approval as it now is, or `null` when another process holds it, it is not `gathering`, or it was
	 *   changed or withdrawn while it was gathered.
	 * @throws When the card cannot be posted, left for the sweep to try again (withdrawn after the last attempt), and
	 *   when the desk has no gatherer.
	 */
	async gather(id: number): Promise<Approval | null> {
		const now = this.#now();
		const claimed = await this.#store.claimGathering({
			id,
			now,
			leaseUntil: now + APPROVAL_GATHER_LEASE_MS,
		});
		if (claimed === null) {
			return null;
		}
		let current = claimed;
		if (current.materials === null) {
			const materials =
				claimed.gatherAttempts > MAX_APPROVAL_GATHER_ATTEMPTS
					? unavailableMaterials(evidenceWords(claimed.locale).gaveUp)
					: await this.#gathered(claimed);
			const saved = await this.#store.setMaterials({
				id,
				revision: claimed.revision,
				materials,
			});
			if (saved === null) {
				return null;
			}
			current = saved;
		}
		const card = await this.#card({ ...current, status: "pending" });
		let messageId: string;
		try {
			messageId = await this.#poster.postConfirmation(card);
		} catch (error) {
			console.error(
				`could not post the confirmation card of the approval ${id}`,
				error,
			);
			if (current.gatherAttempts >= MAX_APPROVAL_GATHER_ATTEMPTS) {
				const withdrawn = await this.#store.withdraw({
					id,
					from: "gathering",
					revision: current.revision,
				});
				if (withdrawn !== null && withdrawn.confirmationMessageId !== null) {
					await this.#updateConfirmation(await this.#card(withdrawn));
				}
			}
			throw error;
		}
		const ready = await this.#store.ready({
			id,
			revision: current.revision,
			messageId,
		});
		if (ready !== null) {
			return ready;
		}
		const moved = await this.#store.find(id);
		if (moved !== null) {
			await this.#updateConfirmation({
				...(await this.#card(moved)),
				approval: { ...moved, confirmationMessageId: messageId },
			});
		}
		return null;
	}

	async #gathered(approval: Approval): Promise<ApprovalMaterials> {
		if (this.#gatherer === undefined) {
			throw new Error("the approval desk has no gatherer of materials");
		}
		try {
			return await this.#gatherer(approval);
		} catch (error) {
			console.error(
				`could not gather the materials of the approval ${approval.id}`,
				error,
			);
			return unavailableMaterials(evidenceWords(approval.locale).failed);
		}
	}

	/**
	 * Creates the approval at `pending` and posts the requester's confirmation card with its materials. The approver is
	 * not told. The requester cannot be the approver.
	 */
	async draft(input: NewApproval): Promise<ApprovalOperationOutcome> {
		if (
			input.approver.platform === input.requester.platform &&
			input.approver.userId === input.requester.userId
		) {
			return { kind: "refused", reason: "self_approval" };
		}
		const created = await this.#store.create(input);
		let messageId: string;
		try {
			messageId = await this.#poster.postConfirmation(
				await this.#card(created),
			);
		} catch (error) {
			console.error(
				`could not post the confirmation card of the approval ${created.id}`,
				error,
			);
			await this.#store.withdraw({ id: created.id, from: "pending" });
			return { kind: "failed", reason: reasonOf(error) };
		}
		const recorded =
			(await this.#store.setConfirmationMessage({
				id: created.id,
				messageId,
			})) ?? created;
		return { kind: "done", approval: recorded };
	}

	/**
	 * Sends the pending approval `id` (送る): posts the approver's card mentioning them, and schedules the first reminder
	 * for the next business day. Only its requester may. When the card cannot be posted it ends at `failed`.
	 */
	async send(input: {
		id: number;
		by: ChatUser;
	}): Promise<ApprovalOperationOutcome> {
		const approval = await this.#store.find(input.id);
		if (approval === null) {
			return { kind: "not_found" };
		}
		if (!sameUser(approval.requester, input.by)) {
			return { kind: "forbidden" };
		}
		if (approval.status !== "pending") {
			return { kind: "conflict", approval };
		}
		const requested = await this.#store.request({
			id: approval.id,
			nextNudgeAt: nextApprovalNudgeAt(this.#now()),
		});
		if (requested === null) {
			return this.#conflict(approval);
		}
		const card = await this.#card(requested);
		let messageId: string;
		try {
			messageId = await this.#poster.postRequest(card);
		} catch (error) {
			console.error(
				`could not post the approver's card of the approval ${approval.id}`,
				error,
			);
			const failed = (await this.#store.fail(approval.id)) ?? requested;
			await this.#updateConfirmation({ ...card, approval: failed });
			return { kind: "failed", reason: reasonOf(error) };
		}
		const recorded =
			(await this.#store.setRequestMessage({ id: approval.id, messageId })) ??
			(await this.#store.find(approval.id)) ??
			requested;
		await this.#updateConfirmation({ ...card, approval: recorded });
		if (recorded.status !== "requested") {
			// Withdrawn while its card was posted: the card was drawn with buttons that no longer decide anything.
			await this.#updateRequest({ ...card, approval: recorded });
		}
		return { kind: "done", approval: recorded };
	}

	/**
	 * Withdraws the approval `id`: while its materials are gathered, やめる before it was sent, or a withdrawal after,
	 * which stops the reminders and takes the buttons off the approver's card. Only its requester may, and only before
	 * it is decided.
	 */
	async withdraw(input: {
		id: number;
		by: ChatUser;
	}): Promise<ApprovalOperationOutcome> {
		const approval = await this.#store.find(input.id);
		if (approval === null) {
			return { kind: "not_found" };
		}
		if (!sameUser(approval.requester, input.by)) {
			return { kind: "forbidden" };
		}
		if (
			approval.status !== "gathering" &&
			approval.status !== "pending" &&
			approval.status !== "requested"
		) {
			return { kind: "conflict", approval };
		}
		const withdrawn = await this.#store.withdraw({
			id: approval.id,
			from: approval.status,
		});
		if (withdrawn === null) {
			return this.#conflict(approval);
		}
		const card = await this.#card(withdrawn);
		await this.#updateConfirmation(card);
		await this.#updateRequest(card);
		return { kind: "done", approval: withdrawn };
	}

	/**
	 * Decides the requested approval `id` as `by`, which has to be its approver; a rejection needs a reason. When two
	 * presses come at once, one decides and the other gets `conflict`. The approver's card is rewritten with the
	 * decision, and the decision is posted in the thread mentioning the requester; when that post fails, the decision
	 * stands and the failure is logged.
	 */
	async decide(input: {
		id: number;
		by: ChatUser;
		decision: ApprovalDecision;
		reason: string | null;
	}): Promise<ApprovalOperationOutcome> {
		const approval = await this.#store.find(input.id);
		if (approval === null) {
			return { kind: "not_found" };
		}
		if (!sameUser(approval.approver, input.by)) {
			return { kind: "forbidden" };
		}
		if (approval.status !== "requested") {
			return { kind: "conflict", approval };
		}
		const reason = input.reason?.trim() || null;
		if (input.decision === "rejected" && reason === null) {
			return { kind: "refused", reason: "reason_required" };
		}
		const decided = await this.#store.decide({
			id: approval.id,
			approverId: input.by.userId,
			decision: input.decision,
			reason,
		});
		if (decided === null) {
			return this.#conflict(approval);
		}
		const card = await this.#card(decided);
		await this.#updateRequest(card);
		try {
			await this.#poster.postResult(card);
		} catch (error) {
			console.error(
				`could not post the decision of the approval ${decided.id}`,
				error,
			);
		}
		return { kind: "done", approval: decided };
	}

	/**
	 * Posts the nudge of `approval` that is due, for the sweep: a reminder mentioning the approver, or after the last
	 * one, a notice to the requester. It is taken in the store before it is posted, so that two sweeps post it once; a
	 * nudge whose post fails is not posted again. With `silent`, the nudge is taken the same way and nothing is posted,
	 * for one asked where approvals were turned off since.
	 *
	 * @returns Which nudge was posted, or `null` when none was due, another process took it, or it was taken silently.
	 * @throws When the post fails, after the nudge was taken.
	 */
	async nudge(
		approval: Approval,
		options: { silent?: boolean } = {},
	): Promise<"reminder" | "escalation" | null> {
		if (approval.nextNudgeAt === null) {
			return null;
		}
		const now = this.#now();
		const taken = await this.#store.takeNudge({
			id: approval.id,
			dueAt: approval.nextNudgeAt,
			nextAt: nextApprovalNudgeAt(now),
			now,
		});
		if (taken === null || options.silent === true) {
			return null;
		}
		const card = await this.#card(taken.approval);
		if (taken.nudge === "reminder") {
			await this.#poster.postReminder(card);
		} else {
			await this.#poster.postEscalation(card);
		}
		return taken.nudge;
	}

	/**
	 * Ends at `failed` the approval whose approver's card a process stopped posting before it was recorded, for the
	 * sweep, and tells the requester that whether it went out is unknown: Slack gives no way to tell.
	 *
	 * @returns The approval as it now is, or `null` when its card was recorded or it moved on meanwhile.
	 */
	async abandon(approval: Approval): Promise<Approval | null> {
		const failed = await this.#store.fail(approval.id);
		if (failed === null) {
			return null;
		}
		const card = await this.#card(failed);
		await this.#updateConfirmation(card);
		try {
			await this.#poster.postNotice({
				...card,
				text: approvalWords(failed.locale).outcomes.unposted,
			});
		} catch (error) {
			console.error(
				`could not tell the requester of the approval ${failed.id} that its card may not have gone out`,
				error,
			);
		}
		return failed;
	}

	async #card(approval: Approval): Promise<ApprovalCardInput> {
		let names: Map<string, string>;
		try {
			names = await this.#names.names([
				approval.requester.userId,
				approval.approver.userId,
			]);
		} catch (error) {
			console.error(
				`could not read the names for the approval ${approval.id}`,
				error,
			);
			names = new Map();
		}
		return { approval, names };
	}

	async #updateConfirmation(card: ApprovalCardInput): Promise<void> {
		try {
			await this.#poster.updateConfirmation(card);
		} catch (error) {
			console.warn(
				`could not rewrite the confirmation card of the approval ${card.approval.id}`,
				error,
			);
		}
	}

	async #updateRequest(card: ApprovalCardInput): Promise<void> {
		try {
			await this.#poster.updateRequest(card);
		} catch (error) {
			console.warn(
				`could not rewrite the approver's card of the approval ${card.approval.id}`,
				error,
			);
		}
	}

	async #conflict(approval: Approval): Promise<ApprovalOperationOutcome> {
		const current = await this.#store.find(approval.id);
		return current === null
			? { kind: "not_found" }
			: { kind: "conflict", approval: current };
	}
}

function sameUser(a: ChatUser, b: ChatUser): boolean {
	return a.platform === b.platform && a.userId === b.userId;
}

/** Whether `changes` change what the materials are gathered from: the subject, the details or the terms. */
function changesWhatIsAsked(
	approval: Approval,
	changes: ApprovalRevision,
): boolean {
	const changed = (given: string | undefined, now: string) =>
		given !== undefined && given.trim() !== now;
	return (
		changed(changes.subject, approval.subject) ||
		changed(changes.details, approval.details) ||
		(changes.conditions !== undefined &&
			termsKey(changes.conditions) !== termsKey(approval.conditions))
	);
}

function termsKey(conditions: readonly ApprovalCondition[]): string {
	return JSON.stringify(
		conditions.map(({ label, value }) => [label.trim(), value.trim()]),
	);
}

/** Materials that tell, for every kind, that they could not be looked into, for `reason`. */
function unavailableMaterials(reason: string): ApprovalMaterials {
	const unavailable = { kind: "unavailable" as const, reason };
	return {
		similarCases: unavailable,
		policies: unavailable,
		differences: unavailable,
	};
}

function reasonOf(error: unknown): string {
	const code = (error as { data?: { error?: unknown } } | null)?.data?.error;
	if (typeof code === "string" && code !== "") {
		return code;
	}
	return error instanceof Error ? error.message : String(error);
}
