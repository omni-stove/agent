import type { ModalElement } from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import { decisionOf, parseApprovalAction } from "./card";
import { approvalWords } from "./card-messages";
import type { StoreApprovalDesk } from "./desk";
import {
	APPROVAL_REASON_FIELD,
	decisionModal,
	parseDecisionModalMetadata,
	readDecisionModal,
} from "./modal";
import type { ApprovalStore } from "./store";
import type { Approval, ApprovalOperationOutcome } from "./types";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleApprovalAction} uses, and `openModal`, which opens a modal
 * with the press's trigger ID.
 */
export interface ApprovalActionEvent extends QuestionActionEvent {
	openModal?: (modal: ModalElement) => Promise<unknown>;
}

/** What the buttons of an approval's cards and the decision modal reach. */
export interface ApprovalActionDeps {
	desk: Pick<StoreApprovalDesk, "send" | "withdraw" | "decide">;
	store: Pick<ApprovalStore, "find">;
	/**
	 * Whether approvals are turned off in the channel the approval was asked in (`approvalsTurnedOff`); without it
	 * they are taken as on.
	 */
	turnedOff?: (approval: Approval) => Promise<boolean>;
}

/**
 * Handles a press of a button on an approval's cards; no model is involved.
 *
 * - 送る and やめる on the confirmation card send or withdraw it (`StoreApprovalDesk.send`, `withdraw`), which rewrite
 *   the card. Only the requester may. 送る sends nothing while approvals are turned off where it was asked.
 * - 承認 and 差し戻し on the approver's card open the decision modal (`decisionModal`) at once, so that it opens before
 *   Slack's trigger ID expires: only D1 is read first. Anyone but the approver, and a press on an approval no longer
 *   waiting for a decision, are told so instead.
 *
 * Whatever is refused is told only to the presser, in the approval's language.
 *
 * @returns `false` if the action is not a button of an approval's cards, so the caller can route it elsewhere.
 */
export async function handleApprovalAction(
	event: ApprovalActionEvent,
	deps: ApprovalActionDeps,
): Promise<boolean> {
	const payload = parseApprovalAction(event.actionId, event.value);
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
				`could not tell ${event.user.userId} about a press on the approval ${payload.approvalId}`,
				error,
			);
		}
	};
	const platform = parsePlatform(event.adapter.name);
	if (platform !== "slack") {
		console.info(
			`a press on the approval ${payload.approvalId} came from ${event.adapter.name}; ignored`,
		);
		return true;
	}
	const user: ChatUser = { platform, userId: event.user.userId };
	const approval = await deps.store.find(payload.approvalId);
	if (approval === null) {
		await tell(approvalWords(DEFAULT_LOCALE).outcomes.notFound);
		return true;
	}
	const words = approvalWords(approval.locale).outcomes;
	switch (payload.kind) {
		case "send":
		case "discard": {
			if (payload.kind === "send" && (await turnedOff(deps, approval))) {
				await tell(words.turnedOff);
				return true;
			}
			const outcome =
				payload.kind === "send"
					? await deps.desk.send({ id: approval.id, by: user })
					: await deps.desk.withdraw({ id: approval.id, by: user });
			const text = outcomeText(outcome, approval.locale, "requester");
			if (text !== null) {
				await tell(text);
			}
			return true;
		}
		case "approve":
		case "reject": {
			if (approval.approver.userId !== user.userId) {
				await tell(words.notApprover);
				return true;
			}
			if (approval.status !== "requested") {
				await tell(words.alreadyEnded);
				return true;
			}
			if (event.openModal === undefined) {
				await tell(words.noModal);
				return true;
			}
			try {
				await event.openModal(
					decisionModal({ approval, decision: decisionOf(payload.kind) }),
				);
			} catch (error) {
				const code =
					(error as { data?: { error?: string } } | null)?.data?.error ??
					(error instanceof Error ? error.message : "unknown");
				console.error(
					`could not open the decision modal of the approval ${approval.id}`,
					{ code, error },
				);
				await tell(words.modalFailed(code));
			}
			return true;
		}
	}
}

/**
 * Handles the submit of the decision modal (`APPROVAL_DECISION_MODAL`): decides the approval through `deps.desk` as
 * the one who submitted it.
 *
 * @returns The errors to show at the reason field when nothing was decided (no reason to reject, not the approver,
 *   already decided), or `undefined` to close the modal.
 */
export async function submitApprovalDecision(
	event: {
		privateMetadata?: string;
		values: Readonly<Record<string, string | undefined>>;
		user: { userId: string };
	},
	deps: ApprovalActionDeps,
): Promise<{ action: "errors"; errors: Record<string, string> } | undefined> {
	const metadata = parseDecisionModalMetadata(event.privateMetadata);
	if (metadata === null) {
		console.info(
			"a decision modal without its approval was submitted; ignored",
		);
		return undefined;
	}
	const approval = await deps.store.find(metadata.approvalId);
	if (approval === null) {
		console.info(
			`a decision on the approval ${metadata.approvalId}, which is not recorded, was submitted; ignored`,
		);
		return undefined;
	}
	const read = readDecisionModal(approval, metadata.decision, event.values);
	if (read.kind === "errors") {
		return { action: "errors", errors: read.errors };
	}
	const outcome = await deps.desk.decide({
		id: approval.id,
		by: { platform: "slack", userId: event.user.userId },
		decision: metadata.decision,
		reason: read.reason,
	});
	const text = outcomeText(outcome, approval.locale, "approver");
	return text === null
		? undefined
		: { action: "errors", errors: { [APPROVAL_REASON_FIELD]: text } };
}

async function turnedOff(
	deps: ApprovalActionDeps,
	approval: Approval,
): Promise<boolean> {
	if (deps.turnedOff === undefined) {
		return false;
	}
	try {
		return await deps.turnedOff(approval);
	} catch (error) {
		// Sending is what a channel turns off, so a setting that cannot be read does not let it through.
		console.error(
			`could not read whether approvals are turned off for the approval ${approval.id}; not sending`,
			error,
		);
		return true;
	}
}

/**
 * What to tell the one who acted when `outcome` is not `done`, as the requester (送る / やめる) or the approver
 * (承認 / 差し戻し).
 *
 * @returns `null` for `done`.
 */
export function outcomeText(
	outcome: ApprovalOperationOutcome,
	locale: Locale,
	as: "requester" | "approver",
): string | null {
	const words = approvalWords(locale).outcomes;
	switch (outcome.kind) {
		case "done":
			return null;
		case "not_found":
			return words.notFound;
		case "forbidden":
			return as === "requester" ? words.notRequester : words.notApprover;
		case "conflict":
			return outcome.approval.status === "requested" && as === "requester"
				? words.alreadySent
				: words.alreadyEnded;
		case "failed":
			return words.failed(outcome.reason);
		case "refused":
			return outcome.reason === "reason_required"
				? words.reasonRequired
				: words.selfApproval;
	}
}
